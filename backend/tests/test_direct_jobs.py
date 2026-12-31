"""A listed job is a revocable invitation to message, never a resume submission."""
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import create_engine, create_mock_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import CreateTable

from test_all_api_auth import client, database as db, header


class StartupSchema(unittest.TestCase):
    def test_only_sqlite_bootstraps_publication_and_receipt_tables(self):
        manual = {'job_publications', 'job_save_receipts', 'resume_draft_receipts'}
        tables = set(db.Base.metadata.tables)
        self.assertTrue(manual <= tables)
        for url, expected in [('mysql+pymysql://', tables - manual), ('sqlite://', tables)]:
            with self.subTest(url=url):
                statements = []
                engine = create_mock_engine(url, lambda sql, *args, **kw: statements.append(sql))
                with patch.object(db, 'engine', engine):
                    db.init_db()
                created = {s.element.name for s in statements if isinstance(s, CreateTable)}
                self.assertEqual(created, expected)


class DirectJobs(unittest.TestCase):
    path = '/api/enterprise/jobs'

    def setUp(self):
        # 隔离批量岗位和已公开的职位，避免影响其他用例的分页和关键词匹配。
        engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        self.addCleanup(engine.dispose)
        self.enterContext(patch.object(db, 'SessionLocal', sessionmaker(bind=engine)))
        db.Base.metadata.create_all(engine)
        db.ResumeBase.metadata.create_all(engine)
        self.approval = uuid4().hex
        # 公司名也是搜索字段，随机十六进制前缀可能命中单字母技术词 C。
        self.company = '示例企业' + str(int(self.approval[:9], 16))
        self.role = dict(title='测试工程师' + self.approval[:8], description='开发测试工具',
                         location='郑州', skills_required='Python，SQL', salary_min=12, salary_max=20)
        with db.get_session() as s:
            org = db.Enterprise(email=self.approval + '@example.test', company_name=self.company, password='test')
            who = db.Jobseeker(email='s' + self.approval + '@example.test', password='test', skills='Python',
                              real_name='不应发送', username=self.approval[:12], target_city='不应发送')
            s.add_all([org, who])
            s.flush()
            self.org, self.uid = org.id, who.id
            s.add(db.EnterpriseVerification(enterprise_id=org.id, submission_id=self.approval, status='approved',
                                             company_name=self.company, credit_code='000000000000000000'))
            s.commit()
        self.hr, self.seeker = header('enterprise', self.org), header('jobseeker', self.uid)

    def post(self, **kw):
        return client.post(self.path, headers=self.hr, json={**self.role, 'publish_as': self.approval, **kw})

    def listed(self, **params):
        result = client.get('/api/jobs', headers=self.seeker,
                            params={'keyword': self.company, 'direct_page': 1, **params})
        self.assertTrue(result.json()['success'])
        return result.json()['direct']

    def details(self, job):
        return client.get(f"{self.path}/{job['id']}", headers=self.hr).json()['data']

    def change(self, job, **kw):
        return client.put(f"{self.path}/{job['id']}", headers=self.hr,
                          json={**self.role, 'publish_as': self.approval, 'expected_version': job['version'], **kw})

    def test_technical_words_filter_titles_skills_companies_and_direct_publications(self):
        from services import job_market
        from services.public_snapshot import PublicSnapshot
        # Check direct openings before the first matching market records arrive.
        self.post(title='JavaScript研发', skills_required='MySQL、MongoDB', location='开封')
        self.post(title='高级Java17工程师', skills_required='Python、SQL', location='开封')
        self.assertEqual([j['title'] for j in self.listed(keyword='java', smart=True, exact_city='开封')['items']],
                         ['高级Java17工程师'])
        self.assertEqual(len(self.listed(keyword='SQL', smart=True, exact_city='开封')['items']), 1)

        with db.get_session() as session:
            for title, tags in [('小程序', 'JavaScript、Python、MySQL'), ('高级Java开发', 'SQL、Python'),
                                ('全栈', 'JDK17、Python'), ('后端', 'Python、Node.js、Django、MongoDB'),
                                ('Golang工程师', 'Python、Kubernetes'), ('C++工程师', 'C#、Python')]:
                session.add(db.CrawledJob(title=title, company_name=self.company, skill_tags=tags.split('、')))
            session.commit()

        def titles(text, smart=True):
            args = dict(keyword=text, company=self.company, smart=smart)
            r = client.get('/api/jobs', headers=self.seeker, params=args)
            self.assertEqual(r.status_code, 200)
            return {j['title'] for j in r.json()['data']}

        with patch.object(job_market, '_index', PublicSnapshot(30)):
            java = {'高级Java开发', '全栈'}
            self.assertEqual(titles(' Java '), java)
            self.assertEqual(titles('Java', False), {'高级Java开发', '小程序'})
            self.assertEqual(titles('JS'), {'小程序'})
            self.assertEqual(titles('SQL'), {'高级Java开发'})
            self.assertEqual(titles('Go'), {'Golang工程师'})
            self.assertEqual(titles('K8s'), {'Golang工程师'})
            def find(word):
                return client.post('/api/match/recommend', headers=self.seeker,
                                   json=dict(skills=['Python'], keyword=word, smart=True, n=50)).json()
            by_skill = find('K8s')
            by_title = find('Go')
            self.assertEqual(by_skill['data'][0]['job']['search_skill'], 'Kubernetes')
            self.assertTrue(by_title['cache_hit'])
            self.assertNotIn('search_skill', by_title['data'][0]['job'])
            self.assertEqual(by_title['data'][0]['overall'], by_skill['data'][0]['overall'])
            self.assertEqual(titles('C'), set())
            self.assertEqual(titles('C++'), {'C++工程师'})
            self.assertEqual(titles('C#'), {'C++工程师'})
            self.assertEqual(titles('高级'), {'高级Java开发'})
            self.assertEqual(titles('[a-z]+'), set())
            r = client.post('/api/match/recommend', headers=self.seeker,
                            json=dict(skills=['Python'], keyword='jAvA', smart=True, n=50))
            self.assertEqual({item['title'] for item in r.json()['data'] if item['company'] == self.company}, java)
            with db.get_session() as session:
                target = session.query(db.CrawledJob).filter_by(company_name=self.company, title='全栈').one()
                target.skill_tags = ['JavaScript', 'Python']
                session.commit()
            self.assertEqual(titles('Java'), {'高级Java开发'})

    def test_same_calendar_days_in_search_recommendations_and_direct_jobs(self):
        from services import job_market
        from time_util import CST

        clock = datetime(2026, 12, 2, 0, 1, tzinfo=CST)
        now = clock.astimezone(timezone.utc).replace(tzinfo=None)
        edge = now.replace(minute=0) - timedelta(days=6)
        direct = self.post().json()['data']
        with db.get_session() as s:
            publication = s.get(db.JobPublication, direct['id'])
            publication.published_at = edge
            # Outside the selected area, the best 50 candidates share more skills.
            def add(day, city='郑州市', area='中原区', **fields):
                row = db.CrawledJob(title='开发', company_name=self.company, city=city, area=area,
                                    skill_tags=fields.pop('tags', ['Python', 'Java']), crawl_time=day, **fields)
                s.add(row)
                s.flush()
                return row.id
            for _ in range(60):
                add(now, city='北京', tags=['Python', 'SQL'])
            key = add(edge)
            older = add(edge - timedelta(seconds=1))
            today = add(now)
            add(edge, area='二七区')
            add(now + timedelta(seconds=1))
            add(None)
            add(now, source='ai_discovered')
            add(now, data_type=2)
            s.commit()
        search = dict(keyword=self.company, province='河南省', exact_city='郑州', district='中原区')

        def matching(**scope):
            data = client.post('/api/match/recommend', headers=self.seeker,
                               json=dict(skills=['Python', 'SQL'], **scope)).json()
            self.assertTrue(data['filters_applied'])
            self.assertEqual(data['coverage']['tagged'], data['coverage']['total'])
            self.assertEqual(data['coverage']['total'], len(data['data']))
            return {r['job_id'] for r in data['data']}

        with patch('routers.jobs.datetime') as dt, patch('routers.match_api.current_market', return_value=job_market._scan()):
            dt.now.return_value = clock
            for period, expected in [('7d', {key, today}), ('30d', {key, older, today})]:
                q = {**search, 'period': period}
                data = client.get('/api/jobs', headers=self.seeker, params=q).json()
                self.assertEqual(data['period'], period)
                self.assertEqual({r['id'] for r in data['data']}, expected)
                self.assertEqual(matching(**q), expected)
            self.assertEqual(matching(**{**search, 'keyword': self.company + '%'}), set())
            self.assertEqual(len(self.listed(period='7d')['items']), 1)
            dt.now.return_value = clock + timedelta(days=1)
            self.assertEqual(len(self.listed(period='7d')['items']), 0)
            self.assertEqual(len(self.listed(period='30d', sort='salary-desc')['items']), 1)
            dt.now.return_value = clock
            with db.get_session() as s:
                s.get(db.CrawledJob, key).city = '安阳'
                s.commit()
            self.assertEqual(matching(**search, period='7d'), {today})
            self.assertEqual(matching(**search, period='30d'), {today, older})

        self.assertEqual(client.get('/api/jobs?period=0d', headers=self.seeker).status_code, 422)
        for fields, status in [(dict(period='0d'), 422), (dict(district='中原区'), 400),
                               (dict(province='无效省份'), 400)]:
            result = client.post('/api/match/recommend', headers=self.seeker, json={'skills': ['Python'], **fields})
            self.assertEqual(result.status_code, status)

    def test_only_explicit_current_active_jobs(self):
        old = client.post(self.path, headers=self.hr, json=self.role).json()['data']
        self.assertFalse(old['listed'])
        self.assertEqual(len(self.listed()['items']), 0)
        self.assertEqual(self.post(publish_as='a' * 32).status_code, 409)
        for fields in [dict(status='draft'), dict(status='closed'), dict(description=' '), dict(location='')]:
            self.assertEqual(self.post(**fields).status_code, 422)
        self.assertEqual(self.change(old).json()['data']['listed'], True)
        self.assertEqual(len(self.listed()['items']), 1)
        rows = client.get(self.path, headers=self.hr).json()['data']
        self.assertEqual(rows['publisher']['company'], self.company)
        self.assertTrue(rows['jobs'][0]['listed'])
        for extra in ({'exact_city': '北京'}, {'district': '中原区', 'exact_city': '郑州'}, {'keyword': self.company+'%'}):
            self.assertEqual(len(self.listed(**extra)['items']), 0)
        self.assertEqual(len(self.listed(exact_city='郑州市', keyword=self.role['title'])['items']), 1)
        for who in [self.hr, header('admin')]:
            result = client.get('/api/jobs', params={'direct_page': 1}, headers=who)
            self.assertEqual(result.status_code, 403)
        public = client.get('/api/jobs', params={'keyword': self.company}, headers=self.seeker).json()
        self.assertNotIn('direct', public)
        self.assertEqual(public['total'], 0)

    def test_replaying_a_lost_response_cannot_duplicate_or_republish(self):
        key = uuid4().hex
        first = self.post(request_id=key).json()['data']
        self.assertEqual(self.post(request_id=key).json()['data']['id'], first['id'])
        self.assertEqual(self.post(request_id=key, title='另一份工作').status_code, 409)
        payload = {**self.role, 'publish_as': self.approval, 'request_id':key}
        url = self.path + '/check-save'
        self.assertIsNone(client.post(url, headers=header('enterprise', self.org + 9999), json=payload).json()['data'])
        self.assertEqual(client.post(url, headers=self.hr, json=payload).json()['data']['id'], first['id'])
        edit_key = uuid4().hex
        update = self.change(first, request_id=edit_key, description='职责更新').json()['data']
        repeated = self.change(first, request_id=edit_key, description='职责更新').json()['data']
        self.assertEqual(update['version'], repeated['version'])
        r = client.post(url, headers=self.hr, params={'job_id':first['id']},
                        json={**payload,'request_id':edit_key,'expected_version':first['version'],'description':'职责更新'})
        self.assertEqual(r.json()['data']['version'], repeated['version'])
        self.assertEqual(len(self.listed()['items']), 1)
        client.patch(f"{self.path}/{first['id']}/status", headers=self.hr, json={'status':'closed'})
        self.assertFalse(self.post(request_id=key).json()['data']['listed'])
        self.assertEqual(len(self.listed()['items']), 0)
        self.assertEqual(client.get(self.path, headers=self.hr).json()['data']['total'], 1)

    def test_stale_close_undo_and_delete_do_not_discard_a_different_edit(self):
        job = self.post().json()['data']
        listed = client.get(self.path, headers=self.hr).json()['data']['jobs'][0]
        url = f"{self.path}/{job['id']}"
        edit = self.change(job, description='另一位同事已更新职责').json()['data']
        def status(state, previous):
            return client.patch(url + '/status', headers=self.hr,
                                json={'status': state, 'expected_version': previous['version']})
        self.assertEqual(status('closed', job).status_code, 409)
        self.assertEqual(listed['version'], job['version'])
        self.assertTrue(self.details(job)['listed'])
        closed = status('closed', edit).json()['data']
        draft = self.change(closed, publish_as=None, status='draft').json()['data']
        self.assertEqual(status('active', closed).status_code, 409)
        def delete(previous):
            return client.delete(url, headers=self.hr, params={'expected_version': previous['version']})
        self.assertEqual(delete(closed).status_code, 409)
        self.assertEqual(self.details(job)['status'], 'draft')
        self.assertTrue(delete(draft).json()['success'])

    def test_older_writer_and_company_rename_fail_closed(self):
        job = self.post().json()['data']
        ref = self.listed()['items'][0]['reference']
        with db.get_session() as s:
            s.get(db.Job, job['id']).description = '未完成的内部内容'
            s.commit()
        self.assertEqual(self.listed()['items'], [])
        self.assertGone(ref)
        self.assertFalse(self.details(job)['listed'])
        self.change(self.details(job))
        ref = self.listed()['items'][0]['reference']
        with db.get_session() as s:
            s.get(db.Enterprise, self.org).company_name += '新'
            s.commit()
        self.assertEqual(self.listed(keyword=self.role['title'])['items'], [])
        self.assertGone(ref)
        self.assertFalse(self.details(job)['listed'])

    def test_changed_description_invalidates_previous_confirmation(self):
        job = self.post().json()['data']
        ref = self.listed()['items'][0]['reference']
        refreshed = self.change(job, description='岗位职责已变化').json()['data']
        self.assertNotEqual(job['version'], refreshed['version'])
        self.assertEqual(self.change(job).status_code, 409)
        self.assertEqual(self.change(refreshed, expected_version=None).status_code, 409)
        self.assertEqual(self.details(job)['description'], '岗位职责已变化')
        self.assertNotEqual(self.listed()['items'][0]['reference'], ref)
        self.assertGone(ref)
        self.assertFalse(self.change(refreshed, publish_as=None).json()['data']['listed'])
        self.assertEqual(len(self.listed()['items']), 0)

    def assertGone(self, ref):
        url = '/api/apply/direct/' + ref
        for r in (client.get(url, headers=self.seeker), client.post(url, headers=self.seeker, json=self.greeting())):
            self.assertEqual(r.json()['error']['code'], 'JOB_NOT_FOUND')
        with db.get_session() as s:
            self.assertFalse(s.query(db.Message).filter_by(sender_type='jobseeker', sender_id=self.uid).first())

    def greeting(self):
        return {'message': '请问可否参加校招？', 'confirmed_title': self.role['title'],
                'confirmed_location': self.role['location'], 'recipient_id': self.org}

    def test_reopening_and_reverification_never_republish(self):
        job = self.post().json()['data']
        ref = self.listed()['items'][0]['reference']
        for status in ['closed', 'active']:
            out = client.patch(f"{self.path}/{job['id']}/status", headers=self.hr, json={'status':status})
            self.assertFalse(out.json()['data']['listed'])
            self.assertGone(ref)
            self.assertEqual(len(self.listed()['items']), 0)
        self.assertEqual(self.change(job).status_code, 409)
        self.assertTrue(self.change(self.details(job)).json()['data']['listed'])
        ref = self.listed()['items'][0]['reference']
        for status in ['rejected', 'approved']:
            with db.get_session() as s:
                auth = s.get(db.EnterpriseVerification, self.org)
                auth.status = status
                if status == 'approved':
                    auth.submission_id = uuid4().hex
                s.commit()
            self.assertEqual(len(self.listed()['items']), 0)
            self.assertGone(ref)
            self.assertFalse(self.details(job)['listed'])
            self.assertIn(self.post().status_code, [403,409])

    def test_chat_identity_survives_reverification_and_checks_the_draft_recipient(self):
        self.post()
        url = '/api/apply/direct/' + self.listed()['items'][0]['reference']
        record = client.post(url, headers=self.seeker, json=self.greeting()).json()['data']['match_record_id']
        thread = '/api/jobseeker/messages/' + str(record)

        def inbox():
            data = client.get('/api/jobseeker/conversations', headers=self.seeker).json()['data']
            return data['conversations'][0]

        def history():
            return client.get(thread + '?latest=true', headers=self.seeker).json()['data']

        def send(name):
            return client.post('/api/jobseeker/messages', headers=self.seeker,
                               json={'content': '准备后续面试', 'match_record_id': record, 'expected_company': name})

        self.assertEqual(inbox()['company'], self.company)
        renamed = self.company + '新名称'
        saved = client.put('/api/auth/profile', headers=self.hr, json={'company_name': renamed})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertNotIn(renamed, str(inbox()))
        self.assertFalse(inbox()['can_send'])
        self.assertFalse(history()['can_send'])
        self.assertNotIn(renamed, str(history()))
        self.assertFalse(client.get('/api/enterprise/messages/' + str(record),
                                    headers=self.hr).json()['data']['can_send'])
        self.assertEqual(send(self.company).status_code, 403)
        self.assertEqual(history()['messages'][0]['content'], self.greeting()['message'])

        verify = '/api/enterprise/verification'
        other = client.post(verify, json={'credit_code': '91110108551385082Q'}, headers=self.hr)
        self.assertEqual(other.status_code, 409, other.text)
        same = client.post(verify, json={'credit_code': '000000000000000000'}, headers=self.hr)
        self.assertEqual(same.status_code, 200, same.text)
        self.assertFalse(history()['can_send'])
        self.assertNotIn(renamed, str(inbox()))
        review = client.post(f'/api/admin/enterprises/{self.org}/verification', headers=header('admin', 1), json={
            'submission_id': same.json()['data']['submission_id'], 'approved': True, 'note': 'fixture',
            'registration_checked': True, 'authorization_checked': True})
        self.assertEqual(review.status_code, 200, review.text)
        self.assertEqual(history()['company'], renamed)
        self.assertTrue(inbox()['can_send'])
        self.assertEqual(send(self.company).status_code, 409)
        self.assertEqual(len(history()['messages']), 1)
        self.assertEqual(send(renamed).status_code, 200)
        self.assertEqual(len(history()['messages']), 2)
        self.assertNotIn('credit_code', str(history()))

    def test_recovery_uses_sender_conversation_and_last_observed_message(self):
        self.post()
        url = '/api/apply/direct/' + self.listed()['items'][0]['reference']
        record = client.post(url, headers=self.seeker, json=self.greeting()).json()['data']['match_record_id']

        def send(role, sender, body):
            return client.post('/api/' + role + '/messages', headers=sender,
                               json={'match_record_id': record, **body})

        text = '下午三点可以吗？'
        req = dict(content=text, after_id=0)
        ids = set()
        for role, auth in [('jobseeker', self.seeker), ('enterprise', self.hr)]:
            self.assertEqual(send(role, header(role, 9500000), req).status_code, 404)
            self.assertEqual(send(role, auth, dict(content=text, after_id=-1)).status_code, 422)
            first = send(role, auth, req).json()['data']
            self.assertEqual(first['sender_type'], role)
            self.assertEqual(send(role, auth, req).json()['data'], first)
            second = send(role, auth, {**req, 'after_id': first['id']}).json()['data']
            self.assertGreater(second['id'], first['id'])
            ids.update((first['id'], second['id']))
        self.assertEqual(len(ids), 4)
        # Older clients can intentionally repeat a message without a cursor.
        for _ in range(2):
            ids.add(send('jobseeker', self.seeker, dict(content=text)).json()['data']['id'])
        self.assertEqual(len(ids), 6)
        with db.get_session() as session:
            self.assertEqual(session.query(db.Message).filter_by(match_record_id=record, content=text).count(), 6)
            session.get(db.EnterpriseVerification, self.org).status = 'rejected'
            session.commit()
        for role, auth in [('jobseeker', self.seeker), ('enterprise', self.hr)]:
            self.assertEqual(send(role, auth, req).status_code, 403)

    def test_pages_and_contact_without_qualification_or_identity_leak(self):
        for i in range(4):
            self.post(salary_min=11+i)
        first = self.listed(sort='salary-asc')
        self.assertTrue(first['has_more'])
        self.assertEqual(len(first['items']), 3)
        rest = self.listed(sort='salary-asc', direct_page=2)
        self.assertFalse(rest['has_more'])
        rows = first['items'] + rest['items']
        self.assertEqual([job['salary'] for job in rows], [f'{i}K-20K' for i in range(11,15)])
        self.assertEqual(len({job['reference'] for job in rows}), 4)
        for key in ['enterprise_id','id','job_id','submission_id','credit_code','candidates','email']:
            self.assertNotIn(key, rows[0])
        url = '/api/apply/direct/' + rows[0]['reference']
        self.assertFalse(client.get(url, headers=self.seeker).json()['data']['applied'])
        self.assertEqual(client.get(url, headers=self.hr).status_code, 403)
        self.assertEqual(client.post(url, headers=self.seeker, json={}).status_code, 422)
        bad = client.post(url, headers=self.seeker, json={**self.greeting(),'recipient_id':self.org + 1})
        self.assertEqual(bad.json()['error']['code'], 'CHANNEL_CHANGED')
        first, repeat = [client.post(url, headers=self.seeker, json=self.greeting()).json()['data'] for _ in range(2)]
        record = first['match_record_id']
        self.assertEqual(repeat['match_record_id'], record)
        self.assertTrue(repeat['existing'])
        self.assertTrue(client.get(url, headers=self.seeker).json()['data']['applied'])
        with db.get_session() as s:
            mr = s.get(db.MatchRecord, record)
            self.assertEqual(s.get(db.Job, mr.job_id).status, db.Job.INQUIRY)
            self.assertEqual(s.query(db.Message).filter_by(match_record_id=record).one().content, self.greeting()['message'])
        incoming = client.get('/api/enterprise/conversations', headers=self.hr)
        self.assertNotIn('不应发送', incoming.text)
        self.assertIsNone(incoming.json()['data']['conversations'][0]['match_score'])
        reply = client.post('/api/enterprise/messages', headers=self.hr,
                            json={'match_record_id':record,'content':'欢迎咨询'})
        self.assertTrue(reply.json()['success'])
        latest = client.get('/api/jobseeker/conversations', headers=self.seeker).json()['data']
        self.assertEqual(latest['conversations'][0]['last_message'], '欢迎咨询')
