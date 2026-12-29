"""Offline checks for the review queue and quality console."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch, MagicMock

from test_all_api_auth import client, database as db, header
from routers import quality_api as quality
from services import review_service, quality_checker, resume_parser, llm
from services.public_snapshot import PublicSnapshot


class QualityConsole(TestCase):
    auth = header('admin')

    def get(self, suffix):
        return client.get('/api/quality/'+suffix, headers=self.auth)

    def test_uses_no_example_fallback_or_ai_sources(self):
        with db.get_session() as session:
            def job(i, source, url):
                return db.CrawledJob(id=93001+i, title='测试', data_type=1, source=source, skill_tags=['K8s'],
                                     job_description='可比较文字', source_url=url)
            session.add_all([job(0, 'A', 'https://example.test/a'), job(1, 'ai_discovered', 'https://example.test/b'),
                             job(2, 'C', None), job(3, 'unknown', 'https://example.test/d')])
            session.commit()
        with patch.object(quality, '_overview', PublicSnapshot(10)):
            response = self.get('report?summary=true')
            self.assertEqual(response.status_code, 200)
            data = response.json()['data']
            self.assertEqual(data['scope']['data_mode'], 'database')
            self.assertEqual(data['cross_validation']['details']['kubernetes'], ['a'])
            detail = self.get('report').json()['data']['cross_validation']['details']['kubernetes']
            self.assertFalse(detail['verified'])
            self.assertEqual(detail['status'], 'unconfirmed')
        self.assertEqual(quality_checker.detect_plagiarism([{'description':'  '}, {'description':''}]), [])

    def test_alignment_and_unique_matching(self):
        self.assertEqual(quality._hits(['kubernetes', 'k8s'], ['Kubernetes']), 1)
        with TemporaryDirectory() as d, patch.object(quality, 'TEST_DATA_DIR', d):
            samples = [{'id':i,'title':str(i),'description':'掌握 Java'} for i in (1,2)]
            answers = [{'id':i,'title':str(i),'skills':[str(i)]} for i in (2,1)]
            Path(d, 'scraped_jds.json').write_text(json.dumps(samples), encoding='utf8')
            dest = Path(d,'standard_answers.json')
            dest.write_text(json.dumps(answers), encoding='utf8')
            self.assertEqual(quality._samples('jd')[0]['skills'], ['1'])
            for invalid in [answers[:1], [answers[0]]*2, [], answers+[dict(id=3,title='3',skills=['b'])]]:
                dest.write_text(json.dumps(invalid), encoding='utf8')
                self.assertEqual(self.get('accuracy-test').status_code, 409)

    def test_local_only_and_strict_boundary(self):
        with patch.object(quality, '_samples', return_value=[dict(id=1, title='岗位', category='技术', text='掌握 Java', skills=['Java'])]), \
                patch.object(resume_parser, '_jd_llm_extract') as jd, patch.object(resume_parser, 'deepseek_extract') as cv:
            for name in ['accuracy-test', 'resume-test']:
                self.assertTrue(self.get(name).json()['success'])
            jd.assert_not_called()
            cv.assert_not_called()
        with patch.object(quality, '_dataset', return_value=[dict(id='m',jd_title='岗位',resume_skills=['Java'],
                                                                  jd_skills=['Java'],match_score=0.9)]):
            self.assertEqual(self.get('match-test').json()['data']['correct_count'], 0)

    def test_model_batch_explicit_interruptible_and_truthful(self):
        url = '/api/quality/model-test/jd'
        self.assertIn(client.post(url+'?confirmed=true', headers=header('enterprise')).status_code, (401,403))
        self.assertEqual(client.post(url, headers=self.auth).status_code,400)
        with patch.object(llm, 'is_global_enabled', return_value=True), patch.object(llm, 'is_mock_mode', return_value=False), \
                patch.object(quality, '_samples', return_value=[dict(id=i,title='岗位',text='掌握 Java',skills=['Java']) for i in range(4)]), \
                patch.object(llm, 'complete', return_value={'raw':{'skills':[]}}) as model:
            def stream():
                return [json.loads(line) for line in client.post(url+'?confirmed=true',headers=self.auth).text.splitlines()]
            self.assertIn('error',stream()[-1])
            self.assertEqual(model.call_count,3)
            model.return_value={'raw':{'skills':[{'skill':'Java','evidence':'掌握 Java'}]}}
            complete=stream()
            self.assertEqual(complete[-1]['data']['methods'],{'llm+rule':4})
            self.assertEqual([e['done'] for e in complete[:-1]],list(range(5)))

    def test_tempfile_removed_on_error(self):
        seen=[]
        def fail(path,**_):
            seen.append(Path(path))
            raise ValueError
        with patch.object(resume_parser,'parse_resume',side_effect=fail), self.assertRaises(ValueError):
            quality._measure('resume',dict(text='sample'),False)
        self.assertFalse(seen[0].exists())


class ReviewQueue(TestCase):
    auth = header('admin')
    root = '/api/admin/review/tasks/'

    def test_target_and_snapshot_must_match(self):
        tid = review_service.submit_for_review('new_job','Job','91001',{'title':'Alpha','city':'郑州'})
        url = self.root+str(tid)
        driver = MagicMock()
        tx = driver.session.return_value.__enter__.return_value.begin_transaction.return_value.__enter__.return_value
        with patch.object(review_service,'get_neo4j_driver',return_value=driver):
            for rows in [[],[dict(ref='1',props={'title':'Beta'})],[{},{}]]:
                tx.run.return_value.data.return_value=rows
                self.assertEqual(client.post(url+'/approve',json={},headers=self.auth).status_code,409)
                self.assertEqual(review_service.get_task(tid)['status'],'pending')
                tx.commit.assert_not_called()
            self.assertIn(91001,tx.run.call_args.args[1]['ids'])
            tx.run.return_value.data.return_value=[dict(ref='1',props={'title':'Alpha','city':'郑州'})]
            tx.run.return_value.single.return_value={'ok':True}
            r=client.put(url+'/modify',json={'modified_content':{'title':'Beta'}},headers=self.auth)
            self.assertEqual(r.status_code,200)
            self.assertEqual(r.json()['data']['modified_content'],{'title':'Beta','city':'郑州'})
            self.assertEqual(tx.run.call_args.kwargs['edits'],{'title':'Beta','title_normalized':'beta','is_approved':True})
            self.assertEqual(client.post(url+'/reject',json={'comment':'重复审核'},headers=self.auth).status_code,409)
            tx.commit.assert_called_once()
        self.assertEqual(client.get(self.root+'99999999',headers=self.auth).status_code,404)

    def test_failures_do_not_change_status_or_return_database_details(self):
        tid=review_service.submit_for_review('new_job','Job','A',{'title':'A','salary_min':100,'salary_max':200})
        url=self.root+str(tid)
        with patch.object(review_service,'get_neo4j_driver',side_effect=RuntimeError('not-for-users')) as driver:
            for invalid in ({'title':' '},{'salary_min':True},{'salary_min':201},{'source_url':'updated'}):
                self.assertEqual(client.put(url+'/modify',json={'modified_content':invalid},headers=self.auth).status_code,400)
            driver.assert_not_called()
            r=client.post(url+'/approve',json={},headers=self.auth)
            self.assertEqual(r.status_code,503)
            self.assertNotIn('not-for-users',r.text)
            self.assertEqual(review_service.get_task(tid)['status'],'pending')
            self.assertEqual(client.post(url+'/reject',json={'comment':'不符合'},headers=self.auth).status_code,200)
        tid=review_service.submit_for_review('skill_change','ChangeEvent','change',{'type':'added'})
        self.assertEqual(client.put(self.root+str(tid)+'/modify',json={'modified_content':{'before':'edited'}},headers=self.auth).status_code,400)
