"""Offline regressions for the enterprise board and its drill-down."""
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ['DATABASE_URL'] = 'sqlite://'
os.environ['XINGTU_SKIP_DB_INIT'] = '1'
os.environ.setdefault('JWT_SECRET', 'offline-market-test-key-never-deploy-this-test-key')

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Enterprise, Job, create_token
from routers import data_board as api
from services import market_board as board


def public(i, skills=('Python', 'SQL'), *, city='北京', salary=10000, title='后端开发'):
    return dict(id=i, skill_tags=skills, city=city, salary_min=salary, salary_max=salary,
                company_name=f'样本{i}', experience='1-3年', education='本科', title=title)


def snapshot(raw):
    rows = board.clean_jobs(raw)
    return dict(rows=rows, changes=[], clusters=[], raw_count=len(raw), loaded_at='local',
                benchmark_index=board._BenchmarkIndex(rows))


def private(i, skills='Python,SQL', **fields):
    return Job(id=i, title='后端开发', skills_required=skills, salary_min=8, salary_max=12,
               experience='不限', **fields)


class MarketBoardTest(unittest.TestCase):
    def test_snapshot_tag_normalization_is_local_bounded_and_equivalent(self):
        memo = {}
        values = [
            ['JS', 'javascript', None, 'k8S', 'Kubernetes', 23, '  '],
            '["js", "C++", "  Python ", "cpp"]', 'Node.js， node  , 12.3',
            ['长' * 800, {}, ['x'], 'Go', 'golang'], ['标签' + str(i) for i in range(3000)],
        ]
        for raw in values + values:
            self.assertEqual(board.parse_skills(raw, memo=memo), board.parse_skills(raw))
        self.assertEqual(len(memo), 2048)
        self.assertTrue(all(len(key) <= 80 for key in memo))
        self.assertEqual(board.parse_skills(['private-skill']), ['private-skill'])
        self.assertNotIn('private-skill', memo)

    def test_scope_covers_monitor_cluster_and_pay_confidence(self):
        data = snapshot([public(1, ('C++','custom-db')), public(2, ('CUSTOM-DB', 'custom-db')),
                         public(3, ('Python',), city='上海')])
        data['changes'] = [
            dict(job_id=1, added=['C++'], removed=[], at='2026-01-01'),
            dict(job_id=3, added=['Python'], removed=['Redis'], at='2026-03-01'),
        ]
        data['clusters'] = [dict(id=3, name='研发', tech_stack='开发', member_count=2, job_ids=[1, 1, 3])]
        scoped = board.filter_rows(data['rows'], city='北京')
        result = board.build_skills(data, scoped)
        top = result['top_skills'][0]
        self.assertEqual((top['demand'], top['salary_sample'], top['premium_pct']), (2, 2, None))
        self.assertEqual(result['clusters'][0]['member_count'], 1)
        monitor = result['change_monitor']
        self.assertEqual((monitor['records'], monitor['window']['end']), (1, '2026-01-01'))
        self.assertEqual(monitor['added'], [{'name':'C++','count':1}])
        self.assertFalse(monitor['removed'])
        self.assertEqual(board.build_skills(data, [])['change_monitor']['records'], 0)
        self.assertFalse(board.build_overview(data, [])['insights'])

    def test_no_market_is_not_zero_competitiveness(self):
        result = board.build_benchmark(snapshot([]), [private(9)])
        job = result['jobs'][0]
        self.assertIsNone(result['summary']['avg_competitiveness'])
        self.assertEqual(job['peer_count'], 0)
        self.assertTrue(all(axis['value'] is None for axis in job['radar']))
        self.assertFalse(job['missing_skills'])

    def test_selection_exact_thresholds_and_percentile_ties(self):
        data = snapshot([public(i) for i in range(8)] + [
            public(10, ('Java',), salary=13000), public(11, ('Java',), salary=14000),
            public(12, ('Redis',), salary=15000, title='测试工程师')])
        result = board.build_benchmark(data, [private(1), private(2,'Python,python'), private(3,'SQL,Python')])
        by_id = {job['id']:job for job in result['jobs']}
        for i in (1,3):
            job = by_id[i]
            self.assertEqual((job['peer_basis'], job['peer_count']), ('same_skill', 8))
            self.assertEqual((job['salary_basis'], job['salary_sample']), ('same_field', 10))
            self.assertEqual(job['salary_percentile'], 80)
            self.assertEqual(job['market_salary']['p50'], 10)
        self.assertEqual(by_id[2]['peer_basis'], 'same_field')
        self.assertEqual(by_id[2]['peer_count'], 10)
        self.assertEqual(by_id[2]['missing_skills'][0]['name'], 'SQL')
        self.assertEqual(by_id[2]['missing_skills'][0]['median_salary_k'], 10)
        data = snapshot([public(1), public(2, ('Java',), salary=None)])
        jobs = board.build_benchmark(data, [private(3,'SQL'), private(4,'')])['jobs']
        self.assertEqual({j['id']:(j['peer_basis'],j['peer_count']) for j in jobs},
                         {3:('same_skill',1),4:('market',2)})
        self.assertTrue(all(j['salary_basis']=='market' and j['salary_sample']==1 for j in jobs))

    def test_no_public_data_and_no_shared_private_results(self):
        empty = board.build_benchmark(snapshot([]), [private(1)])
        self.assertIsNone(empty['jobs'][0]['salary_percentile'])
        data = snapshot([public(1)])
        a = board.build_benchmark(data, [private(1,'')], 'A')
        a['jobs'][0]['market_salary'].clear()
        a['market']['top_skills'][0].clear()
        a['jobs'][0]['missing_skills'][0].clear()
        b = board.build_benchmark(data, [private(7,'')], 'B')
        self.assertEqual([j['id'] for j in b['jobs']], [7])
        self.assertEqual(b['jobs'][0]['market_salary']['sample'], 1)
        self.assertTrue(b['market']['top_skills'][0])
        self.assertTrue(b['jobs'][0]['missing_skills'][0])

    def test_routes_scope_and_release_connection_before_comparison(self):
        app = FastAPI()
        app.include_router(api.router)
        db = create_engine('sqlite://', connect_args={'check_same_thread':False}, poolclass=StaticPool)
        self.addCleanup(db.dispose)
        Enterprise.__table__.create(db)
        Job.__table__.create(db)
        session = sessionmaker(db)
        with session.begin() as s:
            s.add_all([Enterprise(id=i, company_name=f'企业{i}', password='x') for i in (1,2)])
            s.add_all([private(1, enterprise_id=1), private(2, enterprise_id=2),
                       private(3, enterprise_id=1, status='closed'), private(4,enterprise_id=2,status='inquiry')])
        busy = set()
        event.listen(db, 'checkout', lambda _c, record, _p: busy.add(record))
        event.listen(db, 'checkin', lambda _c, record: busy.discard(record))
        tags = [f'工具{i}' for i in range(8)] + ['C++']
        data = snapshot([public(1, tags), public(2, tags, city='上海'), public(3, tags, salary=23000)])

        def dataset():
            self.assertFalse(busy)
            return data

        root = '/api/enterprise/data-board/'
        with TestClient(app) as client, patch.object(api, 'get_dataset', dataset), patch.object(api,'get_session',session):
            self.assertEqual(client.get(root+'benchmark').status_code,401)
            self.assertEqual(client.get(root+'jobs',params={'token':create_token(1,'jobseeker')}).status_code,403)
            for i in (1,2):
                resp = client.get(root+'benchmark',headers={'Authorization':'Bearer '+create_token(i,'enterprise')})
                result = resp.json()['data']
                self.assertEqual([j['id'] for j in result['jobs']], [i])
                self.assertEqual(result['summary']['company_name'], f'企业{i}')
            params = dict(city='北京',salary='10_20',skill='c++',token=create_token(1,'enterprise'))
            result = client.get(root+'jobs', params=params).json()['data']
            self.assertEqual(result['total'], 1)
            self.assertIn('C++', result['items'][0]['skills'])
            self.assertEqual(result['items'][0]['id'], 1)
            self.assertEqual(data['rows'][-1]['skills'], tags)

            data.update(snapshot([public(i, ('Python','SQL','Redis')) for i in range(8)] +
                                 [public(8, ('Python','Redis')), public(9, ('Java',))]))
            auth = {'Authorization':'Bearer '+create_token(1,'enterprise')}
            expected = client.get(root+'benchmark',headers=auth).json()['data']['jobs'][0]
            for skill in ('', 'Redis', 'Java'):
                count = client.get(root+'jobs', params=dict(reference_job=1,skill=skill),
                                   headers=auth).json()['data']['total']
                self.assertEqual(count, 0 if skill=='Java' else expected['peer_count'])
            self.assertEqual(expected['missing_skills'][0]['demand'], 8)
            for other, expected_count in [('sql',8), ('Python',9), ('Java',0)]:
                pair = client.get(root+'jobs', params=dict(skill='Redis', also_skill=other),
                                  headers=auth).json()['data']
                self.assertEqual(pair['total'], expected_count)
            self.assertEqual(client.get(root+'skills', headers=auth).json()['data']['filters'],
                             client.get(root+'overview', headers=auth).json()['data']['filters'])
            for job in (2, 3, 4, 123):
                result = client.get(root+'jobs', params={'reference_job':job}, headers=auth)
                self.assertEqual(result.status_code, 404)


if __name__ == '__main__':
    unittest.main()
