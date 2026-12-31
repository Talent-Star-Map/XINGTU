"""Offline user-flow regressions. Only synthetic data, local SQLite and fixed model replies."""
import asyncio
import io
import json
import zipfile
from datetime import datetime
import os
import sys
from tempfile import TemporaryDirectory
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update(DATABASE_URL='sqlite://', XINGTU_SKIP_DB_INIT='1',
                  JWT_SECRET='offline-resume-experience-only-do-not-use-in-production')
from sqlalchemy import create_engine
from sqlalchemy.dialects.mysql import LONGTEXT, TINYINT
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from database import Jobseeker, Resume, ResumeSection, ResumeShare, ResumeDraftReceipt
from routers import resume_center as center
from services import resume_gen, resume_polish, career_workflow as workflow
from services.career_store import CareerStore
from services.career_schema import metadata
from services.career_review import apply_rewrites, anchored_proposal, editable_lines, preserve_quoted_teamwork
from services.resume_profile import collect_profile, parse_years


@compiles(LONGTEXT, 'sqlite')
@compiles(TINYINT, 'sqlite')
def sqlite_type(t, compiler, **kw):
    return 'INTEGER' if isinstance(t, TINYINT) else 'TEXT'


P1 = '用 React 做了报名表单和输入校验，接口由队友开发。'
P2 = '参与图书检索项目，用 Python 实现检索接口，和队友一起排查慢查询。'
METRIC = '调整 SQL 查询后，测试环境的平均响应时间从 800 ms 降到 210 ms。'
PROFILE = dict(basic={'fullName': '示例同学'}, has_any=True, skills=['React', 'SQL', 'Python'],
               work=[], education=[], projects=[
                   dict(name='报名页', description=P1, technologies=['React']),
                   dict(name='图书检索', description=P2, technologies=['Python', 'SQL'], highlights=[METRIC]),
               ])
PARAMS = dict(job_title='Python 后端实习生', prioritize_projects=True)


