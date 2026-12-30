"""All-route access regression: isolated SQLite, temporary files, no cloud calls.

Run in a network-disabled test container; no real data, mail or model requests.
"""
import importlib.util
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
os.environ['DATABASE_URL'] = 'sqlite://'
os.environ['JWT_SECRET'] = 'all-api-auth-offline-secret-abcdefghijklmnopqrstuvwxyz'
os.environ['XINGTU_SKIP_DB_INIT'] = '1'
os.environ['DEEPSEEK_API_KEY'] = ''
os.environ['NEO4J_MOCK'] = 'true'

from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi.routing import APIRoute
import jwt
from sqlalchemy import BigInteger, create_engine, text
from sqlalchemy.dialects.mysql import LONGTEXT, TINYINT
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import StaticPool

@compiles(BigInteger, 'sqlite')
def bigint_sqlite(*args, **kwargs): return 'INTEGER'

@compiles(TINYINT, 'sqlite')
def tinyint_sqlite(*args, **kwargs): return 'INTEGER'

@compiles(LONGTEXT, 'sqlite')
def longtext_sqlite(*args, **kwargs): return 'TEXT'

import database
database.engine.dispose()
database.engine = create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
database.SessionLocal.configure(bind=database.engine)
database.Base.metadata.create_all(database.engine)
database.ResumeBase.metadata.create_all(database.engine)
with database.engine.begin() as connection:
    connection.execute(text('CREATE TABLE user_skills (id INTEGER PRIMARY KEY, user_id INTEGER, job_id INTEGER, skill_name TEXT, mastered INTEGER, mastered_at TEXT)'))
    connection.execute(text("INSERT INTO user_skills VALUES (1,1,NULL,'Python',1,NULL),(2,2,NULL,'Java',1,NULL)"))

from main import app
from auth_guard import access_policy, APIAuthorizationMiddleware, request_token
from routers import auth, enterprise, match_api, quality_api, data_board

client = TestClient(app)


def header(role='jobseeker', uid=1):
    return {'Authorization':'Bearer '+database.create_token(uid,role)}


