"""Enterprise hiring journeys via FastAPI. Reuse the all-route isolated SQLite harness."""
import unittest
from unittest.mock import patch
from uuid import uuid4

from test_all_api_auth import client, database as db, enterprise, header


class HiringJourney(unittest.TestCase):
    def setUp(self):
        with db.get_session() as s:
            tag = uuid4().hex
            org = db.Enterprise(email=tag+'@example.test', company_name=tag, password='test')
            users = [db.Jobseeker(email=tag+str(i)+'@example.test', real_name='DoNotDisplay',
                                   username=tag+str(i), skills=tags, expected_salary='17K-19K',
                                   target_city='PrivateCity', password='test')
                     for i, tags in enumerate(['Python，SQL、Confidential', 'Python', 'Rust'])]
            s.add_all([org, *users])
            s.flush()
            self.eid, self.uid = org.id, users[0].id
            s.add(db.EnterpriseVerification(enterprise_id=org.id, submission_id=tag,
                  company_name=org.company_name, status='approved', credit_code='000000000000000000'))
            s.commit()
        self.auth = header('enterprise', self.eid)
        self.prefix = '/api/enterprise/'
        self.jobs = self.prefix + 'jobs'
        self.candidates = self.prefix + 'candidates'
        self.recompute = self.prefix + 'run-match'

    def create(self, title='后端', skills='Python', **options):
        r = client.post(self.jobs, headers=self.auth,
                        json=dict(title=title, skills_required=skills, **options))
        self.assertTrue(r.json()['success'], r.text)
        return r.json()['data']

    def fetch(self, path, **query):
        return client.get(path, headers=self.auth, params=query).json()['data']

    def test_photo_validation_and_single_company_update(self):
        from pathlib import Path
        from io import BytesIO
        from tempfile import TemporaryDirectory
        from PIL import Image, PngImagePlugin
        from routers import auth
        with TemporaryDirectory() as root, patch.object(auth, 'UPLOAD_DIR', root):
            directory = Path(root, 'avatars')
            directory.mkdir()
            def upload(data, headers=self.auth):
                return client.post('/api/auth/avatar', headers=headers, files={'file': ('a.png', data, 'image/png')})
            self.assertEqual(upload(b'not image data').status_code, 400)
            self.assertEqual(upload(b'a' * (5 * 1024 * 1024 + 1)).status_code, 413)
            self.assertFalse(list(directory.iterdir()))
            image = BytesIO()
            meta = PngImagePlugin.PngInfo()
            meta.add_text('secret', 'do not publish')
            Image.new('RGB', (1024, 512)).save(image, format='PNG', pnginfo=meta)
            for role, uid in [('enterprise', self.eid), ('jobseeker', self.uid)]:
                who = header(role, uid)
                url = upload(image.getvalue(), who).json()['data']['url']
                with Image.open(directory / url.split('/')[-1]) as result:
                    self.assertEqual(result.size, (768, 384))
                    self.assertNotIn('secret', result.info)
                profile = client.get('/api/auth/profile', headers=who).json()['data']
                self.assertEqual(profile['avatar'], url)
                if role == 'enterprise':
                    self.assertEqual(profile['company_logo'], url)
                    self.assertEqual(profile['verified'], 1)

    def test_each_job_counts_its_own_links_but_dashboard_counts_people(self):
        first, second = self.create(), self.create('数据分析', 'SQL')
        with db.get_session() as s:
            tag = uuid4().hex
            other = db.Enterprise(email=tag+'@example.test', company_name=tag, password='test')
            s.add(other)
            s.flush()
            closed = db.Job(enterprise_id=self.eid, title='已关闭', skills_required='Python', status='closed')
            foreign = db.Job(enterprise_id=other.id, title='其他企业', skills_required='Python', status='active')
            s.add_all([closed, foreign])
            s.flush()
            for jid in (first['id'], second['id'], closed.id, foreign.id):
                s.add(db.MatchRecord(job_id=jid, jobseeker_id=self.uid, status='pending'))
            s.commit()

        def check(expected):
            dash = self.fetch(self.prefix+'dashboard')
            self.assertEqual(dash['metrics']['total_candidates'], int(bool(expected)))
            self.assertEqual(dash['metrics']['pending_count'], int(bool(expected)))
            self.assertEqual(sum(dash['match_distribution'].values()), len(expected))
            all_rows = self.fetch(self.candidates)
            self.assertEqual({r['job_id'] for r in all_rows['candidates']}, expected)
            self.assertEqual(all_rows['total'], len(expected))
            single = self.fetch(self.candidates, job_id=first['id'])
            self.assertEqual(single['total'], int(first['id'] in expected))
            self.assertEqual(single['jobs'], all_rows['jobs'])
            self.assertEqual({j['id']: j['count'] for j in single['jobs']},
                             {j: int(j in expected) for j in (first['id'], second['id'])})

        check({first['id'], second['id']})
        for skills, expected in [('SQL', {second['id']}), ('Go', set())]:
            with db.get_session() as s:
                s.get(db.Jobseeker, self.uid).skills = skills
                s.commit()
            check(expected)

    def test_recompute_preserves_score_contract_status_and_conversation(self):
        job = self.create(skills='Python；SQL，Python')
        self.assertEqual(job['skills_required'], 'Python,SQL')
        client.post(self.recompute, headers=self.auth)
        with db.get_session() as s:
            row = s.query(db.MatchRecord).filter_by(job_id=job['id'], jobseeker_id=self.uid).one()
            rid = row.id
            current = row.match_score
            row.match_score, row.skill_match = 999, 110
            s.commit()
        def get_record():
            return next(r for r in self.fetch(self.candidates, size=100)['candidates'] if r['id'] == rid)
        candidate = get_record()
        self.assertEqual(candidate['match'], current)
        self.assertLessEqual(candidate['match_breakdown']['skill'], 100)
        self.assertEqual(candidate['skills'], ['Python', 'SQL'])
        for secret in ('DoNotDisplay', 'Confidential', 'PrivateCity', '17K', 'jobseeker_id'):
            self.assertNotIn(secret, str(candidate))
            self.assertEqual(self.fetch(self.candidates, keyword=secret)['total'], 0)
        client.post(self.recompute, headers=self.auth)
        self.assertEqual(get_record(), candidate)
        msg = self.prefix + 'messages'
        self.assertTrue(client.post(msg, headers=self.auth,
                        json=dict(match_record_id=rid, content='你好')).json()['success'])
        client.post(self.recompute, headers=self.auth)
        self.assertEqual(get_record()['match_status'], 'communicating')
        self.assertNotIn('DoNotDisplay', str(self.fetch(self.prefix+'conversations')))
        with db.get_session() as s:
            s.get(db.Jobseeker, self.uid).skills = 'Rust'
            s.commit()
        client.post(self.recompute, headers=self.auth)
        self.assertNotIn(rid, [r['id'] for r in self.fetch(self.candidates, size=100)['candidates']])
        self.assertEqual(self.fetch(msg+'/'+str(rid))['messages'][0]['content'], '你好')

    def test_empty_skills_and_renamed_enterprise_cannot_list_or_compare(self):
        self.create(skills='，； ')
        self.assertEqual(client.post(self.recompute, headers=self.auth).json()['data']['total_matches'], 0)
        self.create()
        client.post(self.recompute, headers=self.auth)
        ids = [r['id'] for r in self.fetch(self.candidates)['candidates']][:2]
        self.assertEqual(len(ids), 2)
        with db.get_session() as s:
            s.get(db.Enterprise, self.eid).company_name += '2'
            s.commit()
        self.assertEqual(client.post(self.recompute, headers=self.auth).status_code, 403)
        self.assertEqual(self.fetch(self.candidates)['total'], 0)
        self.assertTrue(self.fetch(self.candidates)['verification_required'])
        self.assertEqual(self.fetch(self.prefix+'dashboard')['metrics']['total_candidates'], 0)
        self.assertFalse(any(j['candidates'] for j in self.fetch(self.jobs)['jobs']))
        for op in ('compare', 'deep-compare'):
            self.assertEqual(client.post(self.candidates+'/'+op, headers=self.auth, json={'ids': ids}).status_code, 403)

    def test_compare_honors_job_order_and_scopes_model_input(self):
        one, two = self.create(), self.create('研发工程师')
        client.post(self.recompute, headers=self.auth)
        def ids(job):
            return [r['id'] for r in self.fetch(self.candidates, job_id=job['id'])['candidates']]
        a, b = ids(one), ids(two)
        with patch.object(enterprise, 'run_deep_compare') as ai:
            for op in ('compare', 'deep-compare'):
                for selection in ([a[0], b[1]], [a[0], a[0]], [a[0], a[1], 999999]):
                    res = client.post(self.candidates+'/'+op, headers=self.auth, json={'ids': selection})
                    self.assertIn(res.status_code, (409, 422), res.text)
            ai.assert_not_called()
            selected = [a[1], a[0]]
            def compare(op):
                return client.post(self.candidates+'/'+op, headers=self.auth, json={'ids': selected}).json()
            self.assertEqual([row['id'] for row in compare('compare')['data']['candidates']], selected)
            ai.return_value = {'success': True, 'data': {'ranking': [{'candidate_id': 1}]}}
            self.assertFalse(compare('deep-compare')['success'])
            items = [{'candidate_id': i, 'recommendation': '如何验证？', 'private': 'discard'} for i in (2, 1)]
            def respond(items):
                ai.return_value = {'success': True, 'data': {'overall_summary': '对比', 'ranking': items}}
                return compare('deep-compare')
            for bad in ({'candidate_id': 1}, {'candidate_id': 2.1}, {'strengths': 'text'}, {'recommendation': ' '}):
                self.assertFalse(respond([{**items[0], **bad}, items[1]])['success'])
            result = respond(items)['data']['ranking']
            self.assertEqual([r['candidate_id'] for r in result], selected)
            self.assertNotIn('private', result[0])
            self.assertEqual(result[0]['strengths'], [])
            payload = ai.call_args.args[0]
            self.assertEqual([c['id'] for c in payload], [1, 2])
            self.assertFalse(any(k in str(payload) for k in ('Confidential', 'DoNotDisplay', 'PrivateCity', '17K')))

        from services import deerflow_compare
        with patch.object(deerflow_compare, '_call_llm', return_value='invalid') as model:
            self.assertFalse(compare('deep-compare')['success'])
            self.assertEqual(model.call_count, 1)
            self.assertNotIn('Confidential', model.call_args.args[1])

    def test_posting_and_linked_accounts_are_preserved(self):
        for body in ({'title': '  '}, {'title': '岗位', 'salary_min': 30, 'salary_max': 15}):
            self.assertEqual(client.post(self.jobs, headers=self.auth, json=body).status_code, 422)
        job = self.create(salary_min=15, salary_max=20, salary_range='wrong')
        self.assertEqual(job['salary_range'], '15K-20K')
        self.create(status='draft')
        listing = self.fetch(self.jobs, status='draft', size=1)
        self.assertEqual(listing['stats'], {'active': 1, 'draft': 1})
        url = self.jobs + '/' + str(job['id'])
        self.assertFalse(client.delete(url, headers=self.auth).json()['success'])
        client.post(self.recompute, headers=self.auth)
        with db.get_session() as s:
            record = s.query(db.MatchRecord).filter_by(job_id=job['id'], jobseeker_id=self.uid).one().id
        client.patch(url+'/status', headers=self.auth, json={'status': 'closed'})
        self.assertEqual(self.fetch(self.candidates)['total'], 0)
        self.assertFalse(client.delete(url, headers=self.auth).json()['success'])
        self.assertEqual(client.post(self.prefix+'messages', headers=self.auth,
                         json={'match_record_id': record, 'content': '失败'}).status_code, 409)
        for kind, uid in [('enterprises', self.eid), ('jobseekers', self.uid), ('jobs', job['id'])]:
            result = client.delete(f'/api/admin/{kind}/{uid}', headers=header('admin'))
            self.assertFalse(result.json()['success'], result.text)
        client.patch(url+'/status', headers=self.auth, json={'status': 'active'})
        self.assertIn(record, [c['id'] for c in self.fetch(self.candidates, size=100)['candidates']])
