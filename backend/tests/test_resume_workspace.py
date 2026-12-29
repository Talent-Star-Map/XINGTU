"""Exercise the resume editor's actual HTTP contract with isolated SQLite."""
from copy import deepcopy
import unittest

from test_all_api_auth import client, database as db, header
from services.resume_profile import ORIGIN_KEY


class WorkspaceTest(unittest.TestCase):
    base = '/api/resume-center'

    def setUp(self):
        self.headers = header(uid=900)
        self.current = client.post(self.base, headers=self.headers, json={}).json()['data']
        self.url = self.base + '/' + str(self.current['id'])

    def put(self, **params):
        return client.put(self.url, json=params, headers=self.headers)

    def read(self):
        return client.get(self.url, headers=self.headers).json()['data']

    def test_card_only_needs_title(self):
        sections = self.current['sections']
        sections[0]['content'].update(jobTitle='动画设计', email='synthetic@example.org')
        sections[-1]['visible'] = 0
        sections[-1]['content'] = {'text': 'hidden'}
        self.put(sections=sections)
        foreign = client.post(self.base, headers=header(uid=901), json={'title': 'foreign'}).json()['data']
        for query in ('/list?brief=1', '/list?cards=1', '/list'):
            items = client.get(self.base + query, headers=self.headers).json()['data']
            self.assertNotIn(foreign['id'], [v['id'] for v in items])
            row = next(v for v in items if v['id'] == self.current['id'])
            if query == '/list':
                self.assertEqual(row, self.read())
            else:
                self.assertNotIn('sections', row)
                self.assertNotIn('hidden', str(row))
                self.assertNotIn('synthetic@example.org', str(row))
                self.assertEqual(row.get('job_title'), '动画设计' if 'cards' in query else None)

    def test_stale_tab_does_not_overwrite_even_hidden_edits(self):
        old = self.current['revision']
        sections = deepcopy(self.current['sections'])
        sections[-1].update(content={'value': 'A'}, visible=False)
        change = dict(sections=sections, expected_revision=old)
        saved = self.put(**change).json()['data']
        self.assertNotEqual(old, saved['revision'])
        self.assertEqual(self.put(**change).json()['data'], saved)
        stale = self.put(sections=self.current['sections'], expected_revision=old, title='B')
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()['error']['code'], 'STALE_DRAFT')
        self.assertEqual(saved, self.read())
        self.assertEqual(self.put(expected_title=self.current['title'], title='A').json()['data']['sections'], saved['sections'])
        self.assertEqual(self.put(expected_title=self.current['title'], title='B').status_code, 409)
        self.assertEqual(self.read()['title'], 'A')

    def test_draft_recovery_and_public_share(self):
        with db.get_session() as session:
            row = session.query(db.ResumeSection).filter_by(resume_id=self.current['id']).first()
            row.content = {**row.content, ORIGIN_KEY: True}
            session.commit()
        draft = dict(title='B', sections=self.current['sections'], language='en')
        draft['sections'][-1].update(visible=0, content={'text':'hidden'})
        for deleted in (False, True):
            if deleted:
                self.assertTrue(client.delete(self.url, headers=self.headers).json()['success'])
                self.assertEqual(self.put(**draft).json()['error']['code'], 'NOT_FOUND')
            copy = client.post(self.url + '/duplicate', headers=self.headers, json=draft).json()['data']
            self.assertNotEqual(copy['id'], self.current['id'])
            self.assertEqual(copy['title'], 'B - 副本')
            self.assertEqual(copy['language'], 'en')
            self.assertEqual(copy['sections'][-1]['content']['text'], 'hidden')
            self.assertNotIn(ORIGIN_KEY, str(copy))
            with db.get_session() as session:
                rows = session.query(db.ResumeSection).filter_by(resume_id=copy['id']).all()
                self.assertTrue(any(s.content.get(ORIGIN_KEY) for s in rows))
            share = self.base + '/share/'
            token = client.post(share + str(copy['id']), headers=self.headers, json={'expire_days':1}).json()['data']['token']
            public = client.get(share + token).json()['data']
            self.assertNotIn('revision', public)
            self.assertNotIn('hidden', str(public))
            self.assertNotIn(ORIGIN_KEY, str(public))

    def test_export_and_share_confirm_what_the_editor_has_seen(self):
        saved = self.put(title='下一版').json()['data']
        share_url = self.base + '/share/' + str(saved['id'])
        old = {'expected_revision': self.current['revision']}
        latest = {'expected_revision': saved['revision']}
        for url in (self.url + '/export?format=json', share_url):
            self.assertEqual(client.post(url, headers=self.headers, json=old).status_code, 409)
        self.assertFalse(client.get(self.base + '/share-info/' + str(saved['id']), headers=self.headers).json()['data']['exists'])
        export = client.post(self.url + '/export?format=json', headers=self.headers, json=latest).json()
        self.assertEqual(export['title'], saved['title'])
        self.assertNotIn('revision', export)
        token = client.post(share_url, headers=self.headers, json=latest).json()['data']['token']
        self.assertIn('no-store', client.get(self.base + '/share/' + token).headers['cache-control'])

    def test_delete_confirmation_cannot_remove_a_renamed_version(self):
        original = {key: self.current[key] for key in ('title','updated_at')}
        changed = self.put(title='刚刚更新的简历').json()['data']
        response = client.request('DELETE', self.url, headers=self.headers, json=original)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.read()['title'], changed['title'])
        original.update(title=changed['title'], updated_at=changed['updated_at'], revision=self.current['revision'])
        self.assertEqual(client.request('DELETE', self.url, headers=self.headers, json=original).status_code, 409)
        original['revision'] = changed['revision']
        self.assertTrue(client.request('DELETE', self.url, headers=self.headers, json=original).json()['success'])

    def test_revision_is_not_access(self):
        attempt = client.put(self.url, headers=header(uid=901),
                             json={'expected_revision': self.current['revision'], 'title': 'B'})
        self.assertEqual(attempt.json()['error']['code'], 'NOT_FOUND')
        self.assertEqual(self.current, self.read())
