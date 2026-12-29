"""Admin edits, validation and list queries through the authenticated API."""
from contextlib import contextmanager
import os
from uuid import uuid4
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import event

from test_all_api_auth import client, database as db, header
from services import learning_path


@contextmanager
def statements():
    calls = []
    def record(conn, cursor, statement, *args):
        calls.append(statement.split()[0].upper())
    event.listen(db.engine, 'before_cursor_execute', record)
    try:
        yield calls
    finally:
        event.remove(db.engine, 'before_cursor_execute', record)


class Management(TestCase):
    auth = header('admin')

    def test_review_join_handles_missing_and_renamed_records(self):
        key = uuid4().hex
        with db.get_session() as s:
            for i in range(20):
                name = key + str(i)
                org = db.Enterprise(company_name=name, email=name+'@example.test', password='test')
                s.add(org)
                s.flush()
                if i != 0:
                    s.add(db.EnterpriseVerification(enterprise_id=org.id, status='approved', submission_id=uuid4().hex,
                                                    company_name=name if i > 1 else key, credit_code='1'*18))
            s.commit()
        with statements() as calls:
            result = client.get('/api/admin/enterprises', headers=self.auth,
                                params={'keyword': key, 'size': 20}).json()['data']
        self.assertLessEqual(calls.count('SELECT'), 2)
        self.assertEqual(result['total'], 20)
        self.assertEqual([row['verified'] for row in result['list']], [1]*18 + [0, 0])
        for row in result['list'][-2:]:
            self.assertNotIn('credit_code', row['verification'])

    def test_resource_changes_are_visible_and_validate_every_write(self):
        path = '/api/admin/resources'
        tag = uuid4().hex
        resource = dict(skill_name='Python', title=tag, url='https://example.test/'+tag)
        for url in ('', 'javascript:alert(1)', 'http://', '/file', 'https://user@example.test/', 'https://ex ample.test'):
            bad = {**resource,'url':url}
            self.assertEqual(client.post(path, headers=self.auth, json=bad).status_code, 422)
            self.assertEqual(client.post(path+'/batch', headers=self.auth, json=[resource,bad]).status_code, 422)
        self.assertEqual(client.get(path, headers=self.auth, params={'keyword':tag}).json()['data']['total'], 0)
        learning_path.invalidate_cache()
        learning_path.get_resources(['Python'])
        created = client.post(path, headers=self.auth, json=resource).json()['data']
        row_path = path+'/'+str(created['id'])
        self.assertIn(resource['url'], str(learning_path.get_resources(['Python'])))
        self.assertEqual(client.put(row_path, headers=self.auth, json={**resource,'url':'bad'}).status_code, 422)
        self.assertTrue(client.put(row_path, headers=self.auth, json={**resource,'title':'修改后的名称'}).json()['success'])
        self.assertIn('修改后的名称',str(learning_path.get_resources(['Python'])))
        with db.get_session() as s:
            s.add(db.SkillResource(**{**resource,'url':'about:invalid'}))
            s.commit()
        learning_path.invalidate_cache()
        self.assertNotIn('about:invalid',str(learning_path.get_resources(['Python'])))

    def test_old_and_new_config_editors_keep_secrets_server_side(self):
        from services import llm
        db.LlmConfigBase.metadata.create_all(db.engine)
        token = 'fixture-' + uuid4().hex
        fallback = 'fixture-' + uuid4().hex
        endpoint = '/api/admin/llm-config'
        def edit(changes, **options):
            return client.post(endpoint, headers=self.auth, json={'configs':changes, **options}).json()
        def read():
            result = client.get(endpoint, headers=self.auth).json()['data']
            self.assertNotIn(fallback,str(result))
            self.assertNotIn(token,str(result))
            return result
        self.addCleanup(llm.invalidate_config_cache)
        with patch.dict(os.environ, {'LLM_CONFIG_SOURCE':'', 'strong_api_key':'', 'DEEPSEEK_API_KEY':fallback,
                                     'DEEPSEEK_BASE_URL':'https://example.test', 'DEEPSEEK_MODEL':'fixture-model'}):
            self.assertEqual(read()['resolved']['strong']['key_source'], 'environment')
            self.assertTrue(edit({'strong_api_key':token})['success'])
            snapshot = read()
            self.assertEqual(snapshot['resolved']['strong']['key_source'], 'database')
            original = snapshot['configs']
            self.assertTrue(edit({**original, 'fast_model':'fixture-light'})['success'])
            self.assertTrue(edit({'strong_api_key':''})['success'])
            self.assertEqual(llm._get_api_key(llm.LLMTier.STRONG), token)
            self.assertFalse(edit({'strong_api_key':'bad***mask', 'fast_model':'bad'})['success'])
            self.assertEqual(read()['configs']['fast_model'], 'fixture-light')
            self.assertFalse(edit({'fast_model':'bad'}, expected={'fast_model':'stale'})['success'])
            self.assertFalse(edit({'strong_base_url':'https://another.example.test'})['success'])
            self.assertEqual(llm._get_api_key(llm.LLMTier.STRONG), token)
            self.assertTrue(edit({'strong_api_key':''},clear_keys=['strong_api_key'])['success'])
            self.assertEqual(llm._get_api_key(llm.LLMTier.STRONG), fallback)
            with patch.dict(os.environ, {'LLM_CONFIG_SOURCE':'env'}):
                self.assertTrue(read()['read_only'])
                self.assertFalse(edit({'fast_model':'ignored'})['success'])

    def test_check_requires_response_content_and_sanitizes_provider_errors(self):
        from services import llm
        from unittest.mock import Mock
        provider = llm.OpenAICompatibleProvider('synthetic','https://example.test','fixture')
        with patch.object(llm, 'is_global_enabled', return_value=True), patch.object(llm, 'is_mock_mode',return_value=False), \
                patch.object(llm, 'OpenAICompatibleProvider',return_value=provider), patch.object(llm.httpx,'Client') as http:
            def check():
                return client.post('/api/admin/llm-config/test', headers=self.auth,json={'tier':'strong'}).json()
            post = http.return_value.__enter__.return_value.post
            post.return_value = Mock(status_code=401, text='private upstream response')
            result = check()
            self.assertFalse(result['success'])
            self.assertIn('401',str(result))
            self.assertNotIn('private',str(result))
            post.return_value.status_code = 200
            post.return_value.json.return_value = {'choices':[]}
            self.assertFalse(check()['success'])
            post.return_value.json.return_value = {'choices':[{'message':{'content':'private reply'}}]}
            result = check()
            self.assertTrue(result['success'])
            self.assertNotIn('private',str(result))

    def test_invalid_lengths_and_internal_errors_are_safe(self):
        res = client.post('/api/admin/jobseekers', headers=self.auth,
                          json={'email':'test@example.test','password':'aB3'+'长'*24})
        self.assertEqual(res.status_code, 400)
        with patch('routers.admin.get_session') as get:
            get.return_value.query.side_effect = ValueError('confidential raw error')
            res = client.get('/api/admin/jobs', headers=self.auth)
            self.assertFalse(res.json()['success'])
            self.assertNotIn('confidential', res.text)
