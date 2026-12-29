"""Offline evidence/aggregation regression, no cloud writes or model calls."""
from datetime import datetime
from unittest.mock import patch
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services import jobseeker_visuals as source
from services.jobseeker_visuals import prepare, aggregate, percentile, weekly_counts
from services.public_snapshot import PublicSnapshot
from services.china_regions import province_for_city


def row(**kwargs):
    return {'id': 1, 'title': 'Python开发工程师', 'source': '智联招聘', 'source_url': 'https://jobs.example/1',
            'skill_tags': ['Python', 'python', 'SQL'], 'city': '北京', 'company_name': '公司甲',
            'salary_min': 10000, 'salary_max': 20000, 'experience': '1-3年', 'crawl_time': None, **kwargs}


class VisualTests(unittest.TestCase):
    def test_only_sourced_technical_non_ai_postings_and_dedup(self):
        data = [row(), row(id=2), row(source_url=''), row(title='货运司机', source_url='https://jobs.example/3'),
                row(source='ai_discovered', source_url='https://jobs.example/4')]
        clean = prepare(data)
        self.assertEqual(len(clean), 1)
        self.assertEqual(clean[0]['skills'], ['Python', 'SQL'])

    def test_unknown_salary_is_not_zero_and_invalid_ranges_excluded(self):
        data = prepare([row(), row(id=2, source_url='https://jobs.example/2', salary_min=None),
                        row(id=3, source_url='https://jobs.example/3', salary_min=50000, salary_max=20000)])
        summary = aggregate(data)
        self.assertEqual(summary['total_jobs'], 3)
        self.assertEqual(summary['salary_samples'], 1)
        self.assertEqual(summary['cities'][0]['median_salary_k'], 15)

    def test_company_count_and_skill_rate_are_deduplicated(self):
        summary = aggregate(prepare([row(), row(id=2, source_url='https://jobs.example/2')]))
        self.assertEqual(summary['companies'], 1)
        self.assertEqual(summary['skills'][0]['count'], 2)
        self.assertEqual(summary['skills'][0]['rate'], 100)

    def test_direction_and_experience_filters(self):
        self.assertEqual(len(prepare([row()], '软件研发', '1-3')), 1)
        self.assertEqual(prepare([row()], '人工智能与大模型'), [])
        self.assertEqual(prepare([row()], experience='5-10'), [])

    def test_latest_per_week_even_if_the_family_changes(self):
        def entry(day, title, skills, url='https://jobs.example/1', channel='jobs'):
            return channel, url, title, datetime(2026, 12, day), skills
        history = weekly_counts([
            entry(7, 'Python开发工程师', ['Python']),
            entry(8, '大模型算法', ['SQL', 'sql'], 'https://jobs.example/1/'),
            entry(9, 'Python开发工程师', ['Python'], channel='ai_discovered'),
            entry(10, 'Python开发工程师', ['Python'], 'not-a-url'),
            entry(14, 'Python开发工程师', ['Python']),
        ])
        self.assertEqual([r['counts'] for r in history['']], [{'SQL': 1}, {'Python': 1}])
        self.assertEqual([r['observed_days'] for r in history['']], [2, 1])
        self.assertEqual(history['软件研发'], history[''][1:])
        self.assertEqual(history['人工智能与大模型'], [{**history[''][0], 'observed_days': 1}])

    def test_week_boundary_in_local_time(self):
        data = weekly_counts([('jobs', 'https://jobs.example/1', 'Python开发工程师',
                               datetime(2026, 12, 6, 16), ['Python'])])
        self.assertEqual(data[''][0]['date'], '2026-12-07')

    def test_reclassified_nontech_posting_does_not_resurface(self):
        self.assertEqual(prepare([row(title='货运司机'), row(id=2)]), [])

    def test_independent_sources_and_pay(self):
        items = prepare([row(), row(id=2), row(id=3, source_url='https://jobs.example/3', salary_min=20000),
                         row(id=4, source_url='https://jobs.example/4', salary_min=150, salary_max=250)])
        with patch.object(source._postings, 'get', return_value=items), \
                patch.object(source, 'open_source_data', side_effect=AssertionError), \
                patch.object(source, 'weekly_history', side_effect=AssertionError):
            result = source.load_visuals(market_only=True)
            self.assertEqual(result['total_jobs'], 3)
            self.assertNotIn('github', result)
            self.assertNotIn('history', result)
            self.assertEqual(source.title_pay(), [('Python开发工程师', 17.5, 2)])
            records = source.load_visuals(skill='Python', evidence_only=True)
            self.assertEqual(set(records), {'evidence', 'evidence_total'})
            self.assertEqual(records['evidence_total'], 3)

    def test_open_source_retries_after_failure_and_expires(self):
        with patch.object(source, '_open_source', PublicSnapshot(30)), \
                patch('services.public_snapshot.monotonic') as now, \
                patch.object(source, 'github_data', side_effect=[TimeoutError(), {'repo_count': 1}, {'repo_count': 2}]) as get:
            now.return_value = 10
            self.assertEqual(source.open_source_data()['status'], 'unavailable')
            self.assertEqual(source.open_source_data()['repo_count'], 1)
            now.return_value = 39
            self.assertEqual(source.open_source_data()['repo_count'], 1)
            now.return_value = 40
            self.assertEqual(source.open_source_data()['repo_count'], 2)
            self.assertEqual(get.call_count, 3)

    def test_quantiles_use_linear_interpolation(self):
        self.assertEqual(percentile([10, 20, 30, 40], .25), 17.5)
        self.assertEqual(percentile([20], .75), 20)

    def test_city_mapping_never_places_foreign_city_in_china(self):
        self.assertEqual(province_for_city('深圳市'), '广东省')
        self.assertEqual(province_for_city('中国香港'), '香港特别行政区')
        self.assertIsNone(province_for_city('新加坡'))
        self.assertIsNone(province_for_city('地点未注明'))


if __name__ == '__main__':
    unittest.main()
