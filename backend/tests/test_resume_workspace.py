"""Exercise the resume editor's actual HTTP contract with isolated SQLite."""
from copy import deepcopy
from io import BytesIO
import unittest
from xml.etree import ElementTree
from zipfile import ZipFile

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

    def test_public_link_shows_the_saved_paper_only(self):
        private = '仅我可见'
        rows = [
            ('personal_info', dict(fullName='程晓', phone='用户填写的电话', notes=private)),
            ('work_experience', dict(items=[dict(id=private, company='北方', internal=private,
                                                 highlights=['写了测试', {'raw': private}])])),
            ('skills', dict(categories=[dict(name='技术', skills=['Python', {'other': private}])])),
            ('languages', dict(items=[dict(language='英语', proficiency='一般', description=private)])),
            ('custom', dict(items=[dict(title='经历', description='志愿者')], notes=private)),
            ('personal_info', dict(fullName=private)),
            ('import_notes', dict(text=private)),
        ]
        sections = [dict(section_type=kind, sort_order=i, title=kind, visible=1, content=content)
                    for i, (kind, content) in enumerate(rows)]
        saved = self.put(title=private + '投递草稿', sections=sections).json()['data']
        share = self.base + '/share/'
        resource = share + str(saved['id'])
        token = client.post(resource, headers=self.headers, json=dict(expected_revision=saved['revision'])).json()['data']['token']
        public = client.get(share + token).json()['data']
        self.assertNotIn(private, str(public))
        self.assertEqual(set(public), {'sections', 'template_key', 'language', 'title'})
        self.assertEqual(public['title'], '在线简历')
        self.assertEqual(len(public['sections']), 5)
        for keyword in ['程晓', '用户填写的电话', '北方', '写了测试', 'Python', '英语', '一般', '志愿者']:
            self.assertIn(keyword, str(public))
        self.assertEqual(self.read(), saved)
        sections[0]['visible'] = sections[5]['visible'] = 0
        sections[1]['content']['items'][0]['company'] = '南方'
        latest = self.put(sections=sections, expected_revision=saved['revision']).json()['data']
        public = client.get(share + token).json()['data']
        self.assertIn('南方', str(public))
        for keyword in ['程晓', '用户填写的电话', '北方', private]:
            self.assertNotIn(keyword, str(public))
        self.assertEqual(self.read(), latest)
        self.assertTrue(client.delete(resource, headers=self.headers).json()['success'])
        self.assertFalse(client.get(share + token).json()['success'])

    def test_only_displayable_portfolio_items_leave_the_workspace(self):
        valid = 'https://example.org/project?a=1&b=2'
        rows = [
            dict(id='one', label='作品主页', url=valid),
            dict(id='two', label='未填完', url='draft'),
            dict(id='three', label='不公开', url='https://test:example@example.org'),
            dict(id='four', label='端口错误', url='https://example.org:80000'),
        ]
        sections = [dict(section_type='qr_codes', sort_order=0, title='作品集',
                         visible=1, content={'items': rows}),
                    dict(section_type='qr_codes', sort_order=1, title='个人链接',
                         visible=0, content={'items': [dict(id='private', label='私有', url='https://private.example.org')]})]
        saved = self.put(sections=sections).json()['data']
        latest = {'expected_revision': saved['revision']}
        token = client.post(self.base + '/share/' + str(saved['id']), headers=self.headers, json=latest).json()['data']['token']
        shared = client.get(self.base + '/share/' + token).json()['data']
        self.assertEqual(len(shared['sections']), 1)
        self.assertEqual(shared['sections'][0]['content']['items'], [dict(rows[0], id='0')])
        for fmt in ('json', 'txt', 'docx'):
            with self.subTest(fmt=fmt):
                export = client.post(self.url + '/export?format=' + fmt, headers=self.headers, json=latest)
                self.assertEqual(export.status_code, 200)
                if fmt == 'docx':
                    with ZipFile(BytesIO(export.content)) as doc:
                        text = ''.join(ElementTree.fromstring(doc.read('word/document.xml')).itertext())
                else:
                    text = export.content.decode('utf-8-sig')
                self.assertIn('作品主页', text)
                self.assertIn(valid, text)
                for hidden in ('private.example.org', 'test:example', '未填完', '端口错误'):
                    self.assertNotIn(hidden, text)
        draft = self.read()
        self.assertEqual(draft['revision'], saved['revision'])
        self.assertEqual(draft['sections'][0]['content']['items'], rows)

    def test_links_and_locations_survive_only_in_their_visible_sections(self):
        bad = 'https://test:private-draft@example.org/path'
        visible = ['https://example.org/' + name for name in ('project', 'certificate', 'repo', 'portfolio')]
        rows = [('personal_info', dict(website=visible[3], linkedin=bad, github='@my-handle',
                                       customLinks=[{'label': '未展示', 'url': bad}])),
                ('education', dict(items=[dict(institution='大学', location='开封')])),
                ('work_experience', dict(items=[dict(company='技术中心', location='郑州')])),
                ('projects', dict(items=[dict(name='A', url=visible[0]), dict(name='B', url=bad)])),
                ('certifications', dict(items=[dict(name='C', url=visible[1]), dict(name='D', url=bad)])),
                ('github', dict(items=[dict(name='E', repoUrl=visible[2]), dict(name='F', repoUrl=bad)])),
                ('projects', dict(items=[dict(name='隐私', url='https://private.example.org')]))]
        sections = [dict(section_type=kind, sort_order=i, title=kind, visible=int(i != len(rows)-1), content=content)
                    for i, (kind, content) in enumerate(rows)]
        saved = self.put(sections=sections).json()['data']
        latest = {'expected_revision': saved['revision']}
        token = client.post(self.base + '/share/' + str(saved['id']), headers=self.headers, json=latest).json()['data']['token']
        shared = client.get(self.base + '/share/' + token).json()['data']

        def check(text):
            for link in visible + ['@my-handle', '郑州', '开封']:
                self.assertEqual(text.count(link), 1, link)
            for marker in ['private.example.org', 'private-draft', '未展示']:
                self.assertNotIn(marker, text)
        check(str(shared['sections']))
        for fmt in ('json', 'txt', 'docx'):
            with self.subTest(fmt=fmt):
                export = client.post(self.url + '/export?format=' + fmt, headers=self.headers, json=latest)
                self.assertEqual(export.status_code, 200)
                if fmt == 'docx':
                    with ZipFile(BytesIO(export.content)) as doc:
                        check(''.join(ElementTree.fromstring(doc.read('word/document.xml')).itertext()))
                else:
                    check(export.content.decode('utf-8-sig'))
        draft = self.read()
        self.assertEqual(draft['revision'], saved['revision'])
        self.assertIn('private-draft', str(draft['sections']))
        self.assertIn('private.example.org', str(draft['sections']))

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