class GuardTests(unittest.TestCase):
    def test_optional_requirements_and_repository_quotes_require_the_right_source(self):
        source = '使用 Python 处理订单'
        files = {'a': {'text': source}, 'b': {'text': '测试数据'}}
        for unexpected in (None, 7, 'Python', {'quote': 'Python'}):
            self.assertEqual(workflow._quoted_items(unexpected, source=source), [])
            self.assertEqual(workflow._quoted_items(unexpected, files=files), [])
        match = {'source_id': 'a', 'quote': 'Python'}
        items = [None, 'Python', {}, {'quote': ''}, {'quote': ' '}, {'quote': 'Java'}, match]
        self.assertEqual(workflow._quoted_items(items, source=source), [match])
        items.extend([{'source_id': invalid, 'quote': 'Python'} for invalid in ('b', 'c', [], {})])
        self.assertEqual(workflow._quoted_items(items, files=files), [match])

    def test_writer_receives_sources_for_the_exact_line_only(self):
        from services.career_review import editable_sources
        bio = '计算机专业本科生，想找后端开发实习。'
        data = {'summary.text':bio, 'projects.items.0.description':P1,
                'projects.items.1.description':'请联系 13900000000'}
        trusted = {'id':'account', 'type':'user_entered', 'text':bio + ' 请联系 13900000000'}
        other = {'id':'other', 'type':'user_entered', 'text':P2}
        sources = [trusted, other, {'id':'repo', 'type':'github', 'text':P1},
                   {'id':'pending', 'type':'parsed_resume', 'text':P1, 'requires_confirmation':True}]
        self.assertEqual(editable_sources(data, sources), {'summary.text':['account']})
        rewrite = {'path':'summary.text', 'text':'计算机专业本科生，求职方向为后端开发实习。',
                   'source_ids':['account','other']}
        base = {'summary':{'text':bio}}
        self.assertTrue(apply_rewrites(base, {'rewrites':[rewrite]}, sources)[2])
        rewrite['source_ids'] = ['account']
        changed, _, issues = apply_rewrites(base, {'rewrites':[rewrite]}, sources)
        self.assertEqual(issues, [])
        self.assertEqual(changed['summary']['text'], rewrite['text'])

    def test_student_intro_has_no_duplicate_degree_or_orphaned_school(self):
        intro = '计算机专业本科生，参与过校园图书检索项目。'
        profile = dict(PROFILE, basic={'bio': intro, 'school': '示例大学', 'degree': '本科', 'years': 0})
        draft = resume_gen.build_resume_from_profile(profile, PARAMS, polish=False)['data']['resume']
        self.assertEqual(draft['summary']['text'], intro)

    def test_review_asks_about_contributions_and_skills_not_category_labels(self):
        questions = workflow._review_questions([
            '“编程语言”和“前端开发”这两个技能分类名是你希望保留的归类，还是系统整理用？',
            f'“图书检索”项目中，{P2}这次优化是你独立完成的，还是团队共同完成的？',
            '技能分类名下的 SQL 实际使用了多久？',
            '何时入学？'
        ], PROFILE['projects'])
        self.assertEqual(len(questions), 3)
        self.assertEqual(questions[0]['summary'], '图书检索 · 成果归属')
        self.assertIn('SQL', questions[1]['question'])
        self.assertNotIn('summary', questions[2])

    def test_records_intent_and_total_experience_separately(self):
        for value in ('1-3年', '3年以上', '3.5 年', '在校实习', None):
            self.assertIsNone(parse_years(value))
        self.assertEqual(parse_years('三年工作经验'), 3)
        for years in (0, None, 3):
            base = resume_gen._local_sections(PROFILE, {**PARAMS, 'years_of_experience': years})
            summary = base['summary']['text']
            self.assertNotIn('应届', summary)
            self.assertNotIn('年Python', summary.replace(' ', ''))
            self.assertEqual('累计工作经验 3 年' in summary, years == 3)
            self.assertEqual(base['projects']['items'][0]['name'], '图书检索')
            self.assertEqual(PROFILE['projects'][0]['name'], '报名页')

    def test_metrics_credit_and_tech_cannot_be_invented_or_swapped(self):
        for change in (METRIC.replace('ms', '秒'), METRIC.replace('210', '201'),
                       METRIC.replace('测试环境', '生产环境'), METRIC.replace('降到', '提高到'),
                       METRIC.replace('SQL', 'Redis'), METRIC.replace('800 ms 降到 210', '210 ms 降到 800')):
            self.assertFalse(resume_polish.faithful_edit(change, METRIC), change)
        for change in (P2.replace('参与', '主导'), P2.replace('和队友一起', '独立'),
                       P2.replace('和队友一起', ''), P2.replace('参与', '负责')):
            self.assertFalse(resume_polish.faithful_edit(change, P2))
        self.assertTrue(resume_polish.faithful_edit(METRIC.replace('降到', '降至'), METRIC))
        self.assertTrue(resume_polish.faithful_edit('负责报名表单校验。', '负责报名表单的校验。'))

    def test_coursework_and_simulated_metrics_keep_their_scope_in_both_entry_points(self):
        before = '在本地测试中，用 1250 条模拟借阅记录核对了统计结果。'
        kept = '在本地测试中，使用 1250 条模拟借阅记录核对了统计结果。'
        course = '这是我的数据库课程项目。我用 Python 写了一个借阅记录统计工具，写了 SQL 查询来统计每个月的借阅量。'
        clean = '这是一个数据库课程项目。我使用 Python 开发了借阅记录统计工具，并编写 SQL 查询统计每月借阅量。'
        self.assertTrue(resume_polish.faithful_edit(kept, before))
        self.assertTrue(resume_polish.faithful_edit(clean, course))
        for source, changed in [
            (course, clean.replace('课程项目', '实习项目')), (course, clean.replace('课程项目', '项目')),
            (before, kept.replace('模拟', '真实')), (before, kept.replace('模拟', '')),
            (before, kept.replace('本地', '')), (before, kept.replace('条模拟借阅记录', '名模拟借阅用户')),
            (before, kept.replace('条', '万条')), (before.replace('条', '万条'), kept.replace('条', '万人')),
        ]:
            with self.subTest(changed=changed):
                draft = {'projects':{'items':[{'description':source}]}}
                proposal = {'projects':[{'index':1, 'description':changed}]}
                self.assertEqual(resume_polish.guard_sections(draft, proposal, {}), draft)
                rewrite = {'path':'projects.items.0.description', 'quote':source,
                           'text':changed, 'source_ids':['account']}
                revised, _, issues = apply_rewrites(draft, {'rewrites':[rewrite]}, [
                    {'id':'account','type':'user_entered','text':source}])
                self.assertTrue(issues)
                self.assertEqual(revised, draft)

    def test_blank_setting_uses_installed_worker_and_respects_custom_override(self):
        from services import career_deerflow as sdk
        from types import SimpleNamespace
        with patch.object(sdk, 'os', SimpleNamespace(name='posix', environ={'CAREER_SDK_PYTHON': '  '})), \
                patch.object(sdk, 'Path') as path:
            path.return_value.is_file.return_value = True
            path.return_value.__str__.return_value = '/opt/career-sdk/bin/python'
            self.assertEqual(sdk.sdk_python(), '/opt/career-sdk/bin/python')
            path.return_value.is_file.return_value = False
            self.assertEqual(sdk.sdk_python(), '')
            sdk.os.environ['CAREER_SDK_PYTHON'] = '/srv/worker/bin/python'
            self.assertEqual(sdk.sdk_python(), '/srv/worker/bin/python')

    def test_job_terms_respect_skills_and_work_ownership(self):
        projects = [{'name': '报名网', 'url': 'https://test.invalid/java', 'technologies': ['JavaScript', 'C++']},
                    {'name': '数据平台', 'description': '使用 Java 编写服务，SQL 查询结果落库。'}]
        self.assertEqual(resume_gen.prioritize_projects(projects, 'Java开发', ['SQL', 'C']), ['SQL', 'Java'])
        self.assertEqual(projects[0]['name'], '数据平台')
        self.assertEqual(resume_gen.prioritize_projects(projects, 'C#开发'), [])
        self.assertEqual(projects[0]['name'], '数据平台')
        for before, after in [
                ('负责 React 表单，接口由队友开发。', '队友负责 React 表单，接口由我开发。'),
                ('完成检索功能，尚未上线。', '完成检索功能并上线。'),
                ('查询结果未经过线上验证。', '查询结果经过线上验证。')]:
            self.assertFalse(resume_polish.faithful_edit(after, before))

    def test_disabled_or_rejected_polish_never_claims_success(self):
        with patch.object(resume_polish, 'is_mock_mode', return_value=False), \
             patch.object(resume_polish, 'is_global_enabled', return_value=True), \
             patch.object(resume_polish, 'complete') as model:
            for raw in ({}, {'summary': '主导 200 人团队'}, {'projects': [{'index': 1, 'description': P1}]}):
                model.return_value = {'raw': raw}
                r = resume_gen.build_resume_from_profile(PROFILE, PARAMS)['data']
                self.assertFalse(r['polished'])
                self.assertEqual(r['resume']['projects']['items'][0]['description'], P2)
            model.return_value = {'raw': {'projects': [{'index': 1, 'highlights': [METRIC.replace('降到', '降至')]}]}}
            self.assertTrue(resume_gen.build_resume_from_profile(PROFILE, PARAMS)['data']['polished'])
            self.assertEqual(model.call_count, 4)

    def test_out_of_range_field_cannot_move_to_a_different_project(self):
        draft = resume_gen._local_sections(PROFILE, PARAMS)
        path = 'projects.items.0.description'
        self.assertEqual(editable_lines(draft)[path], P2)
        self.assertNotIn('personal_info.fullName', editable_lines(draft))
        reply = {'rewrites': [
            {'path': 'projects.items.2.description', 'text': '参与图书检索项目', 'source_ids': ['account']},
            {'path': path, 'quote': P1, 'text': P1, 'source_ids': ['account']},
            {'path': 'projects.items.0.highlights.0', 'quote': METRIC, 'text': METRIC.replace('降到', '降至'), 'source_ids': ['account']},
        ]}
        proposal, skipped = anchored_proposal(draft, reply)
        self.assertTrue(skipped)
        self.assertEqual(len(proposal['rewrites']), 1)
        result, provenance, errors = apply_rewrites(draft, proposal, [{'id': 'account', 'text': json.dumps(PROFILE, ensure_ascii=False)}])
        self.assertFalse(errors)
        project = result['projects']['items'][0]
        self.assertEqual(project['description'], P2)
        self.assertIn('降至', project['highlights'][0])
        self.assertEqual(provenance['projects.items.0.highlights.0']['original'], METRIC)

    def test_teammate_details_and_metrics_are_locked_to_original_project(self):
        draft = resume_gen._local_sections(PROFILE, PARAMS)
        projects = draft['projects']['items']
        evidence = [{'type': 'user_entered', 'text': json.dumps(PROFILE, ensure_ascii=False)}]
        questions = [{'question': f'“{P2[:-1]}”，这是本人负责还是团队共同完成？'},
                     {'question': f'“{P1[:-1]}”，是否独立完成全部页面？'}]
        locked, pending = preserve_quoted_teamwork(questions, projects, evidence)
        self.assertEqual(locked, {0, 1})
        self.assertEqual(pending, [])
        clean, skipped = anchored_proposal(draft, {'rewrites': [
            {'path': 'projects.items.0.highlights.0', 'quote': METRIC, 'text': '我独立优化查询。'},
            {'path': 'projects.items.1.description', 'quote': P1, 'text': '独立开发所有接口。'},
        ]}, locked=locked)
        self.assertTrue(skipped)
        self.assertEqual(clean['rewrites'], [])

    def test_conflicts_unconfirmed_and_ambiguous_sources_still_ask(self):
        projects = PROFILE['projects']
        source = {'type': 'user_resume', 'text': json.dumps(PROFILE, ensure_ascii=False)}
        exact = {'question': f'“{P2}”中的团队分工是什么？'}
        conflict = {'question': f'“{P2}”中的业绩和另一份资料的数字冲突，请确认团队分工。'}
        for question, items, origin in (
            (conflict, projects, source), (exact, projects, {**source, 'requires_confirmation': True}),
            (exact, projects, {**source, 'type': 'github'}), (exact, projects + projects, source),
            ({'question': '这个项目的团队分工是什么？'}, projects, source),
            ({'question': f'“{P2}”在哪年实施？'}, projects, source)):
            locked, pending = preserve_quoted_teamwork([question], items, [origin])
            self.assertEqual(locked, set())
            self.assertEqual(pending, [question])

    def test_posting_only_reorders_owned_projects(self):
        info = dict(PROFILE, projects=[{'name': 'Web', 'description': 'React'},
                                       {'name': 'Data', 'description': 'SQL'}])
        options = dict(job_title='校园工具开发', prioritize_projects=True, priority_skills=['sql', '匿名岗位独有词'])
        result = resume_gen.build_resume_from_profile(info, options, polish=False)['data']['resume']
        self.assertEqual([p['name'] for p in result['projects']['items']], ['Data', 'Web'])
        self.assertNotIn('匿名岗位独有词', str(result))
        self.assertEqual(info['projects'][0]['name'], 'Web')
        result = resume_gen.build_resume_from_profile(dict(info, skills=['React']), options, polish=False)
        self.assertEqual(result['data']['resume']['projects']['items'][0]['name'], 'Web')

    def test_own_bio_and_projects_do_not_generate_duplicate_prompts(self):
        basic = {**PROFILE['basic'], 'bio': '我在找后端开发实习。', 'email': 'student@example.org'}
        info = dict(PROFILE, basic=basic, missing=['手机号', '工作经历', '所在城市'])
        result = resume_gen.build_resume_from_profile(info, PARAMS, polish=False)['data']
        self.assertEqual(result['resume']['summary']['text'], basic['bio'])
        self.assertEqual(result['warnings'], [])
        self.assertEqual(result['resume']['personal_info']['jobTitle'], PARAMS['job_title'])
        self.assertTrue(result['resume']['skills']['categories'])

    def test_valid_source_id_must_support_the_same_sentence(self):
        draft = resume_gen._local_sections(PROFILE, PARAMS)
        proposal = {'rewrites': [{'path': 'projects.items.0.description', 'text': P2, 'source_ids': ['other']}]}
        _, _, issues = apply_rewrites(draft, proposal, [{'id': 'other', 'text': P1}, {'id': 'account', 'text': P2}])
        self.assertTrue(issues)

    def test_follow_up_preserves_new_information_and_only_direct_commands_skip_planning(self):
        pending = {'resume_pending': True}
        reply = '图书检索由团队共同完成，请继续制作简历。'
        self.assertEqual(workflow._action(reply, pending, {}), (True, False, False, False))
        self.assertEqual(workflow._action('请继续制作简历', pending, {}), (True, False, False, True))
        self.assertFalse(workflow._action(reply, {}, {})[0])
        self.assertFalse(workflow._action('请继续制作简历', pending, {'attachment_ids': ['1']})[-1])
        for text in ('不要继续做简历', '请继续制作简历吗？', '如何继续制作简历', '目标是学会继续制作简历', '先不继续制作简历'):
            self.assertFalse(workflow._action(text, pending, {})[0], text)
        history = workflow._history([{'role':'assistant','content':'请补充',
            'metadata': {'events':[{'event':'questions', 'questions':[{'question':'哪个项目？'}]},
                                  {'event':'memory_candidates', 'facts':['不应该进历史']}]}}])
        self.assertEqual(history, [{'role':'assistant','content':'请补充','questions':['哪个项目？']}])

    def test_attribution_needs_confirmed_matching_metrics_from_this_project(self):
        from services.career_review import scope_team_results
        draft = resume_gen._local_sections(PROFILE, PARAMS)
        primary = {'id':'account','type':'user_entered','text':json.dumps(PROFILE, ensure_ascii=False)}
        for statement, name, source in [
            ('从 210 ms 降到 800 ms 是团队成果', '图书检索', 'user_confirmed'),
            ('从 800 秒降到 210 秒是团队成果', '图书检索', 'user_confirmed'),
            ('从 800 ms 降到 210 ms 不是团队成果', '图书检索', 'user_confirmed'),
            ('从 800 ms 降到 210 ms 是团队成果', '报名页', 'user_confirmed'),
            ('从 800 ms 降到 210 ms 是团队成果', '图书检索', 'user_material'),
        ]:
            sources = [primary, dict(type=source, id='fact:X', value_hash='test', project_context=name,
                                     text=json.dumps({'value':statement}, ensure_ascii=False))]
            d, prov, issues = apply_rewrites(draft, {'rewrites':[]}, sources)
            self.assertFalse(issues)
            scope_team_results(d, prov, sources)
            self.assertEqual(d['projects']['items'][0]['highlights'], ['项目指标：' + METRIC])
            self.assertEqual(prov['projects.items.0.highlights.0']['source_ids'], ['account'])

    def test_profile_questions_keep_conflicts_and_skip_unwritten_scheduling(self):
        values = ['岗位（market:7）是否仍在招募？', '每周可以实习几天？',
                  '项目经历中的到岗时间与第二份简历有冲突，哪个时间属实？',
                  '请确认项目（market:7）中 SQL 指标的归属。']
        questions = workflow._profile_questions(values, {})
        self.assertEqual([q['question'] for q in questions], [values[2], '请确认项目中 SQL 指标的归属。'])
        self.assertEqual(len(workflow._profile_questions(values, {'text':'每周可实习 4 天。'})), 3)

    def test_explicit_draft_with_fidelity_and_save_instructions(self):
        for text in (
            '我会 SQL。请据此给我制作一份中文简历，不要添加不存在的经历或数字。',
            '补充：我在星河大学读本科。请按这些资料直接制作简历并保存到简历中心，其他信息留空。',
            '请按我的资料生成简历，缺失信息留空。',
            '我会做假设检验，比如方差分析。请帮我制作简历，其他信息留空。',
            '请帮我写一份简历，不要编造经历。',
        ):
            for state in ({}, {'resume_pending': True}):
                self.assertEqual(workflow._action(text, state, {}), (True, False, False, False), text)

        for text in (
            '帮我写简历，先别保存', '帮我写简历，先给我确认', '没有让你帮我制作简历，不要编造经历',
            '如何制作简历并保存到简历中心？', '不要制作简历并保存到简历中心',
            '请按这些资料制作简历的方法，其他信息留空', '要是帮我做一份简历，不要编造经历',
            '我只想了解怎么做简历，不要添加不存在的经历或数字', '请帮我做简历，不要把简历保存到简历中心',
            '“请帮我制作简历，其他信息留空”', '请帮我制作简历，其他信息留空，但别保存',
            '如果我说，请帮我制作简历，其他信息留空', '先别保存，请按我的资料做简历并保存到简历中心',
            '请等我确认后再动手，请帮我写简历，其他信息留空',
        ):
            self.assertFalse(workflow._action(text, {'resume_pending': True}, {})[0], text)

    def test_questions_do_not_authorize_creation(self):
        pending = {'resume_pending': True}
        for msg in ('简历写得不好', '怎么写简历', '教我写简历', '为什么要帮我写简历？', '优化简历的方法', '先不要帮我做简历', '我学过 SQL'):
            self.assertFalse(workflow._action(msg, pending, {})[0], msg)
        for msg in ('帮我做一份简历', '根据目标岗位帮我制作一份简历', '请针对这个岗位制作简历', '继续制作'):
            making, cancel, _, fast = workflow._action(msg, pending, {})
            self.assertTrue(making and fast and not cancel, msg)
        self.assertFalse(workflow._action('继续', {}, {})[0])
        self.assertTrue(workflow._action('取消', pending, {})[1])


class DatabaseTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.engine = create_engine('sqlite://', poolclass=StaticPool, connect_args={'check_same_thread': False})
        self.sessions = sessionmaker(bind=self.engine)
        metadata.create_all(self.engine)
        for table in (Resume, ResumeSection, Jobseeker, ResumeShare, ResumeDraftReceipt):
            table.__table__.create(self.engine)
        self.store = CareerStore(self.sessions)
        self.owner = 'jobseeker:1'
        self.tid = self.store.create_thread(self.owner)['id']
        with self.sessions() as s:
            s.add(Jobseeker(id=1, password='unused', real_name='林同学', skills='SQL,Python', experience='1-3年',
                            projects=json.dumps(PROFILE['projects'], ensure_ascii=False)))
            s.add(Jobseeker(id=2, password='unused'))
            s.commit()
        self.enterContext(patch.object(center, 'get_session', self.sessions))
        self.enterContext(patch.object(center, '_get_user_id', lambda token: int(token)))

    def tearDown(self):
        self.engine.dispose()

    def test_reload_merges_only_failed_attempts_with_the_same_job_and_materials(self):
        def send(key, state, **kw):
            body = dict(message='继续制作', request_id=key, **kw)
            payload = {'request':body, 'events':[{'event':'error', 'job_key':'market:7'}]}
            run = self.store.create_run(self.owner, self.tid, kw.get('source_job_key') or '', key, payload)
            msg = self.store.append_message(self.owner, self.tid, 'user', body['message'], {'run_id':run['id']})
            self.store.update_run(self.owner, run['id'], state)
            return msg
        start = send('retry-1', 'failed')
        send('retry-2', 'failed', source_job_key='market:7')
        last = send('retry-3', 'failed', source_job_key='market:7')
        rows = self.store.messages(self.owner, self.tid)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['id'], last['id'])
        self.assertEqual(rows[0]['source_message_id'], start['id'])
        self.assertEqual(self.store.get_run(self.owner, start['metadata']['run_id'])['status'], 'failed')
        send('retry-4', 'failed', source_job_key='market:9')
        send('retry-5', 'failed', source_job_key='market:9', attachment_ids=['a'])
        send('retry-6', 'completed', source_job_key='market:9', attachment_ids=['b'])
        send('retry-7', 'completed', source_job_key='market:9', attachment_ids=['b'])
        self.assertEqual(len(self.store.messages(self.owner, self.tid)), 5)

    def test_confirmed_project_details_do_not_create_phantom_projects(self):
        from services.career_context import load_profile
        from services.career_review import scope_team_results
        for n, (key, value) in enumerate([
                ('图书检索', 'SQL 调整由团队共同完成'),
                ('图书检索-测试环境响应时间', '测试环境中 800 ms 降到 210 ms 是团队成果'),
                ('图书检索-移动端', '我写了移动端列表')]):
            self.store.upsert_fact(self.owner, 'project', key, value, {'type':'user_message','message_id':str(n)},
                                   {'quote':value}, True)
        with patch('database.get_session', self.sessions):
            context = load_profile(1, self.store)
        projects = context['profile']['projects']
        self.assertCountEqual([p['name'] for p in projects], ['报名页','图书检索','图书检索-移动端'])
        self.assertEqual([e['project_context'] for e in context['evidence'] if 'project_context' in e],
                         ['图书检索', '图书检索'])
        base = resume_gen._local_sections(context['profile'], PARAMS)
        d, refs, issues = apply_rewrites(base, {'rewrites':[]}, context['evidence'])
        self.assertFalse(issues)
        scope_team_results(d, refs, context['evidence'])
        scope_team_results(d, refs, context['evidence'])
        self.assertEqual(d['projects']['items'][0]['highlights'], ['团队成果：' + METRIC])
        entry = refs['projects.items.0.highlights.0']
        self.assertEqual(entry['original'], METRIC)
        self.assertEqual(len(entry['source_hashes']), 1)
        with self.sessions() as session:
            self.store.assert_facts_current(self.owner, refs, session)

    async def test_pending_clarification_requires_confirmation_not_generic_chat_or_save(self):
        job = {'job_key': 'market:7', 'title': 'Python 后端开发实习生'}
        draft = '图书检索从 800 ms 降到 210 ms 属于团队成果'
        for i, suffix in enumerate(['，请继续制作简历。', '。']):
            tid = self.store.create_thread(self.owner)['id']
            self.store.update_thread(self.owner, tid, {'job_key': 'market:7', 'job_snapshot':job, 'resume_pending':True})
            self.store.append_message(self.owner, tid, 'assistant', '请补充',
                {'events':[{'event':'questions','questions':[{'question':'图书检索的指标属于个人还是团队？'}]}]})
            req = {'message': draft + suffix}
            run = self.store.create_run(self.owner, tid, None, 'resume-clarify-' + str(i), {'request':req})
            plan = {'intent':'chat', 'facts':[{'kind':'project', 'key':'图书检索','quote':draft, 'value':draft}]}
            with (patch('database.get_session', self.sessions),
                  patch.object(workflow.career_context, 'get_target', return_value=job),
                  patch.object(workflow.career_context, 'retrieve_graph', return_value=[]),
                  patch.object(workflow.career_deerflow, 'plan_turn', AsyncMock(return_value=plan)) as planner,
                  patch.object(workflow.career_deerflow, 'supervise', AsyncMock()) as review,
                  patch.object(workflow, 'save_resume') as save):
                await workflow.execute_run(self.owner, run['id'], self.store)
            self.assertEqual(planner.call_args.args[1]['history'][-2]['questions'], ['图书检索的指标属于个人还是团队？'])
            review.assert_not_awaited()
            save.assert_not_called()
            result = self.store.get_run(self.owner, run['id'])
            self.assertEqual(result['status'], 'needs_input')
            events = result['payload']['events']
            self.assertTrue(any(e['event']=='questions' and e.get('confirm_memory') for e in events))
            self.assertEqual(self.store.list_facts(self.owner)[0]['status'], 'candidate')

    def test_import_keeps_summary_projects_and_links_without_model_calls(self):
        from fastapi import UploadFile
        from services import resume_parser
        raw = ('林小禾\nPython 后端开发实习生\nuser@example.org\n'
               '=========\n【个人简介】\n---------\n我在图书馆项目中负责检索。\n'
               '=========\n【教育背景】\n---------\n1. 本科 — 示例大学\n'
               '=========\n【项目经历】\n---------\n1. 图书检索 (2025-01 – 2025-12)\n'
               'https://example.org/library\n用 SQL 调整检索。\n技术栈: Python, SQL\n'
               '• 测试环境从 800 ms 降到 210 ms。\n2. 报名页面\n只做前端，接口由队友开发。\n技术栈: React')
        with TemporaryDirectory() as store, patch.object(center, '_IMPORT_DIR', store), \
             patch.object(resume_parser, 'deepseek_extract') as llm:
            file = UploadFile(filename='原稿.txt', file=io.BytesIO(raw.encode('utf-8-sig')))
            result = center.resume_import(file, '1', 'classic')
            llm.assert_not_called()
            self.assertTrue(result['success'], result.get('error'))
            parts = {s['section_type']: s['content'] for s in result['data']['sections']}
            self.assertEqual(parts['personal_info']['jobTitle'], 'Python 后端开发实习生')
            self.assertEqual(parts['education']['items'][0]['field'], '')
            self.assertEqual(parts['summary']['text'], '我在图书馆项目中负责检索。')
            first, second = parts['projects']['items']
            self.assertEqual(first['name'], '图书检索')
            self.assertEqual(first['url'], 'https://example.org/library')
            self.assertEqual(first['technologies'], ['Python', 'SQL'])
            self.assertEqual(first['highlights'], ['测试环境从 800 ms 降到 210 ms。'])
            self.assertEqual(second['description'], '只做前端，接口由队友开发。')
            self.assertNotIn('source_text', result['data'])
            self.assertEqual(len(list(Path(store).glob('*.txt'))), 1)

    def test_target_separates_job_title_from_summary(self):
        from services.resume_parser import rule_based_extract
        for line, expected in [('求职意向：算法工程师。技能：Python', '算法工程师'),
                               ('应聘岗位: Python 后端开发实习生 | 地点：郑州', 'Python 后端开发实习生'),
                               ('求职意向：测试开发 城市：郑州', '测试开发')]:
            self.assertEqual(rule_based_extract(line)['target_position'], expected)

    def test_pdf_url_requires_visible_text_and_a_matching_link_on_the_same_page(self):
        from services.resume_parser import _restore_pdf_links
        from unittest.mock import Mock
        dest = 'https://example.org/club'
        link = Mock()
        link.get_object.return_value = {'/Subtype':'/Link','/A':{'/S':'/URI','/URI':dest}}
        page = {'/Annots':[link]}
        text = '校园报名\nhttps://example.or g/club\nhttps://other.or g/club\nhttps://example.org/club 说明'
        repaired = _restore_pdf_links(page, text)
        self.assertEqual(repaired, text.replace('https://example.or g/club', dest))
        self.assertEqual(_restore_pdf_links({}, text), text)
        link.get_object.return_value['/A']['/URI'] = 'https://changed.example/club'
        self.assertEqual(_restore_pdf_links(page, text), text)
        link.get_object.side_effect = ValueError()
        self.assertEqual(_restore_pdf_links(page, text), text)

    def test_pdf_radicals_long_resume_and_undated_entries(self):
        from services import resume_parser, resume_import
        text = ('林⼩⽲\n开发工程师\nuser@example.org\n个⼈简介\n负责图书检索页面需求与开发。'
                '\n教育背景\n本科 - 示例大学\n技能特⻓\nSQL\n项⽬经历\n图书检索\n'
                + '使用 SQL 进行查询。' * 320 +
                '\n技术栈: SQL\n测试环境时间降到 210 ms。\n报名页面\n接口由队友开发。\n技术栈: React')
        with patch('builtins.open', unittest.mock.mock_open()), patch.object(resume_parser.PyPDF2, 'PdfReader') as reader:
            reader.return_value.pages = [unittest.mock.Mock(extract_text=lambda: text)]
            parsed = resume_parser.parse_resume('example.pdf', use_ai=False, include_source=True)
        self.assertEqual(len(parsed['data']['raw_text_preview']), 3000)
        sections = resume_import.build_sections(parsed['data'], source_text=parsed['source_text'])
        parts = {s['section_type']: s['content'] for s in sections}
        self.assertEqual(parts['personal_info']['fullName'], '林小禾')
        self.assertEqual(parts['education']['items'][0]['highlights'], [])
        self.assertEqual([p['name'] for p in parts['projects']['items']], ['图书检索', '报名页面'])

    def test_skipped_model_includes_image_ocr_and_import_failure_is_atomic(self):
        from fastapi import UploadFile
        from services import resume_ocr
        with TemporaryDirectory() as store, patch.object(center, '_IMPORT_DIR', store), \
             patch.object(resume_ocr, 'ocr_image', side_effect=resume_ocr.OCRError('private/trace')), \
             patch.object(resume_ocr, 'vision_extract_text') as vision:
            file = UploadFile(filename='失效.png', file=io.BytesIO(b'bad'))
            self.assertEqual(center.resume_import(file, '1', 'classic')['error']['code'], 'PARSE_ERROR')
            vision.assert_not_called()
            with patch.object(center, 'ResumeSection', side_effect=ValueError('internal')):
                good = UploadFile(filename='简历.txt', file=io.BytesIO('姓名：陈小明\n技能：SQL'.encode()))
                result = center.resume_import(good, '1', 'classic')
                self.assertEqual(result['error']['code'], 'IMPORT_ERROR')
                self.assertNotIn('internal', str(result))
            with self.sessions() as session:
                self.assertEqual(session.query(Resume).count(), 0)
            self.assertEqual(list(Path(store).iterdir()), [])

    async def test_agent_receives_professional_context_without_contact_block(self):
        from services import career_context, career_deerflow
        saved = center.resume_create(center.CreateReq(title='原稿'), '1')['data']
        original = [
            {'section_type': 'personal_info', 'title': '个人信息', 'content':
                {'fullName': '账号姓名', 'phone': '13812345678', 'email': 'test@example.org', 'avatar': '头像内容'}},
            {'section_type': 'summary', 'title': '个人简介', 'content': {'text': '参与图书检索'}}]
        center.resume_save(saved['id'], center.SaveSectionsReq(sections=original), '1')
        with patch('database.get_session', self.sessions):
            context = career_context.load_profile(1, self.store)
        self.assertEqual(context['profile']['basic']['fullName'], '林同学')
        self.assertEqual(context['profile']['basic']['email'], 'test@example.org')
        with patch.object(career_deerflow, '_run_domain', return_value={}) as invoke:
            await career_deerflow.analyze_profile({'evidence': context['evidence'],
                'recent_user_messages': ['联系方式为 test@example.org 或 +86 138-1234-5678']})
        payload = str(invoke.call_args.args[1])
        self.assertIn('参与图书检索', payload)
        for secret in ['林同学', '账号姓名', '头像内容', '1381234', '1234-5678', 'test@example.org']:
            self.assertNotIn(secret, payload)

    def test_full_skill_selection_and_blank_inputs(self):
        req = center.GenerateReq(job_title='后端实习', selected_skills=[])
        self.assertFalse(req.polish)
        self.assertEqual(center.resume_generate(req, '2')['error']['code'], 'NEED_MATERIAL')
        r = center.resume_generate(req, '1')
        sections = {sec['section_type']: sec['content'] for sec in r['data']['sections']}
        self.assertEqual(sections['skills']['categories'], [])
        self.assertNotIn('SQL', sections['summary']['text'])
        self.assertNotIn('应届', sections['summary']['text'])
        self.assertNotIn('_xingtu_generated', str(r))

    def test_generation_replay_never_repolishes_or_recreates_an_edited_or_deleted_resume(self):
        key = 'a' * 32
        values = dict(job_title='数据分析实习', request_id=key, selected_skills=['SQL'], polish=True)
        def generate(user='1', **update):
            return center.resume_generate(center.GenerateReq(**{**values, **update}), user)

        def polish(sections, profile, params):
            # A second call arriving before the provider responds must not reach it again.
            self.assertEqual(generate()['error']['code'], 'GENERATING')
            return None

        with patch.object(resume_gen, 'polish_sections', side_effect=polish) as model:
            first = generate()
            self.assertTrue(first['success'])
            original = first['data']['id']
            self.assertNotIn(key, str(first))
            center.resume_save(original, center.SaveSectionsReq(title='另一窗口的更新'), '1')
            again = generate()
            self.assertTrue(again['recovered'])
            self.assertEqual(again['data']['title'], '另一窗口的更新')
            self.assertEqual(generate(job_title='另一岗位')['error']['code'], 'REQUEST_CHANGED')
            self.assertEqual(json.loads(center.draft_result(key, '2').body)['error']['code'], 'NO_RECEIPT')
            self.assertTrue(center.resume_delete(original, '1')['success'])
            self.assertEqual(generate()['error']['code'], 'DRAFT_REMOVED')
            self.assertEqual(model.call_count, 1)
        self.assertTrue(generate('2', polish=False)['success'])

    def test_generation_receipt_commits_with_sections_and_precedes_source_refresh(self):
        key = 'b' * 32
        ctx = center.generate_context('1')['data']
        def generate():
            req = center.GenerateReq(job_title='开发实习', request_id=key, source_revision=ctx['sourceRevision'])
            return center.resume_generate(req, '1')
        with patch.object(center, '_resume_to_dict', side_effect=RuntimeError('serialization failed')):
            self.assertEqual(generate()['error']['code'], 'SAVE_ERROR')
        with self.sessions() as session:
            self.assertEqual(session.query(ResumeDraftReceipt).count(), 0)
            self.assertEqual(session.query(Resume).count(), 0)
        draft = generate()['data']
        with self.sessions() as session:
            session.get(Jobseeker, 1).skills = 'CSS'
            session.commit()
        self.assertEqual(generate()['data'], draft)
        result = center.draft_result(key, '1')
        self.assertIn('no-store', result.headers['cache-control'])
        self.assertEqual(json.loads(result.body)['data'], draft)
        with self.sessions() as session:
            self.assertEqual(session.query(Resume).count(), 1)

    def test_manual_material_on_first_draft(self):
        for payload in [{'selected_skills': ['CSS']}, {'introduction': '实现课程项目检索'}]:
            result = center.resume_generate(center.GenerateReq(job_title='实习生', priority_skills=['Python'], **payload), '2')
            self.assertTrue(result['success'])
            self.assertNotIn('空白框架', str(result))
            self.assertNotIn('Python', str(result['data']['sections']))

    def test_manual_intro_keeps_punctuation_on_first_save_and_replay(self):
        intro = '课程练习中，我用 Python 处理了 38 条模拟数据。\n统计每周借阅次数。'
        key = 'd' * 32
        request = center.GenerateReq(job_title='数据分析实习生', introduction=intro, request_id=key)
        first = center.resume_generate(request, '2')
        self.assertFalse(first['polished'])
        self.assertEqual(first['data'], json.loads(center.draft_result(key, '2').body)['data'])
        summary = next(s for s in first['data']['sections'] if s['section_type'] == 'summary')
        self.assertEqual(summary['content']['text'], intro)

    def test_intro_adds_a_separator_only_when_needed(self):
        for prior, expected in [('做过课设', '做过课设。'), ('负责录入！', '负责录入！'),
                                ('使用 SQL。', '使用 SQL。'), ('Wrote tests.', 'Wrote tests. ')]:
            with self.subTest(prior=prior):
                with self.sessions() as session:
                    session.get(Jobseeker, 2).bio = prior
                    session.commit()
                req = center.GenerateReq(job_title='实习生', introduction='只负责前端。')
                result = center.resume_generate(req, '2')
                summary = next(s for s in result['data']['sections'] if s['section_type'] == 'summary')
                self.assertEqual(summary['content']['text'], expected + '只负责前端。')
                with self.sessions() as session:
                    self.assertEqual(session.get(Jobseeker, 2).bio, prior)

    def test_preflight_blocks_changes_inside_same_source_before_generation(self):
        def save(text):
            center.resume_save(resume_id, center.SaveSectionsReq(sections=[
                {'section_type':'summary', 'title':'简介', 'content':{'text':text}}]), '1')

        resume_id = center.resume_create(center.CreateReq(title='原件'), '1')['data']['id']
        save('第一次确认的项目')
        ctx = center.generate_context('1')['data']
        req = center.GenerateReq(job_title='测试', source_resume_id=resume_id, source_revision=ctx['sourceRevision'],
                                 polish=False)
        save('另一窗口的项目')
        with patch.object(center, 'build_resume_from_profile', side_effect=AssertionError('must wait for confirmation')):
            self.assertEqual(center.resume_generate(req, '1')['error']['code'], 'SOURCE_CHANGED')
        req.source_revision = center.generate_context('1')['data']['sourceRevision']
        self.assertTrue(center.resume_generate(req, '1')['success'])

    def test_blank_and_renamed_generated_versions_do_not_erase_source(self):
        saved = center.resume_create(center.CreateReq(title='原稿'), '1')['data']
        original = [{'section_type': 'summary', 'title': '简介', 'content': {'text': '接口开发经历'}},
                    {'section_type': 'projects', 'title': '隐藏经历', 'visible': 0, 'content': {'items': [{'name': '隐藏项目'}]}}]
        center.resume_save(saved['id'], center.SaveSectionsReq(sections=original), '1')
        center.resume_create(center.CreateReq(title='空白'), '1')
        r = center.resume_generate(center.GenerateReq(job_title='目标', polish=False, source_resume_id=saved['id']), '1')
        self.assertTrue(r['success'], r)
        generated = r['data']
        center.resume_save(generated['id'], center.SaveSectionsReq(sections=generated['sections'], title='自定义标题'), '1')
        with self.sessions() as s:
            p = collect_profile(s, 1, for_generation=True)
        self.assertEqual(p['source_resume']['id'], saved['id'])
        self.assertEqual(p['basic']['bio'], '接口开发经历')
        self.assertNotIn('隐藏项目', str(p))
        self.assertEqual(center.resume_generate(center.GenerateReq(job_title='旧预览', source_resume_id=0), '1')['error']['code'], 'SOURCE_CHANGED')

    def test_center_writes_rollback_if_the_result_cannot_be_read(self):
        original = center.resume_create(center.CreateReq(title='原件'), '1')['data']
        rid = original['id']
        actions = {
            'create': lambda: center.resume_create(center.CreateReq(title='空白'), '1'),
            'duplicate': lambda: center.resume_duplicate(rid, '1'),
            'generate': lambda: center.resume_generate(center.GenerateReq(job_title='后端', polish=False), '1'),
            'save': lambda: center.resume_save(rid, center.SaveSectionsReq(title='改名', sections=[]), '1'),
        }
        for name, action in actions.items():
            with self.subTest(name=name):
                with patch.object(center, '_resume_to_dict', side_effect=RuntimeError('injected')):
                    reply = action()
                self.assertFalse(reply['success'])
                self.assertNotIn('injected', str(reply))
                with self.sessions() as s:
                    self.assertEqual(s.query(Resume).count(), 1)
                    self.assertEqual(center._resume_to_dict(s, s.get(Resume, rid)), original)
        copy = center.resume_duplicate(rid, '1')['data']
        self.assertNotEqual(copy['id'], rid)
        self.assertEqual(len(copy['sections']), len(original['sections']))

    def test_title_only_edit_keeps_latest_contents(self):
        r = center.resume_create(center.CreateReq(title='版本一'), '1')['data']
        saved = center.resume_save(r['id'], center.SaveSectionsReq(sections=[{
            'section_type': 'summary', 'title': '简介', 'content': {'text': '刚刚保存的正文'},
        }]), '1')['data']
        self.assertFalse(center.resume_save(r['id'], center.SaveSectionsReq(title='别人的尝试'), '2')['success'])
        renamed = center.resume_save(r['id'], center.SaveSectionsReq(title='版本二'), '1')['data']
        self.assertEqual(saved['sections'], renamed['sections'])
        self.assertEqual(renamed['title'], '版本二')

    async def test_visible_identity_dates_and_project_links_survive_text_exports(self):
        rid = center.resume_create(center.CreateReq(title='内部草稿'), '1')['data']['id']
        fields = {
            'personal_info': {'fullName': '示例姓名', 'jobTitle': '数据实习生', 'email': 'mail@example.org',
                              'github': 'https://example.org/me'},
            'projects': {'items': [{'name': '校园检索', 'url': 'https://example.org/search', 'startDate': '2025-09'}]},
            'education': {'items': [{'institution': '示例大学', 'startDate': '2024-09'}]},
            'work_experience': {'items': [{'position': '助理', 'startDate': '2026-09', 'current': True}]},
            'github': {'items': [{'name': '课程仓库', 'language': 'Python', 'repoUrl': 'https://example.org/repo'}]},
        }
        sections = [dict(section_type=k, title=k, content=v, sort_order=i) for i, (k, v) in enumerate(fields.items())]
        center.resume_save(rid, center.SaveSectionsReq(sections=sections), '1')
        for fmt in ('txt', 'docx'):
            with self.subTest(format=fmt):
                response = await center.resume_export(rid, format=fmt, fit_one_page=False, token='1')
                data = response.body
                if fmt == 'docx':
                    with zipfile.ZipFile(io.BytesIO(data)) as doc:
                        data = doc.read('word/document.xml')
                body = data.decode('utf-8-sig')
                for value in ('示例姓名', '数据实习生', 'mail@example.org', 'https://example.org/me',
                              'https://example.org/search', 'https://example.org/repo', 'Python', '2025-09', '2024-09'):
                    self.assertIn(value, body)
                self.assertEqual(body.count('示例大学'), 1)
                self.assertEqual(body.count('至今'), 1)
                self.assertNotIn('内部草稿', body)

    async def test_only_owner_can_read_hidden_modules_after_share_and_export(self):
        rid = center.resume_create(center.CreateReq(title='可见性'), '1')['data']['id']
        sections = [
            {'section_type': 'personal_info', 'visible': 0, 'title': '资料', 'content': {'email': 'hidden@example.org', 'fullName': 'HIDDEN'}},
            {'section_type': 'summary', 'title': '简介', 'content': {'text': 'PublicProfile'}},
            {'section_type': 'projects', 'title': '项目', 'visible': 0, 'content': {'items': [{'name': 'HiddenProject'}]}},
        ]
        center.resume_save(rid, center.SaveSectionsReq(sections=sections), '1')
        share = center.resume_share(rid, '1', center.ShareReq(expire_days=7))['data']
        self.assertTrue(share['expire_at'])
        token = share['token']
        view = center.resume_share_page(token)['data']
        self.assertEqual([s['section_type'] for s in view['sections']], ['summary'])
        for fmt in ('txt', 'json', 'docx'):
            data = (await center.resume_export(rid, format=fmt, fit_one_page=False, token='1')).body
            if fmt == 'docx':
                with zipfile.ZipFile(io.BytesIO(data)) as doc:
                    data = doc.read('word/document.xml')
            self.assertIn(b'PublicProfile', data)
            for hidden in (b'hidden@example.org', b'HIDDEN', b'HiddenProject'):
                self.assertNotIn(hidden, data)
        self.assertTrue(center.resume_share_revoke(rid, '1')['success'])
        self.assertFalse(center.resume_share_page(token)['success'])
        self.assertIn('hidden@example.org', str(center.resume_detail(rid, '1')))

    @patch('services.career_store._now', return_value=datetime(2026, 1, 1, 8, 0))
    def test_recent_turn_survives_history_limit(self, _clock):
        for i in range(520):
            self.store.append_message(self.owner, self.tid, 'user', f'消息{i}')
        rows = self.store.messages(self.owner, self.tid)
        self.assertEqual(len(rows), 500)
        self.assertEqual([row['content'] for row in rows], [f'消息{i}' for i in range(20, 520)])
        for i in range(5):
            run = self.store.create_run(self.owner, self.tid, None, f'ui-choice-{i}', {})
            self.assertEqual(self.store.latest_run(self.owner, self.tid)['id'], run['id'])

    async def test_confirmed_team_result_is_visible_before_the_first_question(self):
        fact = {'id':'fact:one', 'type':'user_confirmed', 'value_hash':'fresh', 'project_context':'图书检索',
                'text':json.dumps({'value':'测试环境中从 800 ms 降到 210 ms 是团队成果。'}, ensure_ascii=False)}
        primary = {'id':'account', 'type':'user_entered', 'text':json.dumps(PROFILE, ensure_ascii=False)}
        context = {'profile':PROFILE, 'facts':[], 'evidence':[primary, fact]}
        target = {'title':'Python 开发', 'job_key':'market:7', 'skills':['Python', 'SQL']}
        req = {'message':'请针对这个岗位制作简历', 'source_job_key':'market:7'}
        run = self.store.create_run(self.owner, self.tid, 'market:7', 'confirmed-attribution', {'request':req})
        with (patch.object(workflow.career_context, 'load_profile', return_value=context),
              patch.object(workflow.career_context, 'get_target', return_value=target),
              patch.object(workflow.career_deerflow, 'analyze_profile', AsyncMock(return_value={'questions':[]})) as profile,
              patch.object(workflow.career_deerflow, 'analyze_job', AsyncMock(return_value={})),
              patch.object(workflow.career_deerflow, 'compose_resume', AsyncMock()) as compose,
              patch.object(workflow.career_deerflow, 'supervise', AsyncMock(return_value={'approved':True})) as check,
              patch.object(workflow, 'save_resume', return_value={'resume_id':1}) as save):
            await workflow.execute_run(self.owner, run['id'], self.store)
        compose.assert_not_called()
        for draft in [profile.call_args.args[0]['draft'],check.call_args.args[0]['draft'],save.call_args.args[2]]:
            self.assertEqual(draft['projects']['items'][0]['highlights'], ['团队成果：' + METRIC])
        self.assertEqual(save.call_args.args[4]['projects.items.0.highlights.0']['source_hashes'],
                         {'fact:one':'fresh'})

    async def test_bad_edit_is_discarded_before_supervision_and_denial_cannot_save(self):
        bio = '参与图书检索项目，想找后端开发实习。'
        profile = dict(PROFILE, basic={**PROFILE['basic'], 'bio': bio})
        context = {'profile': profile, 'facts': [], 'evidence': [
            {'id': 'account', 'type': 'user_entered', 'text': json.dumps(profile, ensure_ascii=False)}]}
        target = {'title': 'Python 后端开发实习生', 'job_key': 'market:7', 'skills': ['Python', 'SQL']}
        question = f'“{P2}”属于独立完成还是团队共同完成？'
        bad = {'rewrites': [{'path': 'summary.text', 'quote': bio,
                              'text': '我主导了 25 人的开发团队。', 'source_ids': ['account']}]}
        for allow in (False, True):
            req = {'message': '请针对这个岗位制作简历', 'source_job_key': 'market:7'}
            run = self.store.create_run(self.owner, self.tid, 'market:7', f'bad-edit-{allow}', {'request': req})
            with (patch.object(workflow.career_context, 'load_profile', return_value=context),
                  patch.object(workflow.career_context, 'get_target', return_value=target),
                  patch.object(workflow.career_deerflow, 'analyze_profile', AsyncMock(return_value={'questions':[question]})),
                  patch.object(workflow.career_deerflow, 'analyze_job', AsyncMock(return_value={})),
                  patch.object(workflow.career_deerflow, 'compose_resume', AsyncMock(return_value=bad)) as compose,
                  patch.object(workflow.career_deerflow, 'supervise', AsyncMock(return_value={'approved':allow})) as supervisor,
                  patch.object(workflow, 'save_resume', return_value={'resume_id':12, 'title':target['title']}) as save):
                await workflow.execute_run(self.owner, run['id'], self.store)
            self.assertEqual(compose.call_args.args[0]['source_ids_by_line'], {'summary.text':['account']})
            self.assertNotIn('evidence', compose.call_args.args[0])
            self.assertNotIn('projects.items.0.description', compose.call_args.args[0]['editable_lines'])
            packet = supervisor.call_args.args[0]
            self.assertEqual(packet['draft']['summary']['text'], bio)
            self.assertNotIn('25 人', str(packet))
            self.assertEqual(packet['verbatim_teamwork'], ['图书检索', '报名页'])
            self.assertNotIn('projects.items.1.description', compose.call_args.args[0]['editable_lines'])
            reviewed = packet['draft']['projects']['items']
            self.assertEqual(reviewed[1]['description'], P1)
            self.assertEqual(reviewed[0]['highlights'], ['项目指标：' + METRIC])
            self.assertNotIn('attribution_checks', packet)
            groups = packet['draft']['skills']['categories']
            self.assertIn('Python', [s for group in groups for s in group['skills']])
            self.assertTrue(all('name' not in group and 'id' not in group for group in groups))
            self.assertFalse(any(k.startswith('skills.') and k.endswith(('.name','.id')) for k in packet['provenance']))
            self.assertTrue(any(k.startswith('skills.') and v['original']=='Python' for k,v in packet['provenance'].items()))
            if allow:
                save.assert_called_once()
                self.assertEqual(save.call_args.args[2]['summary']['text'], bio)
            else:
                save.assert_not_called()
                record = self.store.get_run(self.owner, run['id'])
                self.assertEqual(record['status'], 'needs_input')
                question_event = next(e for e in record['payload']['events'] if e['event']=='questions')
                self.assertEqual(question_event['job_title'], target['title'])
                self.assertEqual(question_event['questions'], [])

    async def test_cancellation_keeps_the_worker_slot_until_the_model_exits(self):
        import threading
        ai = workflow.career_deerflow
        entered, allow, second = threading.Event(), threading.Event(), threading.Event()

        def hold(role, data, stop):
            if role == 'hold':
                entered.set()
                allow.wait(timeout=3)
                raise RuntimeError('late result')
            second.set()
            return {'ok':True}

        with (patch.object(ai, '_model_capacity', asyncio.Semaphore(1)),
              patch.object(ai, '_run_domain', side_effect=hold)):
            task = asyncio.create_task(ai.ask_agent('hold', {}))
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            other = asyncio.create_task(ai.ask_agent('next', {}))
            try:
                self.assertFalse(await asyncio.to_thread(second.wait, .1))
            finally:
                allow.set()
            self.assertTrue((await asyncio.wait_for(other, 2))['ok'])

    async def test_queued_stop_does_not_contact_model_or_lose_another_turn(self):
        from routers.career_assistant import stop_answer
        ai = workflow.career_deerflow
        rid = self.store.create_run(self.owner, self.tid, '', 'stop-before-model',
                                    {'request':{'message':'分析我的简历'}})['id']
        with (patch('database.get_session', self.sessions),
              patch.object(ai, '_model_capacity', asyncio.Semaphore(0)),
              patch.object(ai, '_run_domain') as model,
              patch.object(workflow.career_context, 'retrieve_graph', return_value=[])):
            workflow.start_run(self.owner, rid)
            task = workflow._tasks[(self.owner, rid)]
            for _ in range(100):
                await asyncio.sleep(.02)
                if self.store.get_run(self.owner, rid)['status'] == 'reviewing':
                    break
            else:
                self.fail('agent never reached the queue')
            self.assertEqual(self.store.latest_run(self.owner, self.tid, recover=True)['id'], rid)
            response = await stop_answer(rid, {'user_id':1})
            self.assertEqual(response['data']['status'], 'cancelled')
            await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 2)
            model.assert_not_called()
            self.assertIsNone(self.store.get_thread(self.owner, self.tid)['active_run_id'])
            self.assertEqual(self.store.get_run(self.owner, rid)['status'], 'cancelled')
            self.assertEqual(len(self.store.messages(self.owner, self.tid)), 2)
            self.assertNotIn((self.owner, rid), workflow._tasks)

    async def test_export_capacity_is_released_after_timeouts(self):
        from services import resume_export
        with patch.object(resume_export, '_print_capacity', asyncio.Semaphore(1)):
            async with resume_export._print_slot(100):
                with self.assertRaises(asyncio.TimeoutError):
                    async with resume_export._print_slot(25):
                        self.fail('browser must wait')
            async with resume_export._print_slot(100):
                pass

    def test_scan_failure_clears_only_temporary_pages(self):
        from services import resume_ocr
        pages = []
        def render(path, temp):
            for n in range(3):
                page = Path(temp)/f'{n}.png'
                page.write_bytes(b'synthetic')
                pages.append(page)
            return [str(p) for p in pages]
        with (patch.object(resume_ocr, '_render_pdf_pages', side_effect=render),
              patch.object(resume_ocr, 'ocr_image', side_effect=resume_ocr.OCRError('failed'))):
            with self.assertRaises(resume_ocr.OCRError):
                resume_ocr.ocr_pdf('offline.pdf')
        self.assertEqual(len(pages), 3)
        self.assertFalse(pages[0].parent.exists())

    async def test_failed_analysis_stops_waiting_peer_and_preserves_selected_job(self):
        ai = workflow.career_deerflow
        target = {'title':'Python 开发', 'job_key':'market:7', 'skills':['SQL']}
        request = {'message':'请针对这个岗位制作简历', 'source_job_key':target['job_key']}
        rid = self.store.create_run(self.owner, self.tid, target['job_key'], 'failure-peer',
                                    {'request':request})['id']
        capacity = asyncio.Semaphore(0)
        waiting = asyncio.Event()
        async def failed(_, *, stop):
            await asyncio.wait_for(waiting.wait(), 2)
            raise ai.CareerAIUnavailable('PRIVATE_MODEL_ERROR')
        async def queued(data, *, stop):
            waiting.set()
            return await ai.ask_agent('岗位要求分析Agent', data, stop=stop)
        with (patch('database.get_session', self.sessions),
              patch.object(workflow.career_context, 'get_target', return_value=target),
              patch.object(ai, 'analyze_profile', failed), patch.object(ai, 'analyze_job', queued),
              patch.object(ai, '_model_capacity', capacity), patch.object(ai, '_run_domain', return_value={}) as model,
              self.assertLogs(workflow._log, 'WARNING') as logs):
            await workflow.execute_run(self.owner, rid, self.store)
            capacity.release()
            await asyncio.wait_for(capacity.acquire(), 1)
            model.assert_not_called()
        run = self.store.get_run(self.owner, rid)
        self.assertEqual(run['status'], 'failed')
        error = run['payload']['events'][-1]
        self.assertEqual(error['reason'], 'unavailable')
        self.assertEqual(error['job_key'], target['job_key'])
        self.assertNotIn('PRIVATE_MODEL_ERROR', str(error) + ''.join(logs.output))
        self.assertIsNone(self.store.get_thread(self.owner, self.tid)['active_run_id'])
        with self.sessions() as db:
            self.assertEqual(db.query(Resume).count(), 0)

    async def test_saved_resume_and_chat_receipt_commit_together(self):
        job = {'title':'Python 开发', 'job_key':'market:7', 'skills':['SQL']}
        request = {'message':'请针对这个岗位制作简历', 'source_job_key':'market:7'}
        append = self.store.append_message

        def send(*args, **kwargs):
            if args[2] == 'assistant' and interrupt:
                raise RuntimeError('simulated receipt write failure')
            return append(*args, **kwargs)

        for interrupt in (True, False):
            rid = self.store.create_run(self.owner, self.tid, 'market:7', f'receipt-{interrupt}', {'request':request})['id']
            with (patch('database.get_session', self.sessions),
                  patch.object(workflow.career_context, 'get_target', return_value=job),
                  patch.object(workflow.career_deerflow, 'analyze_job', AsyncMock(return_value={})),
                  patch.object(workflow.career_deerflow, 'analyze_profile', AsyncMock(return_value={})),
                  patch.object(workflow.career_deerflow, 'compose_resume', AsyncMock(return_value={'rewrites':[]})),
                  patch.object(workflow.career_deerflow, 'supervise', AsyncMock(return_value={'approved':True})),
                  patch.object(self.store, 'append_message', side_effect=send)):
                await workflow.execute_run(self.owner, rid, self.store)
                await workflow.execute_run(self.owner, rid, self.store)
            run = self.store.get_run(self.owner, rid)
            thread = self.store.get_thread(self.owner, self.tid)
            self.assertIsNone(thread['active_run_id'])
            self.assertEqual(run['status'], 'failed' if interrupt else 'completed')
            with self.sessions() as db:
                self.assertEqual(db.query(Resume).count(), 0 if interrupt else 1)
            events = run['payload']['events']
            self.assertEqual(thread['metadata']['resume_pending'], interrupt)
            if interrupt:
                self.assertFalse(any(e['event'] == 'resume_ready' for e in events))
                continue
            self.store.finish_run(self.owner, rid, 'failed', {'events':[]}, 'too late')
            self.assertEqual(self.store.get_run(self.owner, rid)['status'], 'completed')
            ready = [e for e in events if e['event'] == 'resume_ready']
            self.assertEqual(len(ready), 1)
            self.assertEqual(ready[0]['resume_id'], run['payload']['resume']['resume_id'])
            replies = [m for m in self.store.messages(self.owner, self.tid) if m['role'] == 'assistant']
            self.assertEqual(len(replies), 1)
            self.assertIn(ready[0], replies[0]['metadata']['events'])

    async def test_stop_during_review_wins_over_late_model_result(self):
        from services.career_store import CareerStoreError
        started, release = asyncio.Event(), asyncio.Event()
        async def hold_review(packet):
            started.set()
            await release.wait()
            return {'approved':True}

        job = {'title':'Python 开发', 'job_key':'market:7', 'skills':['SQL']}
        request = {'message':'请针对这个岗位制作简历','source_job_key':'market:7'}
        rid = self.store.create_run(self.owner, self.tid, 'market:7', 'stop-review', {'request':request})['id']
        with (patch('database.get_session', self.sessions),
              patch.object(workflow.career_context, 'get_target', return_value=job),
              patch.object(workflow.career_deerflow, 'analyze_job', AsyncMock(return_value={})),
              patch.object(workflow.career_deerflow, 'analyze_profile', AsyncMock(return_value={})),
              patch.object(workflow.career_deerflow, 'compose_resume', AsyncMock(return_value={'rewrites':[]})),
              patch.object(workflow.career_deerflow, 'supervise', hold_review),
              patch.object(workflow, 'save_resume') as save):
            task = asyncio.create_task(workflow.execute_run(self.owner, rid, self.store))
            await asyncio.wait_for(started.wait(), 3)
            with self.assertRaises(CareerStoreError):
                self.store.cancel_run('jobseeker:2', rid)
            self.assertEqual(self.store.get_run(self.owner, rid)['status'], 'reviewing')
            for _ in range(2):
                self.assertEqual(self.store.cancel_run(self.owner, rid), 'cancelled')
            self.assertIsNone(self.store.get_thread(self.owner, self.tid)['active_run_id'])
            self.assertTrue(self.store.acquire_thread_run(self.owner, self.tid, 'another-run'))
            release.set()
            await asyncio.wait_for(task, 3)
            save.assert_not_called()
        self.assertEqual(self.store.get_thread(self.owner, self.tid)['active_run_id'], 'another-run')
        self.assertEqual(self.store.get_run(self.owner, rid)['status'], 'cancelled')
        messages = self.store.messages(self.owner, self.tid)
        self.assertEqual([m['role'] for m in messages], ['user','assistant'])
        self.assertIn('已停止制作', messages[-1]['content'])
        with patch('database.get_session', self.sessions), self.assertRaises(workflow._StoppedByUser):
            workflow.save_resume(self.owner, rid, {}, job, {}, self.store)

    def test_stop_cannot_erase_a_committed_resume(self):
        job = {'title':'Python 开发', 'job_key':'market:7'}
        rid = self.store.create_run(self.owner, self.tid, 'market:7', 'stop-after-save', {})['id']
        with patch('database.get_session',self.sessions):
            saved = workflow.save_resume(self.owner, rid, resume_gen._local_sections(PROFILE, PARAMS), job, {}, self.store)
        self.assertEqual(self.store.cancel_run(self.owner, rid), 'ready')
        self.assertEqual(self.store.get_run(self.owner, rid)['payload']['resume'], saved)
        self.assertEqual(self.store.messages(self.owner, self.tid), [])
        with self.sessions() as session:
            self.assertEqual(session.query(Resume).count(), 1)

    async def test_explicit_target_selects_cards_before_writing_even_after_a_prior_selection(self):
        for n, (prefix, title) in enumerate([
            ('我想应聘 ', 'Python 数据分析实习生'),
            ('目标岗位：', '郑州 C++ 后端'),
            ('我的求职意向是', '北京 .NET 开发'),
        ]):
            tid = self.store.create_thread(self.owner)['id']
            if n:
                self.store.update_thread(self.owner, tid, {'job_key': 'market:8',
                    'job_snapshot': {'job_key': 'market:8', 'title': '前端工程师'}, 'resume_pending': True})
            message = prefix + title + '，请据此给我制作一份中文简历，不要添加不存在的经历或数字。'
            run = self.store.create_run(self.owner, tid, None, f'target-{n}', {'request': {'message': message}})
            ctx = {'profile': dict(PROFILE, basic={'targetPosition': '前端工程师'}), 'facts': [], 'evidence': []}
            with (patch.object(workflow.career_context, 'load_profile', return_value=ctx),
                  patch.object(workflow.career_context, 'retrieve_jobs', return_value=[]) as search,
                  patch.object(workflow.career_context, 'get_target', return_value=None) as prior,
                  patch.object(workflow.career_context, 'retrieve_graph', return_value=[]) as graph,
                  patch.object(workflow.career_deerflow, 'plan_turn', AsyncMock(return_value={'intent':'create_resume'})) as planner,
                  patch.object(workflow, 'save_resume') as save):
                await workflow.execute_run(self.owner, run['id'], self.store)
            search.assert_called_once_with(title, ctx)
            prior.assert_not_called()
            graph.assert_not_called()
            planner.assert_not_called()
            save.assert_not_called()
            result = self.store.get_run(self.owner, run['id'])
            self.assertEqual(result['status'], 'needs_input')
            event = next(e for e in result['payload']['events'] if e['event'] == 'jobs')
            self.assertEqual(event['query'], title)
            self.assertFalse(event['by_skills'])
            self.assertTrue(event['making'])
            meta = self.store.get_thread(self.owner, tid)['metadata']
            self.assertNotIn('job_key', meta)
            self.assertNotIn('job_snapshot', meta)

    async def test_new_role_and_project_still_extract_evidence_without_reusing_old_job(self):
        self.store.update_thread(self.owner, self.tid, {'job_key':'market:8',
            'job_snapshot': {'job_key':'market:8', 'title':'前端工程师'}, 'resume_pending':True})
        message = '我想应聘 SQL 分析师，我用 SQL 统计借阅次数。请帮我写一份简历。'
        run = self.store.create_run(self.owner, self.tid, None, 'role-and-project', {'request': {'message': message}})
        ctx = {'profile': PROFILE, 'facts': [], 'evidence': []}
        with (patch.object(workflow.career_context, 'load_profile', return_value=ctx),
              patch.object(workflow.career_context, 'get_target', return_value=None) as prior,
              patch.object(workflow.career_context, 'retrieve_jobs', return_value=[{'job_key':'market:9'}]) as search,
              patch.object(workflow.career_context, 'retrieve_graph', return_value=[]),
              patch.object(workflow.career_deerflow, 'plan_turn', AsyncMock(return_value={'query':'前端工程师'})) as planner,
              patch.object(workflow, 'save_resume') as save):
            await workflow.execute_run(self.owner, run['id'], self.store)
        planner.assert_awaited_once()
        self.assertEqual(planner.await_args.args[0], message)
        self.assertIsNone(planner.await_args.args[1]['selected_job_key'])
        prior.assert_not_called()
        search.assert_called_once_with('SQL 分析师', ctx)
        save.assert_not_called()
        self.assertEqual(self.store.get_run(self.owner, run['id'])['status'], 'needs_input')

    async def test_interrupted_switch_cannot_resume_the_previous_target(self):
        for n, request in enumerate([
            {'message': '我想应聘 Java 开发，请帮我写一份简历。'},
            {'message': '查找岗位：Java 开发', 'job_query': 'Java 开发'},
        ]):
            tid = self.store.create_thread(self.owner)['id']
            self.store.update_thread(self.owner, tid, {'job_key':'market:8', 'memory_enabled':False,
                'job_snapshot': {'job_key':'market:8', 'title':'前端工程师'}, 'resume_pending':True})
            run = self.store.create_run(self.owner, tid, None, f'interrupted-{n}', {'request':request})
            with (patch.object(workflow.career_context, 'load_profile', side_effect=TimeoutError),
                  patch.object(workflow, 'save_resume') as save,
                  self.assertLogs(workflow._log, 'WARNING')):
                await workflow.execute_run(self.owner, run['id'], self.store)
            save.assert_not_called()
            self.assertEqual(self.store.get_run(self.owner, run['id'])['status'], 'failed')
            meta = self.store.get_thread(self.owner, tid)['metadata']
            self.assertEqual(meta, {'memory_enabled':False, 'resume_pending':False})
            self.assertFalse(workflow._action('继续', meta, {})[0])

    async def test_no_conversation_or_contact_details_in_search_and_draft_link(self):
        message = '我是学生，邮箱是 student@example.org，想换个方向，请帮我制作简历。'
        for n, query in enumerate([None, ' ', message, ['Java'], 'student@example.org', '郑州 Java']):
            tid = self.store.create_thread(self.owner)['id']
            run = self.store.create_run(self.owner, tid, None, f'no-echo-{n}', {'request': {'message': message}})
            ctx = {'profile': PROFILE, 'facts': [], 'evidence': []}
            plan = {'intent': 'create_resume', 'query': query}
            with (patch.object(workflow.career_context, 'load_profile', return_value=ctx),
                  patch.object(workflow.career_context, 'retrieve_jobs', return_value=[]) as search,
                  patch.object(workflow.career_context, 'retrieve_graph', return_value=[]),
                  patch.object(workflow.career_deerflow, 'plan_turn', AsyncMock(return_value=plan)) as planner,
                  patch.object(workflow, 'save_resume') as save):
                await workflow.execute_run(self.owner, run['id'], self.store)
            planner.assert_awaited_once()
            save.assert_not_called()
            result = self.store.get_run(self.owner, run['id'])
            self.assertEqual(result['status'], 'needs_input')
            event = next(e for e in result['payload']['events'] if e['event'] == 'jobs')
            if query == '郑州 Java':
                search.assert_called_once_with(query, ctx)
                self.assertEqual(event['query'], query)
            else:
                search.assert_not_called()
                self.assertEqual((event['query'], event['jobs']), ('', []))
                self.assertNotIn('没有找到', result['payload']['events'][-1]['answer'])

    async def test_choosing_a_job_is_fast_even_if_the_agent_is_missing(self):
        request = {'message': '根据目标岗位帮我制作一份简历'}
        run = self.store.create_run(self.owner, self.tid, None, 'ui-choice', {'request': request})
        with patch.object(workflow.career_context, 'load_profile', return_value={'profile': PROFILE, 'facts': []}), \
             patch.object(workflow.career_context, 'retrieve_jobs', return_value=[{'job_key': 'market:7'}]), \
             patch.object(workflow.career_context, 'retrieve_graph') as graph, \
             patch.object(workflow.career_deerflow, 'plan_turn') as planner, \
             patch.object(workflow, 'save_resume') as save:
            await workflow.execute_run(self.owner, run['id'], self.store)
        graph.assert_not_called()
        planner.assert_not_called()
        save.assert_not_called()
        result = self.store.get_run(self.owner, run['id'])
        self.assertEqual(result['status'], 'needs_input')
        self.assertTrue(any(e['event'] == 'jobs' for e in result['payload']['events']))


if __name__ == '__main__':
    unittest.main()
