"""Local-only regressions for matching, workload amplification and cache scope."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update(DATABASE_URL='sqlite:///:memory:', JWT_SECRET=uuid4().hex * 2,
                  PYTHON_DOTENV_DISABLED='1', DEEPSEEK_API_KEY='')

from services import job_market, public_snapshot
from services.match_cache import MatchCache
from services.match_analyzer import compute_match_score
from services.skill_synonyms import get_skill_popularity


class SkillMarketTests(unittest.TestCase):
    def test_learning_marks_never_promote_nearby_search_terms(self):
        from services.skill_synonyms import learning_name
        self.assertEqual(learning_name(' k8s '), learning_name('Kubernetes'))
        self.assertEqual(learning_name('cpp'), 'C++')
        for a, b in [('C', 'C++'), ('Sass', 'CSS'), ('React', 'Angular'),
                     ('Java', 'JavaScript'), ('GPT-4', 'GPT-5'), ('K8s', '容器编排')]:
            self.assertNotEqual(learning_name(a), learning_name(b))

    def test_synonyms_are_candidates_and_counts_are_per_posting(self):
        rows = [(11, ['K8s', 'Kubernetes']), (21, ['JS']), (23, ['Java']), (31, []),
                (41, ['React.js', 'Python3.11']), (50, ['Docker'])]
        m = job_market.build_market(rows)
        self.assertEqual((m.total, m.tagged), (6, 5))
        self.assertEqual(m.candidates(['Kubernetes']), [11])
        self.assertEqual(m.candidates(['JavaScript']), [21])
        self.assertEqual(m.candidates(['Python', 'React', 'JS']), [41, 21])
        self.assertEqual(m.candidates(['Java']), [23])
        self.assertEqual(m.candidates(['UI']), [])
        jobs = [{'skills': t} for _, t in rows]
        for name in ['kubernetes', 'javascript', 'python', 'react', 'java']:
            self.assertEqual(m.popularity[name], get_skill_popularity(name, jobs))

    def test_learning_keeps_language_names_and_encodes_fallback_links(self):
        from services import learning_path
        from urllib.parse import parse_qs, urlsplit
        with patch.object(learning_path, '_fetch_all_resources', return_value={}):
            links = learning_path.get_resources(['C++', 'C#', 'C++', 'Spring Boot'])
        self.assertEqual([parse_qs(urlsplit(r['url']).query)['s'][0] for r in links], ['C++', 'C#', 'Spring Boot'])

    def test_no_extra_votes_for_aliases(self):
        data = job_market.build_market([(2, ['Kubernetes']), (1, ['Python', 'Docker'])])
        self.assertEqual(data.candidates(['Kubernetes', 'K8s', 'Python', 'Docker']), [1, 2])
        self.assertEqual(data.candidates(['Kubernetes', 'K8s', 'Python']), [1, 2])

    def test_shortlist_scores_conditions_before_applying_the_limit(self):
        from services.job_market import JobConditions, build_market
        # More hits alone would fill all 50 places with unrelated requirements.
        rows = [(i, ['SQL', 'Python', 'Go', 'Redis', 'Vue']) for i in range(50)]
        rows += [(50, ['SQL', 'Python']), (51, ['Python3.11']), (52, ['SQL', 'Python'])]
        fields = {i: JobConditions('8年', '硕士', '18-22K', '上海', True, 20) for i, _ in rows}
        fields[50] = JobConditions('应届', '本科', '8-12K', '杭州', True, 10)
        fields[51] = fields[50]
        index = build_market(rows, fields)
        profile = dict(skills=['Python', 'SQL'], target_city='杭州', education='本科',
                       experience_years=0, salary_min=8, salary_max=12)
        self.assertNotIn(50, index.candidates(profile['skills']))
        result = index.shortlist(profile)
        self.assertEqual((result[0], len(set(result))), (50, 50))
        self.assertNotIn(51, result)
        self.assertEqual(index.shortlist(dict(profile, skills=['Rust'])), [])
        self.assertEqual(index.shortlist(profile, 1), [50])
        self.assertEqual(index.shortlist(dict(profile, skills=['Python3.11']), 1), [51])
        self.assertEqual(index.shortlist(dict(profile, target_city='上海', education='硕士',
                                              experience_years=8, salary_min=18, salary_max=22), 1), [52])

    def test_shortlist_keeps_multi_skill_options_across_ties_and_filters(self):
        from services.job_market import JobConditions, build_market
        # Single-tag jobs have full skill coverage. More complete alternatives
        # must survive the limit, with source, day and then id breaking ties.
        rows = [(i, ['SQL']) for i in reversed(range(100))]
        rows += [(i, ['SQL', 'Python', 'Java']) for i in reversed(range(100, 200))]
        fields = {i: JobConditions('', '', '', '', i != 0, 50 if i in (7, 5, 178) else 1) for i, _ in rows}
        market = build_market(rows, fields)
        profile = {'skills': ['SQL', 'Python']}
        self.assertEqual(market.shortlist(profile, 4), [5, 7, 178, 100])
        self.assertEqual(market.shortlist(profile, 5), [5, 7, 1, 178, 100])
        self.assertEqual(market.shortlist(profile, 0), [])
        self.assertEqual(market.shortlist(profile, 3, allowed={0, 1, 2, 3, 105, 107}), [1, 2, 105])
        self.assertEqual(market.shortlist(profile, 4, allowed=set(range(100, 200))), [178, 100, 101, 102])

    def test_market_reads_every_batch_and_omits_inferred_roles(self):
        from sqlalchemy import create_engine, MetaData, Integer, Text
        from sqlalchemy.orm import sessionmaker
        from sqlalchemy.dialects.mysql import TINYINT, LONGTEXT
        from database import CrawledJob
        from datetime import datetime
        engine = create_engine('sqlite://')
        self.addCleanup(engine.dispose)
        jobs = CrawledJob.__table__.to_metadata(MetaData())
        for column in jobs.columns:
            if isinstance(column.type, TINYINT):
                column.type = Integer()
            elif isinstance(column.type, LONGTEXT):
                column.type = Text()
        jobs.create(engine)
        sessions = sessionmaker(bind=engine)
        with sessions.begin() as session:
            session.execute(CrawledJob.__table__.insert(), [
                dict(id=i, title=f'岗位{i}', city='重庆', area='渝北区', salary_min=8000,
                     salary_max=13000, crawl_time=datetime(2026, 12, 28), skill_tags=['K8s'])
                for i in range(1, 4101)])
            session.add(CrawledJob(id=4101, title='推演', skill_tags=['K8s'], source='ai_discovered'))
        with patch('database.get_session', sessions):
            market = job_market._scan()
        self.assertEqual((market.total, market.tagged), (4100, 4100))
        self.assertEqual(set(market.postings['kubernetes']), set(range(1, 4101)))
        self.assertEqual(market.conditions[4100], job_market.JobConditions(
            '', '', '8K-13K', '重庆渝北区', False, datetime(2026, 12, 28).toordinal(), '岗位4100'))

    def test_recommendation_preserves_leader_and_limits_substitution(self):
        from routers.match_api import _recommendations
        def row(i, score, matched=1, name=None, link=True, date=''):
            return dict(job_id=i, title=name or str(i), overall=score, matched_count=matched,
                        job=dict(has_source_link=link, collected_at=date))
        def pick(rows, n):
            return [r['job_id'] for r in _recommendations(rows, n)]
        rows = [row(1, 99), row(2, 93), row(3, 92), row(4, 92), row(5, 84, 2), row(6, 81, 3)]
        self.assertEqual(pick(rows, 4), [1, 2, 3, 5])
        self.assertEqual(pick(rows, 1), [1])
        # Four different Java positions must not share an arbitrary prefix cap.
        names = ('Java开发', 'JavaScript', 'Java架构', 'Java测试', 'Python')
        self.assertEqual(pick([row(i, 90-i, 2, name) for i, name in enumerate(names)], 4), [0, 1, 2, 3])
        repeated = [row(i, 97-i, 2, '开发（杭州）') for i in range(5)]
        self.assertEqual(pick(repeated + [row(5, 92), row(6, 80)], 4), [0, 1, 2, 5])
        self.assertEqual(pick([row(1, 90, link=False), row(2, 90, date='2026-01-01'),
                               row(3, 90, date='2026-02-01'), row(4, 90, 2)], 4), [4, 3, 2, 1])

    def test_cached_shortlist_rechecks_openings_and_expires_with_public_snapshot(self):
        from routers import match_api
        from types import SimpleNamespace
        person = SimpleNamespace(id=1, education='本科', experience='2年')
        first = job_market.build_market([(1, ['SQL'])])
        second = job_market.build_market([(2, ['SQL'])])
        job = dict(id=1, title='数据分析', company='甲', skills=['SQL'])
        def recommend():
            return match_api.api_match_recommend(match_api.RecommendReq(skills=['SQL']), n=1, token='t')
        with patch('database.verify_token', return_value={'user_id': 1}), \
                patch.object(match_api, 'get_session') as session, \
                patch.object(match_api, 'current_market', return_value=first) as scan, \
                patch.object(match_api, 'load_jobs_by_ids', return_value=[job]) as fetch, \
                patch.object(match_api, '_results', MatchCache()):
            session.return_value.query.return_value.filter.return_value.first.return_value = person
            self.assertEqual(recommend()['data'][0]['job_id'], 1)
            with patch.object(job_market.SkillMarket, 'shortlist', side_effect=AssertionError('rescan')):
                self.assertTrue(recommend()['cache_hit'])
                fetch.return_value = [dict(job, salary='10-15K')]
                self.assertEqual(recommend()['data'][0]['salary'], '10-15K')
                fetch.return_value = [dict(job, skills=['Rust'])]
                self.assertEqual(recommend()['data'], [])
                fetch.return_value = []
                self.assertEqual(recommend()['data'], [])
            scan.return_value = second
            fetch.return_value = [dict(job, id=2)]
            self.assertEqual(recommend()['data'][0]['job_id'], 2)
            fetch.assert_called_with([2], include_description=False)

    def test_salary_units_and_explanation(self):
        from services.dimension_scores import calc_salary_score, build_salary_comparison
        from services.posting_evidence import pay_label, source_link
        self.assertEqual(pay_label(12500, 17600), '12.5K-17.6K')
        self.assertNotIn('K', pay_label(150, 200))
        self.assertNotIn('K', pay_label(40000, 20000))
        self.assertEqual(calc_salary_score(12.5, 17.6, '12500-17600元/月'), 100)
        self.assertEqual(build_salary_comparison(12.5, 17.6, '1.25万-1.76万')['overlap'], 1)
        self.assertIsNone(build_salary_comparison(10, 20, '150-200元/天'))
        self.assertEqual(calc_salary_score(10, 20, '150-200元/天'), calc_salary_score(10, 20, '面议'))
        self.assertEqual(source_link('data:,not_a_job'), '')
        self.assertEqual(source_link('https://jobs.example/54'), 'https://jobs.example/54')

    def test_invalid_tags_do_not_award_credit_or_break_the_scan(self):
        m = job_market.build_market([(1, None), (2, 'Python'), (3, ['   ', None, 'Go', 1]), (4, {})])
        self.assertEqual((m.total, m.tagged), (4, 1))
        self.assertEqual(m.candidates(['go']), [3])
        self.assertEqual(m.candidates(['python']), [])
        self.assertEqual(job_market.build_market([]).popularity, {})

    def test_work_is_bounded_per_request_not_per_missing_skill(self):
        job = {'title': '开发', 'skills': ['Python', 'SQL', 'Docker', 'Redis']}
        with patch('routers.jobs.load_all_jobs', side_effect=AssertionError('full job scan')), \
                patch('services.job_market.learning_frequencies', return_value={'redis': .2}) as load:
            output = compute_match_score({'skills': ['Git']}, job, frequency_loader=load)
            load.assert_called_once_with()
            self.assertEqual(len(output['skills']['miss']), 4)
            self.assertEqual(output['overall'], compute_match_score({'skills': ['Git']}, job)['overall'])
            compute_match_score(job, job, frequency_loader=load)
            self.assertEqual(load.call_count, 1)

    def test_refresh_after_error_and_posting_change(self):
        a = job_market.build_market([(5, ['Git'])])
        b = job_market.build_market([(5, ['SQL']), (8, ['Python'])])
        with patch.object(job_market, '_index', public_snapshot.PublicSnapshot(30)), \
                patch.object(public_snapshot, 'monotonic', return_value=100) as clock, \
                patch.object(job_market, '_scan', side_effect=[RuntimeError('offline'), a, b, a]) as scan:
            with self.assertRaises(RuntimeError):
                job_market.current_market()
            self.assertEqual(job_market.current_market().candidates(['Git']), [5])
            self.assertEqual(job_market.learning_frequencies()['git'], 1)
            self.assertEqual(scan.call_count, 2)
            clock.return_value += 31
            self.assertEqual(job_market.current_market().candidates(['Python']), [8])
            self.assertEqual(job_market.learning_frequencies()['sql'], .5)
            clock.return_value += 61
            self.assertEqual(job_market.learning_frequencies()['git'], 1)
            self.assertEqual(scan.call_count, 4)

    def test_concurrent_reads_join_without_delaying_later_updates(self):
        waiting = threading.Event()
        def scan():
            self.assertTrue(waiting.wait(3))
            return job_market.build_market([(1, ['Python'])])
        def join(self, *args):
            waiting.set()
            return original(self, *args)
        original = public_snapshot.Future.result
        with patch.object(job_market, '_index', public_snapshot.PublicSnapshot(30)), \
                patch.object(job_market, '_scan', side_effect=scan) as loader, ThreadPoolExecutor(2) as pool:
            class ObservedFuture(public_snapshot.Future):
                result = join
            with patch.object(public_snapshot, 'Future', ObservedFuture), \
                    patch.object(public_snapshot, 'monotonic', return_value=100) as clock:
                a, b = [pool.submit(job_market.current_market) for _ in range(2)]
                self.assertIs(a.result(5), b.result(5))
                self.assertEqual(loader.call_count, 1)
                self.assertIs(job_market.current_market(), a.result())
                clock.return_value += 31
                job_market.current_market()
                self.assertEqual(loader.call_count, 2)

    def test_result_isolation_capacity_and_expiry(self):
        cache = MatchCache(capacity=2, ttl=2)
        with patch('services.match_cache.monotonic', return_value=1) as clock:
            cache.put(1, 'key', {'skills': ['SQL']})
            self.assertIsNone(cache.get(2, 'key'))
            cache.get(1, 'key')['skills'].clear()
            self.assertEqual(cache.get(1, 'key')['skills'], ['SQL'])
            cache.put(2, 'key', {'n': 2})
            cache.put(1, 'other', {'n': 3})
            self.assertIsNone(cache.get(1, 'key'))
            self.assertEqual(cache.clear_user(1), 1)
            self.assertIsNone(cache.get(1, 'other'))
            self.assertEqual(cache.get(2, 'key'), {'n': 2})
            clock.return_value = 3
            self.assertIsNone(cache.get(2, 'key'))
            cache.put(2, 'oversize', 'a' * 65537)
            self.assertIsNone(cache.get(2, 'oversize'))

    def test_clear_preserves_originals_and_profile(self):
        from routers import match_api
        with tempfile.TemporaryDirectory() as tmp, patch.object(match_api, 'MATCH_CACHE_DIR', tmp), \
                patch.object(match_api, 'UPLOAD_DIR', tmp), patch.object(match_api, '_results', MatchCache()), \
                patch('database.verify_token', return_value={'user_id': 1, 'role': 'jobseeker'}), \
                patch.object(match_api, 'get_session', side_effect=AssertionError('profile write')):
            raw = Path(tmp) / 'resumes' / '1_fixture.pdf'
            raw.parent.mkdir()
            raw.write_bytes(b'original')
            other = Path(tmp) / '2_fixture.json'
            other.write_bytes(b'{}')
            match_api._results.put(1, 'a', [1])
            self.assertEqual(match_api.api_clear_cache(token='test')['data']['deleted_count'], 1)
            self.assertEqual(raw.read_bytes(), b'original')
            self.assertTrue(other.exists())


if __name__ == '__main__':
    unittest.main()
