"""Check question intent and posting evidence without media, external calls or saved profiles."""
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import create_engine
from sqlalchemy.dialects.mysql import LONGTEXT, TINYINT
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update(DATABASE_URL='sqlite:///:memory:', JWT_SECRET=uuid4().hex + uuid4().hex, DEEPSEEK_API_KEY='')

import database as db
from services import interview_context as ic
from routers.interview import PrepareRequest, WarmupRequest, prepare_interview, warmup


@compiles(LONGTEXT, 'sqlite')
def _text(*args, **kwargs):
    return 'TEXT'


@compiles(TINYINT, 'sqlite')
def _int(*args, **kwargs):
    return 'INTEGER'


class InterviewIntent(unittest.TestCase):
    def setUp(self):
        engine = create_engine('sqlite:///:memory:')
        self.addCleanup(engine.dispose)
        db.CrawledJob.__table__.create(engine)
        self.connect = sessionmaker(engine)
        titles = patch.object(ic, '_titles', ic.PublicSnapshot(30))
        titles.start()
        self.addCleanup(titles.stop)
        swap = patch.object(ic, 'get_session', self.connect)
        swap.start()
        self.addCleanup(swap.stop)
        with self.connect.begin() as s:
            for i, title in enumerate(['Java17 后端开发', 'JS 前端开发', 'JavaScript前端', 'Node.js 后端',
                                       'Python 后端实习', 'Golang工程师', 'MongoDB开发', 'SQL工程师',
                                       'MySQL开发', 'PostgreSQL开发', 'C++开发', 'C#研发']):
                s.add(db.CrawledJob(title=title, source_url=f'https://example.org/open/{i}', skill_tags=['JVM', 'Java', '产品']))
            for overrides in ({'source': 'ai_discovered'}, {'source_url': 'javascript:bad'},
                              {'source_url': ' '}, {'data_type': 2}, {'source_url': 'https://user@example.org/'}):
                row = dict(title='Java 后端', source='example', source_url='https://example.org/skip')
                s.add(db.CrawledJob(**{**row, **overrides}))

    def test_postings_keep_alias_and_domain_boundaries(self):
        for role, wanted in [('Java 后端工程师（实习）', {'Java17 后端开发'}), ('Java', {'Java17 后端开发'}),
                             ('JS', {'JS 前端开发', 'JavaScript前端'}), ('Go', {'Golang工程师'}),
                             ('Node.js 后端', {'Node.js 后端'}), ('SQL', {'SQL工程师'}),
                             ('C++', {'C++开发'}), ('%', set()), ('_', set())]:
            with self.subTest(role=role):
                matches = ic.skill_evidence(role)
                self.assertEqual({v['title'] for v in matches}, wanted)
                self.assertTrue(all(v['source_url'].startswith('https://example.org/open/') for v in matches))

    def test_cached_titles_do_not_reuse_superseded_text(self):
        open_job = ic.skill_evidence('Java')[0]['id']
        with self.connect.begin() as session:
            session.get(db.CrawledJob, open_job).job_description = '更新说明'
        with patch.object(ic, '_recent_titles', side_effect=AssertionError('unexpected reload')):
            self.assertEqual(ic.skill_evidence('Java')[0]['text'], '更新说明')
            with self.connect.begin() as session:
                session.get(db.CrawledJob, open_job).title = 'JavaScript 前端'
            self.assertEqual(ic.skill_evidence('Java'), [])

    def test_titles_lead_and_profile_only_breaks_ties(self):
        for role, target in [('JavaScript', '前端开发'), ('JS', '前端开发'), ('JavaScript前端实习', '前端开发'),
                             ('Golang 后端', '后端开发'), ('Node.js后端', '后端开发'),
                             ('C++ 后端开发', '后端开发'), ('产品经理', '产品经理'), ('数据分析师', '数据分析')]:
            with self.subTest(role=role):
                rows = ic.retrieve_questions(role, ['JVM', 'Java', 'Java', '产品', 'React', 'SQL'])
                self.assertEqual({q['role'] for q in rows}, {target})
        self.assertEqual(ic.retrieve_questions('电气工程师', ['Java', 'SQL']), [])
        self.assertEqual(ic.retrieve_questions('Storage', ['Agent']), [])
        self.assertEqual(ic.retrieve_questions('AI 产品经理', [])[0]['role'], '产品经理')
        self.assertIn('JVM', ic.retrieve_questions('Java', ['JVM'])[0]['tags'])

    def test_selected_job_can_be_old_but_never_replaced_by_a_namesake(self):
        with self.connect.begin() as session:
            selected = session.query(db.CrawledJob).filter_by(title='JS 前端开发').one()
            job_id = selected.id
            session.add(db.CrawledJob(title=selected.title, source_url='https://example.org/second'))
        with patch.object(ic, 'read_profile', return_value={}), patch.object(ic, 'RECENT_POSTINGS', 1):
            self.assertEqual(ic.skill_evidence('JS 前端开发'), [])
            query = PrepareRequest(role='JS 前端开发', job_id=job_id, target_questions=6)
            prepared = prepare_interview(query, {'user_id': 7})
            self.addCleanup(ic.close_context, prepared['context_id'], 7)
            self.assertEqual(prepared['question_bank_count'], 3)
            self.assertEqual(prepared['evidence_scope'], 'selected')
            self.assertEqual([row['id'] for row in ic.get_context(prepared['context_id'], 7)['postings']], [job_id])
        self.assertEqual(ic.skill_evidence('其他方向', job_id), [])
        self.assertEqual(ic.skill_evidence('JS 前端开发', job_id, '另一家公司'), [])
        with self.connect.begin() as session:
            session.get(db.CrawledJob, job_id).source = 'ai_discovered'
        self.assertEqual(ic.skill_evidence('JS 前端开发', job_id), [])

    def test_warmup_never_reads_profile_or_starts_an_interview(self):
        with patch.object(ic, 'read_profile', side_effect=AssertionError), \
             patch.object(ic, 'get_session', side_effect=AssertionError), patch.object(ic, 'ROOMS', {}) as rooms:
            cards = warmup(WarmupRequest(role='JavaScript'), {})['questions']
            self.assertEqual(len(cards), 2)
            self.assertTrue(all(set(q) == {'title', 'hint'} for q in cards))
            self.assertTrue(all(q['hint'] and 'Java' not in q['title'] for q in cards))
            for role in ('', '电气工程师'):
                self.assertEqual(warmup(WarmupRequest(role=role), {}), {'questions': []})
            self.assertEqual(rooms, {})

    def test_warmup_shows_only_reviewed_original_questions(self):
        import json
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as directory:
            bank = Path(directory) / 'questions.json'
            row = dict(role='前端开发', source='内部', title='不可公开', answer='仅供校对',
                       license='project-authored', review_status='approved')
            bank.write_text(json.dumps([
                dict(row, license='unknown'), dict(row, review_status='pending'), dict(row, source=''),
                dict(row, title='可以练习', answer='提醒'),
            ]), encoding='utf8')
            with patch.object(ic, 'BANK_PATH', bank):
                self.assertEqual(warmup(WarmupRequest(role='前端'), {}),
                                 {'questions': [{'title': '可以练习', 'hint': '提醒'}]})

    def test_prepared_plan_keeps_technical_questions_on_target(self):
        with patch.object(ic, 'read_profile', return_value={'skills': ['Java', '产品']}):
            info = prepare_interview(PrepareRequest(role='JS', target_questions=8), {'user_id': 7})
        self.addCleanup(ic.close_context, info['context_id'], 7)
        context = ic.get_context(info['context_id'], 7)
        self.assertEqual(info['job_evidence_count'], 2)
        self.assertEqual(len(context['plan']), 8)
        topics = {row['id']: row['role'] for row in ic.load_bank()}
        self.assertEqual({topics[q['id']] for q in context['plan'] if 'id' in q}, {'前端开发'})
        self.assertEqual(len({q['title'] for q in context['plan']}), 8)
