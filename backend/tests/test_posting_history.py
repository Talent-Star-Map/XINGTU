"""Read the actual trend endpoint against disposable local tables."""
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.dialects.mysql import LONGTEXT, TINYINT
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update(DATABASE_URL='sqlite:///:memory:', JWT_SECRET=uuid4().hex + uuid4().hex, DEEPSEEK_API_KEY='')

import database as db
from routers import trend
from services import jobseeker_visuals as visuals
from services.public_snapshot import PublicSnapshot


@compiles(LONGTEXT, 'sqlite')
def _text(*args, **kwargs):
    return 'TEXT'


@compiles(TINYINT, 'sqlite')
def _int(*args, **kwargs):
    return 'INTEGER'


class PostingHistoryTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite:///:memory:')
        self.addCleanup(self.engine.dispose)
        db.Base.metadata.create_all(self.engine, tables=[db.CrawledJob.__table__, db.JobObservation.__table__])
        self.connect = sessionmaker(self.engine)
        for override in (patch.object(db, 'get_session', self.connect),
                         patch.object(visuals, '_weekly', PublicSnapshot(60))):
            override.start()
            self.addCleanup(override.stop)
        self.common = dict(title='测试工程师', source='公开招聘', source_url='https://example.org/Role',
                           company_name='甲公司')
        with self.connect.begin() as session:
            session.add(db.CrawledJob(id=7, data_type=1, **self.common))
            session.add(db.CrawledJob(id=8, data_type=2, **self.common))
            session.add(db.CrawledJob(id=9, data_type=1, **{**self.common, 'source': 'ai_discovered'}))
        self.serial = 0

    def observe(self, minute, *, tags=('Python',), method='v1', scope='full_public', extra=None, **overrides):
        self.serial += 1
        record = dict(**self.common, id=self.serial, observation_key=str(self.serial), source_job_id='ext-42',
                      content_hash=str(self.serial), raw_text='private text never sent',
                      skill_tags=list(tags) if tags is not None else None,
                      extraction={'method': method, 'description_scope': scope, **(extra or {})},
                      observed_at=datetime(2026, 12, 1, 16) + timedelta(minutes=minute))
        with self.connect.begin() as session:
            session.add(db.JobObservation(**{**record, **overrides}))

    def read(self):
        return trend.posting_observations(7)['data']

    def test_distinct_jobs_and_same_day_versions(self):
        self.observe(0, extra={'salary_min': 10000, 'salary_max': 15000})
        self.observe(1, source_url='https://example.org/role', source_job_id='other',
                     extra={'salary_min': 30000, 'salary_max': 30000})
        self.observe(2, company_name='乙公司', tags=['SQL'])
        self.observe(3, source='另一来源', tags=['Rust'])
        self.observe(4, scope='login_required', tags=[])
        self.observe(5, title='自动化测试工程师', tags=['Python', 'JavaScript'],
                     extra={'salary_min': 150, 'salary_max': 250})
        self.observe(6, title='自动化测试工程师', tags=['JavaScript'])
        self.observe(7, title='自动化测试工程师', tags=['JavaScript'])
        history = self.read()
        self.assertEqual(history['count'], 4)
        self.assertEqual(history['first'], '2026-12-02 00:00:00')
        self.assertEqual(history['latest']['at'], '2026-12-02 00:07:00')
        self.assertEqual(history['latest']['pay'], '')
        last, first = history['events']
        self.assertEqual(first['fields'], {'title': ['测试工程师', '自动化测试工程师']})
        self.assertEqual([s.lower() for s in first['added']], ['javascript'])
        self.assertEqual([s.lower() for s in last['removed']], ['python'])
        self.assertEqual(last['previous'], '2026-12-02 00:05:00')
        raw = json.dumps(history, ensure_ascii=False)
        for excluded in ['private text', 'content_hash', '30K', 'ext-42', '乙公司', 'SQL', 'Rust']:
            self.assertNotIn(excluded, raw)

    def test_unknown_and_unverifiable_records(self):
        for key in (8, 9, 404):
            with self.assertRaises(HTTPException) as caught:
                trend.posting_observations(key)
            self.assertEqual(caught.exception.status_code, 404)
        self.observe(0, scope='login_required')
        self.assertEqual(self.read()['reason'], 'unobserved')

    def test_reused_url_is_ambiguous(self):
        self.observe(0)
        self.observe(1, source_job_id='different')
        self.assertEqual(self.read()['reason'], 'ambiguous')

    def test_skip_conflicts_and_missing_extraction(self):
        self.observe(0)
        self.observe(1, tags=['Java'])
        self.observe(1, tags=['TypeScript'])
        self.observe(2, method='v2', tags=['Rust'])
        self.observe(3, method='v2', tags=None, title='高级工程师')
        history = self.read()
        self.assertEqual((history['count'], history['conflicts'], history['skipped']), (3, 1, 2))
        self.assertIsNone(history['latest']['skills'])
        self.assertEqual(len(history['events']), 1)
        self.assertEqual(history['events'][0]['removed'], [])
        self.assertIn('title', history['events'][0]['fields'])

    def test_index_and_results_share_a_cutoff(self):
        self.observe(1, extra={'salary_min': 10000, 'salary_max': 12000})
        self.observe(2, extra={'salary_min': 11000, 'salary_max': 14000})
        visuals.weekly_history('')
        self.observe(3, tags=['Rust'])
        history = self.read()
        self.assertEqual(history['count'], 2)
        self.assertEqual(history['events'][0]['fields']['pay'], ['10K-12K', '11K-14K'])

    def test_lookup_error_is_not_an_empty_result(self):
        with patch.object(visuals, '_load_weekly', side_effect=TimeoutError):
            with self.assertRaises(TimeoutError):
                self.read()

    def test_bounded_window_excludes_a_split_timestamp(self):
        self.observe(0, tags=['missing'])
        for i in range(120):
            self.observe(i)
        history = self.read()
        self.assertTrue(history['truncated'])
        self.assertEqual(history['count'], 119)
        self.assertEqual(history['events'], [])


if __name__ == '__main__':
    unittest.main()
