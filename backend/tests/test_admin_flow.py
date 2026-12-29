"""Admin edits, validation and list queries through the authenticated API."""
from contextlib import contextmanager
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

    def test_invalid_lengths_and_internal_errors_are_safe(self):
        res = client.post('/api/admin/jobseekers', headers=self.auth,
                          json={'email':'test@example.test','password':'aB3'+'长'*24})
        self.assertEqual(res.status_code, 400)
        with patch('routers.admin.get_session') as get:
            get.return_value.query.side_effect = ValueError('confidential raw error')
            res = client.get('/api/admin/jobs', headers=self.auth)
            self.assertFalse(res.json()['success'])
            self.assertNotIn('confidential', res.text)
