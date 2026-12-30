"""Denominators, privacy and activity boundaries at the normal authenticated API."""
from datetime import timedelta
from unittest import TestCase
from sqlalchemy import text
from test_all_api_auth import client, database as db, header
from routers.admin_analytics import _cst_today_start_utc
from services.resume_profile import ORIGIN_KEY


class OperationsAnalytics(TestCase):
    @classmethod
    def setUpClass(cls):
        assert db.engine.dialect.name == 'sqlite'
        day = _cst_today_start_utc()
        with db.get_session() as s:
            s.execute(text('CREATE TABLE IF NOT EXISTS diagnosis_history (user_id INTEGER, created_at DATETIME)'))
            s.execute(text('INSERT INTO diagnosis_history VALUES (:user,:now),(:user,:now),(:user,:now)'),
                      {'user':95301, 'now':day})
            s.add_all([db.Jobseeker(id=95301,created_at=day,real_name='private-example',password='no',email='private@example.org'),
                       db.Jobseeker(id=95302,created_at=day-timedelta(minutes=1),password='no'),
                       db.Enterprise(id=95301,company_name='Acme',password='no'),
                       db.EnterpriseVerification(enterprise_id=95301,status='approved',company_name='ACME',credit_code='x'*18,submission_id='abc'),
                       db.Job(id=95301,title='公开岗',status='active',enterprise_id=95301),
                       db.Job(id=95302,title='联络专用',status='inquiry',enterprise_id=95301),
                       db.Resume(id=95301,user_id=95301,title='AI生成私人标题'),
                       db.Resume(id=95302,user_id=95302,title='已改标题'),
                       db.ResumeSection(resume_id=95301,title='未填',section_type='skills',content={'items':[{'id':'x','text':' '}]}),
                       db.ResumeSection(resume_id=95301,title='隐藏',section_type='skills',visible=0,content={'text':'JS'}),
                       db.ResumeSection(resume_id=95302,title='内容',section_type='summary',content={ORIGIN_KEY:True,'text':'内容'}),
                       db.ResumeShare(resume_id=95301,token='private-example',visit_count=4),
                       db.MatchRecord(id=95301,job_id=95301,jobseeker_id=95301,status='accepted',match_score=81),
                       db.MatchRecord(id=95302,job_id=95302,jobseeker_id=95302,status='communicating',match_score=None),
                       db.Message(match_record_id=95302,sender_type='enterprise',sender_id=95301,content='private-example'),
                       db.Message(match_record_id=95302,sender_type='enterprise',sender_id=95301,content='private-example')])
            s.commit()

    def read(self, route):
        response=client.get('/api/admin/'+route,headers=header('admin'))
        self.assertEqual(response.status_code,200)
        self.assertNotIn('private-example',response.text)
        return response.json()['data']

    def test_aggregate_does_not_leak_private_fields(self):
        home=self.read('stats?home=true')
        self.assertNotIn('private@example.org',str(home))
        self.assertNotIn('api_key',str(home))
        self.assertNotIn('联络专用',str(home))
        self.assertNotIn('recent',self.read('stats'))
        self.assertEqual(self.read('analytics/overview')['enterprises']['verified'],0)
        self.assertEqual(self.read('analytics/overview')['diagnosis']['week'],3)
        detail=self.read('analytics/resumes')
        self.assertEqual(detail['ai_generated'],1)
        self.assertEqual(detail['shares']['visits'],4)
        self.assertNotIn('AI生成私人标题',str(detail))
        self.assertEqual(next(a['value'] for a in detail['sections'] if a['key']=='skills'),0)

    def test_public_records_have_one_vote_per_skill_and_pay_requires_bounds(self):
        with db.get_session() as session:
            for i in range(11):
                session.add(db.CrawledJob(
                    id=95310+i, title='开发', source=f'站点{i}', data_type=1,
                    skill_tags=(['JS', ' javascript ', 'PYTHON', 'python'] if i < 2 else ['JavaScript']),
                    salary_min=8000 if i < 2 else 200, salary_max=8000 if i == 0 else None,
                    education='  本科 ' if i == 0 else '本科' if i == 1 else '  ',
                ))
            session.add_all([
                db.CrawledJob(id=95325, title='资讯', data_type=2, skill_tags=['JavaScript']),
                db.CrawledJob(id=95326, title='推测', source='ai_discovered', skill_tags=['JavaScript']),
            ])
            session.commit()
        jobs = self.read('analytics/jobs?top=10')
        self.assertEqual(jobs['total'], 11)
        self.assertEqual(jobs['skills'], [{'name':'JavaScript', 'value':11}, {'name':'Python', 'value':2}])
        self.assertEqual(jobs['education'], [{'name':'本科', 'value':2}])
        self.assertEqual(sum(item['value'] for item in jobs['source']), 8)
        self.assertEqual(jobs['salary_sample'], 1)
        self.assertEqual(jobs['salary'][1]['value'], 1)

    def test_time_buckets_and_repeated_activity(self):
        data=self.read('analytics/funnel')
        self.assertEqual(data['unit'],'distinct_jobseekers')
        self.assertEqual(data['base'],2)
        self.assertEqual([s['value'] for s in data['steps']],[2,1,1,1,1])
        self.assertEqual(data['steps'][1]['ratio'],50)
        self.assertEqual(data['status'],[dict(name='accepted',value=1)])
        trend=self.read('analytics/trend?days=30')
        self.assertEqual([i['jobseeker'] for i in trend['items'][-2:]],[1,1])
        self.assertEqual(trend['totals']['job'],1)