class AllAPIAccessTests(unittest.TestCase):
    def test_every_registered_private_api_rejects_anonymous_and_invalid_tokens(self):
        count=0
        for route in app.routes:
            if not isinstance(route,APIRoute) or not route.path.startswith('/api/'):
                continue
            path=re.sub(r'\{[^}]+\}', '1', route.path)
            for method in route.methods:
                if access_policy(method,path) in ('public','capability','collector'):continue
                for headers in ({},{'Authorization':'Bearer invalid'}):
                    response=client.request(method,path,headers=headers)
                    self.assertEqual(response.status_code,401,(method,path,response.text))
                count+=1
        self.assertGreater(count,100)
        print(f'ALL-ROUTE AUDIT: {count} protected method/path combinations, anonymous and invalid tokens rejected')

    def test_every_role_specific_route_rejects_other_roles_before_business_logic(self):
        count=0
        for route in app.routes:
            if not isinstance(route,APIRoute):continue
            path=re.sub(r'\{[^}]+\}', '1', route.path)
            for method in route.methods:
                policy=access_policy(method,path)
                if policy not in ('admin','enterprise','jobseeker'):continue
                for role in {'admin','enterprise','jobseeker'}-{policy}:
                    response=client.request(method,path,headers=header(role))
                    self.assertEqual(response.status_code,403,(method,path,role,response.text))
                    count+=1
        print(f'ROLE AUDIT: {count} wrong-role requests rejected')

    def test_default_deny_also_covers_future_business_routes(self):
        isolated=FastAPI()
        isolated.add_middleware(APIAuthorizationMiddleware)
        @isolated.get('/api/future-feature')
        def future():return {'ok':True}
        with TestClient(isolated) as local:
            self.assertEqual(local.get('/api/future-feature').status_code,401)
            self.assertEqual(local.get('/api/future-feature',headers=header()).status_code,200)

    def test_expired_forged_missing_claims_and_conflicting_credentials(self):
        base={'user_id':1,'role':'jobseeker','exp':4102444800}
        cases=[jwt.encode({**base,'exp':1},database.JWT_SECRET,algorithm='HS256'),
               jwt.encode(base,'a-different-secret-abcdefghijklmnopqrstuvwxyz',algorithm='HS256'),
               jwt.encode({'user_id':1,'role':'jobseeker'},database.JWT_SECRET,algorithm='HS256'),
               jwt.encode({**base,'user_id':True},database.JWT_SECRET,algorithm='HS256'),
               jwt.encode({**base,'role':'superuser'},database.JWT_SECRET,algorithm='HS256')]
        for token in cases:
            self.assertEqual(client.get('/api/jobs/stats',headers={'Authorization':'Bearer '+token}).status_code,401)
        self.assertEqual(client.get('/api/jobs/stats',headers=header(),params={'token':database.create_token(2,'jobseeker')}).status_code,401)
        self.assertEqual(client.get('/api/jobs/stats?token=x&token=y').status_code,401)

    def test_job_search_compares_label_values_ignoring_case_and_literal_wildcards(self):
        company = 'case test fixture'
        with database.get_session() as session:
            for ident, skills in enumerate([['Java', 'SQL'], ['JavaScript', 'MySQL'], ['C++', 'A_B'],
                                             ['100%', 'A7B'], ['100x', '数据可视化'], []], 21400):
                session.add(database.CrawledJob(id=ident, title='研发', company_name=company,
                                               skill_tags=skills, source='jobs', data_type=1))
            session.commit()

        def listing(**params):
            response = client.get('/api/jobs', headers=header(), params={'company': company, **params})
            self.assertEqual(response.status_code, 200)
            payload = response.json()
            return payload['total'], [row['id'] for row in payload['data']]

        self.assertEqual(listing(keyword='sql'), (2, [21400, 21401]))
        self.assertEqual(listing(keyword=' SQL '), listing(keyword='sql'))
        self.assertEqual(listing(keyword='jAVA', size=1, page=2), (2, [21401]))
        self.assertEqual(listing(skill='java'), (1, [21400]))
        self.assertEqual(listing(skill='sql'), (1, [21400]))
        self.assertEqual(listing(keyword='c++'), (1, [21402]))
        self.assertEqual(listing(keyword='a_b'), (1, [21402]))
        self.assertEqual(listing(skill='100%'), (1, [21403]))
        self.assertEqual(listing(keyword='%'), (1, [21403]))
        self.assertEqual(listing(keyword='可视化'), (1, [21404]))
        self.assertEqual(listing(keyword='['), (0, []))
        self.assertEqual(listing(skill='  '), listing())

    def test_market_pages_preserve_order_and_hide_inferred_jobs(self):
        from routers import jobs
        from services.public_snapshot import PublicSnapshot
        company = 'Pagination Fixture'
        with database.get_session() as session:
            for ident, pay in enumerate([14000, None, 5000, 300, 99999, 88888], 21200):
                session.add(database.CrawledJob(id=ident, title='岗位', company_name=company,
                    salary_min=pay, salary_max=pay, source='ai_discovered' if ident == 21204 else 'jobs',
                    data_type=2 if ident == 21205 else 1, job_description='detail only'))
            session.commit()

        def listing(**params):
            res = client.get('/api/jobs', params=params, headers=header())
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertTrue(all('description' not in row for row in body['data']))
            return body['total'], [row['id'] for row in body['data']]

        self.assertEqual(listing(company=company, sort='salary-asc', size=2), (4, [21202, 21200]))
        self.assertEqual(listing(company=company, sort='salary-desc', size=2), (4, [21200, 21202]))
        self.assertEqual(listing(company=company, sort='salary-asc', size=2, page=2), (4, [21201, 21203]))
        self.assertEqual(listing(company=company, page=999), (4, []))
        with patch.object(jobs, '_landing', PublicSnapshot(5)):
            self.assertIn(21200, listing()[1])
            with database.get_session() as session:
                session.get(database.CrawledJob, 21200).source = 'ai_discovered'
                session.commit()
            remaining = listing()[1]
            self.assertNotIn(21200, remaining)
            self.assertNotIn(21204, remaining)
            self.assertNotIn(21205, remaining)
            self.assertIn(21202, remaining)

    def test_page_first_preserves_live_order_and_final_totals(self):
        from routers import jobs
        company = 'First cards'
        with database.get_session() as s:
            for i in range(9):
                s.add(database.CrawledJob(id=21480+i, title='Java岗位', city='重庆',
                                          company_name=company, source='ai_discovered' if i == 0 else '合成样本'))
            s.commit()

        def read(**args):
            params = dict(keyword='Java', smart=True, company=company, size=3, exact_city='重庆')
            resp = client.get('/api/jobs', headers=header(), params={**params, **args})
            self.assertEqual(resp.status_code, 200)
            return resp.json()

        exact = [read(page=p) for p in (1, 2, 3, 4)]
        self.assertEqual(read(count='page'), exact[0])  # no MySQL index in the offline DB
        with patch.object(jobs, '_can_page_first', return_value=True):
            for p, original in enumerate(exact, 1):
                first = read(page=p, count='page')
                self.assertEqual(first['data'], original['data'])
                self.assertEqual(first['has_more'], p < 3)
                self.assertEqual(first['total'], None if p < 3 else 8)
            self.assertEqual(read(count='page', sort='salary-asc'), read(sort='salary-asc'))
            self.assertEqual(read(count='only')['total'], 8)
            self.assertEqual(read(count='only')['data'], [])
            with database.get_session() as s:
                s.get(database.CrawledJob, 21481).source = 'ai_discovered'
                s.get(database.CrawledJob, 21483).city = '长沙'
                s.commit()
            self.assertEqual([r['id'] for r in read(count='page')['data']], [21482, 21484, 21485])
            self.assertEqual(read(count='only')['total'], 6)
            self.assertEqual(read(count='page', page=2)['has_more'], False)
            self.assertEqual(read(count='page', keyword='无结果')['total'], 0)

    def test_full_search_when_an_older_match_extends_the_recent_prefix(self):
        from routers import jobs
        from datetime import datetime
        stamp = datetime(2037, 1, 1)
        company = 'Recent prefix'
        with database.get_session() as s:
            for i in range(8):
                s.add(database.CrawledJob(id=23200+i, company_name=company,
                                          crawl_time=stamp if i < 5 else None,
                                          title='Java工程师' if i in (0, 2, 5, 7) else 'JavaScript'))
            s.flush()
            # Cover imports where the chronological boundary has no timestamp.
            for job_id in (23205, 23206, 23207):
                s.get(database.CrawledJob, job_id).crawl_time = None
            s.commit()

        def read(page):
            params = dict(company=company, keyword='Java', smart=True, size=2, page=page, count='page')
            r = client.get('/api/jobs', headers=header(), params=params)
            self.assertEqual(r.status_code, 200)
            d = r.json()
            return [row['id'] for row in d['data']], d['total'], d['has_more']

        with patch.object(jobs, '_can_page_first', return_value=True):
            with database.get_session() as s:
                public = s.query(database.CrawledJob).filter(jobs.recruitment_filter())
                n = public.count()
            for boundary in (3, 5, n - 1, n + 1):
                with patch.object(jobs, '_RECENT_PROBE', boundary):
                    self.assertEqual(read(1), ([23200, 23202], None, True))
                    self.assertEqual(read(2), ([23205, 23207], 4, False))
                    self.assertEqual(read(3), ([], 4, False))

    def test_rare_dictionary_search_reuses_complete_public_ids_between_list_sizes(self):
        from routers import jobs
        jobs._word_window.cache_clear()
        self.addCleanup(jobs._word_window.cache_clear)
        with database.get_session() as s:
            s.add(database.CrawledJob(id=21601, title='Rust平台', city='郑州'))
            s.commit()

        def fetch(size):
            params = dict(keyword='Rust', smart=True, count='page', size=size)
            r = client.get('/api/jobs', headers=header(), params=params)
            self.assertEqual(r.status_code, 200)
            return r.json()

        with patch.object(jobs, '_can_page_first', return_value=True), patch.object(
            jobs, '_recent_probe', return_value=None
        ) as recent:
            self.assertEqual(fetch(20)['total'], 1)
            self.assertEqual([j['id'] for j in fetch(8)['data']], [21601])
            with database.get_session() as s:
                s.get(database.CrawledJob, 21601).source = 'ai_discovered'
                s.commit()
            self.assertEqual(fetch(8)['data'], [])
            self.assertEqual(recent.call_count, 2)

    def test_market_count_only_shares_live_queries_for_fixed_public_terms(self):
        from routers import jobs
        jobs._public_count.cache_clear()
        params = {'keyword': 'Python', 'smart': True, 'count': 'only'}

        def number(**extra):
            r = client.get('/api/jobs', headers=header(), params={**params, **extra})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()['data'], [])
            return r.json()['total']

        total = number()
        number(keyword='python')
        number(keyword='仅本人的搜索')
        number(smart=False)
        number(company='公司名称')
        number(skill='Python')
        number(exact_city='南京')
        number(period='7d')
        self.assertEqual(jobs._public_count.cache_info().currsize, 1)
        self.assertEqual(jobs._public_count.cache_info().hits, 1)
        with database.get_session() as s:
            s.add(database.CrawledJob(id=21700, title='Python后端岗', city='南京', source='合成样本'))
            s.commit()
        self.assertEqual(number(), total + 1)
        with database.get_session() as s:
            s.get(database.CrawledJob, 21700).source = 'ai_discovered'
            s.commit()
        self.assertEqual(number(), total)

    def test_region_choices_share_only_immutable_public_values(self):
        from routers import jobs
        with patch.object(jobs, '_locations', jobs.PublicSnapshot(15)), patch.object(
            jobs, '_location_options', return_value=(('河南', '郑州', ('中原区',)),)
        ) as read:
            jobs.job_locations()['data'][0]['districts'].append('其他')
            self.assertEqual(jobs.job_locations()['data'][0]['districts'], ['中原区'])
            read.assert_called_once()

    def test_technology_page_rechecks_cards_and_never_truncates_totals(self):
        from routers import jobs
        company = 'Word Window'
        prefix = 22300
        with database.get_session() as s:
            for i in range(6):
                s.add(database.CrawledJob(id=prefix+i, title='示例GraphQL', city='成都' if i%2 else '西安',
                                          company_name=company, salary_min=5000+i, salary_max=7000+i))
            s.commit()

        def listed(word='graphql', **opts):
            resp = client.get('/api/jobs', params=dict(keyword=word, smart=True, size=2, **opts), headers=header())
            self.assertEqual(resp.status_code, 200)
            result = resp.json()
            return result['total'], [row['id'] for row in result['data']]

        jobs._word_window.cache_clear()
        self.addCleanup(jobs._word_window.cache_clear)
        with patch.object(jobs, '_WORD_LIMIT', 4):
            self.assertEqual(listed(exact_city='成都'), (3, [22301, 22303]))
            self.assertIsNone(jobs._word_window(('graphql',)).peek())
            self.assertEqual(listed(), (6, [22300, 22301]))
            self.assertEqual(listed(page=2), (6, [22302, 22303]))
            self.assertEqual(listed(page=3), (6, [22304, 22305]))
            self.assertEqual(listed(sort='salary-desc'), (6, [22305, 22304]))
            self.assertEqual(listed(exact_city='成都'), (3, [22301, 22303]))
            with database.get_session() as s:
                s.get(database.CrawledJob, 22300).source = 'ai_discovered'
                s.get(database.CrawledJob, 22301).title = 'GraphQLService'
                s.commit()
            self.assertEqual(listed(), (4, [22302, 22303]))
            self.assertEqual(listed(page=2), (4, [22304, 22305]))
            self.assertEqual(listed('Flink'), (0, []))
            with database.get_session() as s:
                new_job = database.CrawledJob(title='Flink平台', skill_tags=['GraphQL'])
                s.add(new_job)
                s.flush()
                appended_id = new_job.id
                s.commit()
            self.assertGreater(appended_id, 22305)
            self.assertEqual(listed('Flink'), (1, [appended_id]))
            self.assertEqual(listed(page=3), (5, [appended_id]))
            self.assertEqual(listed('稀有词组'), (0, []))
            self.assertEqual(jobs._word_window.cache_info().currsize, 2)

    def test_learning_projection_marks_and_job_scope(self):
        with database.get_session() as session:
            for uid in (941, 942):
                session.add(database.Jobseeker(id=uid, email=f'skills{uid}@example.test',
                                               password='fixture', skills='Java' if uid == 941 else 'Go'))
            session.commit()
            resume = database.Resume(user_id=941, title='Scoped')
            session.add(resume)
            session.flush()
            saved_id = resume.id
            session.add_all([
                database.ResumeSection(resume_id=resume.id, section_type='personal_info',
                                       title='姓名', content={'phone': 'private-contact'}),
                database.ResumeSection(resume_id=resume.id, section_type='skills', visible=0,
                                       title='隐藏', content={'categories': [{'skills': ['private-skill']}]}),
                database.ResumeSection(resume_id=resume.id, section_type='skills',
                                       title='技能', content={'categories': [{'name': '后端', 'skills': ['SQL', 'K8s', 'Sass'],
                                                                           'photo': 'private-image'}]}),
            ])
            session.commit()
        url = '/api/learning/skills'
        def save(name, mastered=True, job=None):
            return client.post(url, headers=header(uid=941),
                               json=dict(skill_name=name, mastered=mastered, job_id=job))

        self.assertEqual(save('K8s').json()['data']['skill_name'], 'Kubernetes')
        self.assertTrue(save('Kubernetes').json()['success'])
        self.assertTrue(save('K8s', False, 7).json()['success'])
        self.assertTrue(save('K8s', True, 8).json()['success'])
        self.assertEqual(save('    ').status_code, 422)
        self.assertEqual(save('a' * 129).status_code, 422)
        data = client.get(url + '?with_profile=true', headers=header(uid=941))
        self.assertNotIn('private-', data.text)
        self.assertEqual(data.json()['profile']['recent_resume_id'], saved_id)
        self.assertNotIn('Scoped', data.text)
        self.assertEqual(data.json()['profile']['categories'], [{'name': '后端', 'skills': ['SQL', 'Kubernetes', 'Sass']}])
        self.assertEqual([(row['job_id'],row['mastered']) for row in data.json()['data']],
                         [(8,True),(7,False),(None,True)])
        self.assertNotIn('profile', client.get(url, headers=header(uid=941)).json())
        other = client.get(url + '?user_id=941&with_profile=true', headers=header(uid=942)).json()
        self.assertEqual(other['data'], [])
        self.assertEqual(other['profile']['skills'], 'Go')
        self.assertIsNone(other['profile']['recent_resume_id'])
        with database.get_session() as session:
            blank = database.Resume(user_id=942, title='unfinished')
            session.add(blank)
            session.commit()
            saved_id = blank.id
        other = client.get(url + '?with_profile=true', headers=header(uid=942)).json()['profile']
        self.assertEqual(other['skills'], 'Go')
        self.assertEqual(other['recent_resume_id'], saved_id)
        self.assertEqual(save('C++').json()['data']['skill_name'], 'C++')
        self.assertEqual(save('C', False).json()['data']['skill_name'], 'C')

    def test_header_tokens_work_with_legacy_query_handlers_and_data_is_owned(self):
        response=client.get('/api/learning/skills?user_id=2',headers=header())
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual([row['skill_name'] for row in response.json()['data']],['Python'])
        self.assertEqual(client.get('/api/resume-center/list',headers=header()).status_code,200)
        self.assertEqual(client.get('/api/jobs/stats',headers=header('enterprise')).status_code,200)
        with patch.object(quality_api,'_load_jobs',return_value=[]):
            self.assertEqual(client.get('/api/quality/plagiarism',headers=header('admin')).status_code,200)
        with patch.object(data_board,'get_dataset',return_value={'rows':[]}),patch.object(data_board,'build_overview',return_value={}):
            self.assertEqual(client.get('/api/enterprise/data-board/overview',headers=header('enterprise')).status_code,200)

    def test_wrong_role_cache_clear_cannot_delete_before_rejection(self):
        with tempfile.TemporaryDirectory() as folder:
            cache=Path(folder)/'cache';resumes=Path(folder)/'uploads'/'resumes'
            cache.mkdir();resumes.mkdir(parents=True)
            a=cache/'1_fixture.json';b=resumes/'1_fixture.txt'
            a.write_text('{}');b.write_text('fake resume')
            with patch.object(match_api,'MATCH_CACHE_DIR',str(cache)),patch.object(match_api,'UPLOAD_DIR',str(resumes.parent)):
                self.assertEqual(client.delete('/api/match/cache',headers=header('enterprise')).status_code,403)
                self.assertTrue(a.exists());self.assertTrue(b.exists())
                # Route alone must also enforce role before deletion, without middleware.
                isolated=FastAPI();isolated.include_router(match_api.router)
                with TestClient(isolated) as local:
                    self.assertEqual(local.delete('/api/match/cache',headers=header('enterprise')).status_code,403)
                self.assertTrue(a.exists());self.assertTrue(b.exists())

    def test_global_weight_calibration_requires_admin(self):
        with patch.object(enterprise,'calibrate_weights_from_feedback',return_value={'message':'offline'}) as calibrate:
            self.assertEqual(client.post('/api/enterprise/calibrate',headers=header('enterprise')).status_code,403)
            calibrate.assert_not_called()
            self.assertEqual(client.post('/api/enterprise/calibrate',headers=header('admin')).status_code,200)
            calibrate.assert_called_once()

    def test_public_bootstrap_and_capability_endpoints_are_narrow(self):
        for path in ('/api/auth/login','/api/auth/register','/api/auth/send-code','/api/auth/admin/login'):
            self.assertEqual(client.post(path,json={}).status_code,422)
        self.assertEqual(client.get('/api/health').status_code,200)
        self.assertEqual(client.get('/api/resume-center/share/'+'a'*16).json()['success'],False)
        self.assertEqual(client.get('/api/resume-center/print/'+'a'*43).status_code,404)
        self.assertEqual(client.get('/api/resume-center/share-info/1').status_code,401)
        self.assertEqual(client.delete('/api/resume-center/share/1').status_code,401)
        self.assertEqual(client.get('/api/resume-center/templates/list').status_code,401)
        self.assertEqual(client.get('/uploads/resumes/1_fake.txt').status_code,404)
        self.assertEqual(client.get('/openapi.json').status_code,401)
        with patch.dict(os.environ,{'COLLECTOR_INGEST_TOKEN':'isolated-collector-key'}):
            response=client.post('/api/collector/observations',json={'source':'test','source_job_id':'1','raw_text':'fixture','observed_at':'2026-01-01T00:00:00Z'})
            collector_registered = any(getattr(route, 'path', '') == '/api/collector/observations' for route in app.routes)
            self.assertEqual(response.status_code,403 if collector_registered else 404)

    def test_enterprise_cannot_self_verify_via_profile_update(self):
        session=database.get_session()
        try:
            user=database.Enterprise(email='profile-test@example.test',username='profile-test',password='fixture',verified=0)
            session.add(user);session.commit();uid=user.id
        finally:session.close()
        response=client.put('/api/auth/profile',headers=header('enterprise',uid),json={'verified':1,'company_desc':'updated'})
        self.assertEqual(response.status_code,200,response.text)
        with database.get_session() as session:
            user=session.query(database.Enterprise).filter_by(id=uid).one()
            self.assertEqual(user.verified,0);self.assertEqual(user.company_desc,'updated')

    def test_legacy_enterprise_flag_is_not_published_as_verified(self):
        with database.get_session() as session:
            user = database.Enterprise(email='legacy-verify@example.test', username='legacy-verify',
                                       password='fixture', company_name='Legacy Verify Fixture', verified=2)
            session.add(user)
            session.commit()
            uid = user.id
        private = client.get('/api/auth/profile', headers=header('enterprise', uid))
        public = client.get('/api/company/public/Legacy%20Verify%20Fixture', headers=header('enterprise', uid))
        for response in (private, public):
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['data']['verified'], 0)

    def test_enterprise_verification_lifecycle(self):
        from fastapi import HTTPException
        from routers.admin import review_enterprise
        from routers.company import get_company_public
        from routers.enterprise import submit_verification
        from services.enterprise_verification import VerificationDecision, VerificationSubmission

        with database.get_session() as session:
            user = database.Enterprise(email='verify-flow@example.test', username='verify-flow',
                                       password='fixture', company_name='Verification Flow Fixture')
            session.add(user)
            session.commit()
            uid = user.id
        enterprise = {'user_id': uid}
        reviewer = {'user_id': 1}
        valid = VerificationSubmission(credit_code='91110108551385082Q')
        with self.assertRaises(HTTPException) as invalid:
            submit_verification(VerificationSubmission(credit_code='911101085513850820'), enterprise)
        self.assertEqual(invalid.exception.status_code, 422)
        first = submit_verification(valid, enterprise)['data']
        self.assertEqual(first['status'], 'pending')
        self.assertEqual(submit_verification(valid, enterprise)['data'], first)
        self.assertEqual(get_company_public('Verification Flow Fixture')['data']['verified'], 0)
        with self.assertRaises(HTTPException) as unchecked:
            review_enterprise(uid, VerificationDecision(submission_id=first['submission_id'],
                              approved=True, note='No checks'), reviewer)
        self.assertEqual(unchecked.exception.status_code, 422)
        review_enterprise(uid, VerificationDecision(submission_id=first['submission_id'],
                          approved=False, note='Missing authorization'), reviewer)
        second = submit_verification(valid, enterprise)['data']
        self.assertNotEqual(first['submission_id'], second['submission_id'])
        stale = VerificationDecision(submission_id=first['submission_id'], approved=True,
                                     registration_checked=True, authorization_checked=True, note='Checked')
        with self.assertRaises(HTTPException) as conflict:
            review_enterprise(uid, stale, reviewer)
        self.assertEqual(conflict.exception.status_code, 409)
        review_enterprise(uid, stale.model_copy(update={'submission_id': second['submission_id']}), reviewer)
        self.assertEqual(get_company_public('Verification Flow Fixture')['data']['verified'], 1)
        token = header('enterprise', uid)['Authorization'].split()[-1]
        auth.update_profile(auth.ProfileUpdate(company_name='Changed Name'), token)
        auth.update_profile(auth.ProfileUpdate(company_name='Verification Flow Fixture'), token)
        self.assertEqual(get_company_public('Verification Flow Fixture')['data']['verified'], 0)

    def test_apply_requires_unique_current_approved_enterprise(self):
        from uuid import uuid4

        cases = [
            ('unsubmitted', None), ('pending', 'pending'), ('rejected', 'rejected'),
            ('revoked', 'revoked'), ('renamed', 'approved'), ('partial_name', 'approved'),
            ('duplicate', 'approved'), ('approved', 'approved'),
        ]
        with database.get_session() as session:
            seeker = database.Jobseeker(email='apply-verification@example.test', password='fixture')
            session.add(seeker)
            session.commit()
            seeker_id = seeker.id

        for label, status in cases:
            with self.subTest(case=label):
                company = f'Apply Verification {label}'
                with database.get_session() as session:
                    enterprise = database.Enterprise(email=f'apply-{label}@example.test',
                        password='fixture', company_name=company, verified=2)
                    session.add(enterprise)
                    session.flush()
                    if status:
                        session.add(database.EnterpriseVerification(enterprise_id=enterprise.id,
                            submission_id=uuid4().hex, company_name=company, credit_code='91110108551385082Q',
                            status=status))
                    if label == 'renamed':
                        enterprise.company_name = company + ' Changed'
                    if label == 'duplicate':
                        session.add(database.Enterprise(email='apply-duplicate-2@example.test',
                            password='fixture', company_name=company))
                    job = database.CrawledJob(data_type=1, title='Verification Test Job',
                        company_name=enterprise.company_name if label != 'partial_name' else company[:-4],
                        skill_tags=['Python'], source_url='https://jobs.example.test/verification')
                    session.add(job)
                    session.commit()
                    job_id, enterprise_id = job.id, enterprise.id
                    counts = [session.query(model).count() for model in
                              (database.Job, database.MatchRecord, database.Message)]

                headers = header(uid=seeker_id)
                channel = client.get(f'/api/apply/channel/{job_id}', headers=headers)
                self.assertEqual(channel.status_code, 200, channel.text)
                self.assertEqual(channel.json()['data']['onboarded'], label == 'approved')
                company_card = client.get('/api/company/public/' + job.company_name, headers=headers)
                if label == 'duplicate':
                    self.assertEqual(company_card.status_code, 409, company_card.text)
                elif label != 'partial_name':
                    self.assertEqual(company_card.json()['data']['verified'], int(label == 'approved'))
                if label == 'approved':
                    changed = client.post(f'/api/apply/{job_id}', json={'recipient_id': enterprise_id + 100}, headers=headers)
                    self.assertEqual(changed.json()['error']['code'], 'CHANNEL_CHANGED')
                    self.assertIsNone(channel.json()['data']['match_record_id'])
                    for field in ('confirmed_title', 'confirmed_location'):
                        stale = client.post(f'/api/apply/{job_id}', json={
                            'recipient_id': enterprise_id, field: 'changed while typing'}, headers=headers)
                        self.assertEqual(stale.json()['error']['code'], 'POSTING_CHANGED')
                response = client.post(f'/api/apply/{job_id}', json={}, headers=headers)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()['success'], label == 'approved', response.text)
                with database.get_session() as session:
                    updated_counts = [session.query(model).count() for model in
                                      (database.Job, database.MatchRecord, database.Message)]
                    if label != 'approved':
                        self.assertEqual(response.json()['error']['code'], 'NOT_ONBOARDED')
                        self.assertEqual(updated_counts, counts)
                    else:
                        self.assertEqual(updated_counts, [count + 1 for count in counts])
                        match = session.get(database.MatchRecord, response.json()['data']['match_record_id'])
                        self.assertEqual(session.get(database.Job, match.job_id).enterprise_id, enterprise_id)
                        self.assertEqual(match.jobseeker_id, seeker_id)
                        self.assertEqual(session.get(database.Job, match.job_id).status, 'inquiry')
                        self.assertNotIn('已投递简历', session.query(database.Message)
                                         .filter_by(match_record_id=match.id).first().content)
                        again = client.post(f'/api/apply/{job_id}', json={}, headers=headers)
                        self.assertTrue(again.json()['data']['existing'])
                        detail = client.get(f'/api/apply/channel/{job_id}', headers=headers).json()['data']
                        self.assertEqual(detail['match_record_id'], match.id)
                        self.assertTrue(detail['applied'])
                        other = client.get(f'/api/apply/channel/{job_id}', headers=header(uid=seeker_id + 1))
                        self.assertIsNone(other.json()['data']['match_record_id'])
                        self.assertEqual(session.query(database.Message).filter_by(match_record_id=match.id).count(), 1)
                        employer = header('enterprise', enterprise_id)
                        def get(path, token=employer):
                            res = client.get('/api/' + path, headers=token)
                            self.assertEqual(res.status_code, 200, res.text)
                            self.assertTrue(res.json()['success'], res.text)
                            return res.json()['data']
                        self.assertEqual(get('enterprise/jobs')['total'], 0)
                        self.assertEqual(get('enterprise/candidates')['total'], 0)
                        self.assertEqual(get('enterprise/dashboard')['recent_jobs'], [])
                        self.assertEqual(get('admin/jobs?status=inquiry', header('admin'))['total'], 0)
                        self.assertEqual(client.get(f'/api/enterprise/jobs/{match.job_id}',
                                                    headers=employer).status_code, 404)
                        for role, token, badge in [('enterprise', employer, 1), ('jobseeker', headers, 0)]:
                            data = get(f'{role}/conversations', token)
                            conv, = data['conversations']
                            self.assertIsNone(conv['match_score'])
                            self.assertEqual(conv['match_record_id'], match.id)
                            self.assertEqual(conv['unread_count'], badge)
                            self.assertEqual(data['unread_total'], badge)
                            self.assertEqual(get(f'{role}/unread-total', token)['unread_total'], badge)
                            self.assertEqual(get(f'{role}/messages/{match.id}', token)['total'], 1)
                        read = client.post(f'/api/enterprise/messages/read?match_record_id={match.id}',
                                           headers=employer)
                        self.assertTrue(read.json()['success'], read.text)
                        self.assertEqual(get('enterprise/unread-total')['unread_total'], 0)
                        item = database.CrawledJob(data_type=1, title='Closed Test Job',
                            company_name=company, city='杭州', skill_tags=['Go'])
                        session.add_all([item, database.Job(title=item.title, location='杭州',
                                         enterprise_id=enterprise_id, status='closed')])
                        session.commit()
                        closed = get(f'apply/channel/{item.id}', headers)
                        self.assertTrue(closed['closed'])
                        self.assertFalse(closed['applied'])
                        self.assertIsNone(closed['match_record_id'])
                        attempt = client.post(f'/api/apply/{item.id}', json={'confirmed_title': item.title,
                            'confirmed_location': '杭州', 'recipient_id': enterprise_id}, headers=headers)
                        self.assertEqual(attempt.json()['error']['code'], 'CLOSED')
                        updated_counts[0] += 1
                        record = session.get(database.EnterpriseVerification, enterprise_id)
                        record.status = 'revoked'
                        session.commit()
                if label == 'approved':
                    status_response = client.get(f'/api/apply/status?job_id={job_id}', headers=headers)
                    self.assertTrue(status_response.json()['data']['applied'])
                    unverified = client.get(f'/api/apply/channel/{job_id}', headers=headers)
                    self.assertFalse(unverified.json()['data']['onboarded'])
                    self.assertIsNone(unverified.json()['data']['match_record_id'])
                    repeated = client.post(f'/api/apply/{job_id}', json={}, headers=headers)
                    self.assertEqual(repeated.json()['error']['code'], 'NOT_ONBOARDED')
                    with database.get_session() as session:
                        self.assertEqual([session.query(model).count() for model in
                            (database.Job, database.MatchRecord, database.Message)], updated_counts)

    def test_chat_history_is_stable_across_new_arrivals_and_read_is_scoped(self):
        with database.get_session() as s:
            seeker = database.Jobseeker(password='fixture')
            ent = database.Enterprise(company_name='Paging Fixture', password='fixture')
            s.add_all([seeker, ent])
            s.flush()
            job = database.Job(enterprise_id=ent.id, title='岗位', skills_required='Python')
            s.add(job)
            s.flush()
            rec = database.MatchRecord(job_id=job.id, jobseeker_id=seeker.id, status='communicating')
            s.add(rec)
            s.flush()
            rid, eid, sid = rec.id, ent.id, seeker.id
            def incoming(n):
                return database.Message(match_record_id=rid, sender_type='enterprise', sender_id=eid,
                                        content=str(n), is_read=0)
            s.add_all(incoming(i) for i in range(105))
            s.commit()

        token = header('jobseeker', sid)
        def batch(query):
            res = client.get(f'/api/jobseeker/messages/{rid}?size=50&{query}', headers=token)
            self.assertEqual(res.status_code, 200)
            return res.json()['data']
        self.assertEqual(batch('page=1')['messages'][0]['content'], '0')
        recent = batch('latest=true')
        self.assertTrue(recent['has_older'])
        current = recent['messages']
        self.assertEqual([row['content'] for row in current], [str(i) for i in range(55, 105)])
        with database.get_session() as s:
            s.add(incoming(105))
            s.commit()
        delta = batch('after=' + str(current[-1]['id']))
        self.assertEqual([m['content'] for m in delta['messages']], ['105'])
        self.assertFalse(delta['has_newer'])
        self.assertTrue(batch('after=0')['has_newer'])
        older = batch('before=' + str(current[0]['id']))
        self.assertEqual(older['messages'][-1]['content'], '54')
        first = batch('before=' + str(older['messages'][0]['id']))
        self.assertFalse(first['has_older'])
        self.assertEqual(len(first['messages']), 5)
        url = f'/api/jobseeker/messages/read?match_record_id={rid}'
        self.assertEqual(client.post(url, headers=token, json={'ids': []}).status_code, 422)
        for _ in range(2):
            result = client.post(url, headers=token, json={'ids': [m['id'] for m in current]})
            self.assertTrue(result.json()['success'], result.text)
        summary = client.get('/api/jobseeker/conversations', headers=token).json()['data']
        self.assertEqual(summary['unread_total'], 56)
        self.assertEqual(summary['conversations'][0]['last_message'], '105')
        self.assertEqual(summary['conversations'][0]['unread_count'], 56)
        self.assertEqual(client.get('/api/enterprise/unread-total', headers=header('enterprise', eid))
                         .json()['data']['unread_total'], 0)

    def test_message_sending_rechecks_enterprise_verification(self):
        from uuid import uuid4

        with database.get_session() as session:
            seeker = database.Jobseeker(email='message-verification@example.test', password='fixture')
            enterprise = database.Enterprise(email='message-verification-enterprise@example.test',
                password='fixture', company_name='Message Verification Company', verified=2)
            session.add_all([seeker, enterprise])
            session.flush()
            job = database.Job(enterprise_id=enterprise.id, title='Message Test Job')
            session.add(job)
            session.flush()
            match = database.MatchRecord(job_id=job.id, jobseeker_id=seeker.id, status='pending')
            session.add(match)
            session.commit()
            seeker_id, enterprise_id, match_id = seeker.id, enterprise.id, match.id

        for state in ('unsubmitted', 'pending', 'rejected', 'revoked', 'approved', 'renamed'):
            with self.subTest(state=state):
                with database.get_session() as session:
                    record = session.get(database.EnterpriseVerification, enterprise_id)
                    if state != 'unsubmitted':
                        if record is None:
                            record = database.EnterpriseVerification(enterprise_id=enterprise_id,
                                submission_id=uuid4().hex, company_name='Message Verification Company',
                                credit_code='91110108551385082Q')
                            session.add(record)
                        record.status = 'approved' if state == 'renamed' else state
                    if state == 'renamed':
                        session.get(database.Enterprise, enterprise_id).company_name = 'Changed Message Company'
                    session.commit()
                    before = session.query(database.Message).count()
                for role, uid, path in (
                    ('jobseeker', seeker_id, '/api/jobseeker/messages'),
                    ('enterprise', enterprise_id, '/api/enterprise/messages'),
                ):
                    response = client.post(path, headers=header(role, uid),
                        json={'match_record_id': match_id, 'content': 'verification regression'})
                    self.assertEqual(response.status_code, 200 if state == 'approved' else 403, response.text)
                with database.get_session() as session:
                    self.assertEqual(session.query(database.Message).count(), before + (2 if state == 'approved' else 0))
                history = client.get(f'/api/jobseeker/messages/{match_id}', headers=header(uid=seeker_id))
                self.assertEqual(history.status_code, 200, history.text)

    def test_existing_ownership_regressions(self):
        spec=importlib.util.spec_from_file_location('ownership_suite',BACKEND/'tests'/'test_authz.py')
        suite=importlib.util.module_from_spec(spec);spec.loader.exec_module(suite)
        with tempfile.TemporaryDirectory() as folder,patch.object(auth,'UPLOAD_DIR',str(Path(folder)/'uploads')):
            suite.BACKEND_ROOT=folder
            try:suite.main()
            except SystemExit as result:self.assertEqual(result.code,0)


if __name__=='__main__':unittest.main(verbosity=2)
