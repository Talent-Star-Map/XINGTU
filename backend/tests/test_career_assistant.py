"""Meaningful offline contract tests; no real credentials, database, GitHub, or LLM."""
import os
import sys
import json
import tempfile
import unittest
import asyncio
from pathlib import Path
from unittest.mock import patch, AsyncMock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
os.environ['DATABASE_URL']='sqlite://'
os.environ['JWT_SECRET']='career-offline-only-secret-longer-than-32-characters'
from sqlalchemy import create_engine,text
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.dialects.mysql import LONGTEXT,TINYINT
from sqlalchemy.orm import sessionmaker
from services.career_schema import metadata
from services.career_store import CareerStore,CareerStoreError
from services.career_review import apply_rewrites,validated_facts
from services.career_github import repository_parts

@compiles(LONGTEXT,'sqlite')
def sqlite_longtext(*args,**kwargs):return 'TEXT'
@compiles(TINYINT,'sqlite')
def sqlite_tinyint(*args,**kwargs):return 'INTEGER'


class WorkerDispatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        import queue
        import threading
        from unittest.mock import Mock
        from services import career_deerflow as sdk, llm

        self.sdk = sdk
        self.cold = Mock(ready=threading.Event(), results=queue.Queue(), calls=0, python='offline')
        self.warm = Mock(ready=threading.Event(), results=queue.Queue(), calls=0, python='offline')
        self.warm.ready.set()
        self.pool = [self.cold, self.warm]
        self.enterContext(patch.multiple(sdk, _workers=self.pool, _pool_size=2,
                                        sdk_python=lambda: 'offline', _model_capacity=asyncio.Semaphore(2)))
        self.enterContext(patch.multiple(llm, is_global_enabled=lambda: True, is_mock_mode=lambda: False,
                                        _get_api_key=lambda *_: 'offline', _get_base_url=lambda *_: '',
                                        _get_model=lambda *_: 'offline'))
        self.worker_type = sdk._SDKWorker
        self.launch = self.enterContext(patch.object(sdk, '_SDKWorker'))

    def test_rotation_uses_first_available_then_returns_to_fifo(self):
        import threading
        import time
        from concurrent.futures import ThreadPoolExecutor

        stop = threading.Event()
        deadline = time.monotonic() + 3
        def borrow():
            return self.sdk._borrow_worker('offline', stop, deadline)

        self.assertIs(borrow(), self.warm)
        waiting = threading.Event()
        with (ThreadPoolExecutor(max_workers=1) as executor,
              patch.object(self.cold.results, 'empty', side_effect=lambda: waiting.set() or True)):
            other = executor.submit(borrow)
            self.assertTrue(waiting.wait(1))
            self.assertFalse(other.done())
            self.sdk._release_worker(self.warm)
            self.assertIs(other.result(timeout=1), self.warm)
        self.cold.ready.set()
        self.sdk._release_worker(self.warm)
        self.assertIs(borrow(), self.cold)
        self.assertIs(borrow(), self.warm)
        self.launch.assert_not_called()

    async def test_cancel_during_import_never_writes_to_worker(self):
        import threading

        self.pool.remove(self.warm)
        waiting = threading.Event()
        with patch.object(self.cold.results, 'empty', side_effect=lambda: waiting.set() or True):
            turn = asyncio.create_task(self.sdk.ask_agent('resume', {'message': 'draft'}))
            self.assertTrue(await asyncio.to_thread(waiting.wait, 1))
            turn.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await turn
            # Both slots are available once the cancelled waiter leaves the pool.
            for _ in range(2):
                await asyncio.wait_for(self.sdk._model_capacity.acquire(), 1)
        self.assertEqual(self.pool, [self.cold])
        self.cold.process.stdin.write.assert_not_called()
        self.launch.assert_not_called()

    def test_startup_failure_returns_capacity_without_transmitting_data(self):
        self.pool.remove(self.warm)
        self.cold.results.put(None)
        with self.assertRaises(self.sdk.CareerAIUnavailable):
            self.sdk._run_domain('resume', {})
        self.assertEqual(self.sdk._pool_size, 1)
        self.assertEqual(self.pool, [])
        self.cold.close.assert_called_once()
        self.cold.process.stdin.write.assert_not_called()

    def test_single_complete_model_object_with_optional_bom_or_fence(self):
        for reply in ('{"approved": true}', '\ufeff{"approved": true}', '```JSON\n{"approved": true}\n```',
                      '```json\n{"approved": true}\n```', '```\n{"approved": true}\n```'):
            with self.subTest(reply=reply):
                self.assertEqual(self.sdk._decode_reply(reply), {'approved': True})
        for reply in ('', '[]', 'null', 'prefix {"approved": true}', '{"approved": true} suffix',
                      '```json\n{"approved": true}', '{"approved": true}{}', '{"approved":',
                      '{"approved": false, "approved": true}', '{"approved":NaN}'):
            with self.subTest(reply=reply), self.assertRaises(self.sdk.CareerAIUnavailable):
                self.sdk._decode_reply(reply)

    async def test_worker_diagnostics_are_bounded_and_do_not_log_free_text(self):
        for cause, expected in [('rate_limit', 'rate_limit'), ('PRIVATE_TEXT', 'unavailable'),
                                (['unexpected'], 'unavailable')]:
            self.warm.results.put(json.dumps({'error': 'PRIVATE_ERROR', 'cause': cause, 'attempts': 2}))
            with self.assertLogs(self.sdk._log, 'WARNING') as logs:
                with self.assertRaises(self.sdk.CareerAIUnavailable) as error:
                    await self.sdk.supervise({'draft': 'PRIVATE_DRAFT'})
            record = ''.join(logs.output)
            self.assertIn('cause=' + expected, record)
            self.assertIn('attempts=2', record)
            self.assertIn('queue_ms=', record)
            self.assertIn('elapsed_ms=', record)
            self.assertNotIn('PRIVATE', record + str(error.exception))
            self.assertIn(self.warm, self.pool)

    async def test_timeout_packet_keeps_worker_ready_for_next_turn(self):
        self.warm.results.put('{"error":"timeout","timeout":true,"attempts":1}')
        with self.assertLogs(self.sdk._log, 'WARNING') as logs:
            with self.assertRaises(asyncio.TimeoutError):
                await self.sdk.supervise({})
        self.assertIn('cause=timeout', ''.join(logs.output))
        self.warm.results.put('{"data":{"approved":true}}')
        self.assertEqual(await self.sdk.supervise({}), {'approved':True})
        self.warm.close.assert_not_called()

    async def test_failed_pair_does_not_send_waiting_analysis_when_slot_is_released(self):
        capacity = asyncio.Semaphore(1)
        self.warm.results.put('{"error":true,"cause":"auth","attempts":1}')
        self.warm.results.put('{"data":{"approved":true}}')
        with (patch.object(self.sdk, '_model_capacity', capacity),
              self.assertLogs(self.sdk._log, 'WARNING')):
            with self.assertRaises(self.sdk.CareerAIUnavailable) as error:
                await self.sdk.analyze_for_resume({}, {})
            self.assertEqual(error.exception.cause, 'auth')
            self.warm.process.stdin.write.assert_called_once()
            # The failure signal belongs to this pair only.
            self.assertEqual(await asyncio.wait_for(self.sdk.supervise({}), 2), {'approved': True})

    def test_failed_replacement_cannot_drop_completed_answer_or_leak_slot(self):
        self.warm.calls = self.sdk._WORKER_CALL_LIMIT - 1
        self.warm.results.put('{"data":{"approved":true}}')
        self.launch.side_effect = OSError('not available')
        with self.assertLogs(self.sdk._log, 'WARNING'):
            self.assertEqual(self.sdk._run_domain('review', {}), {'approved': True})
        self.assertEqual(self.sdk._pool_size, 1)
        self.assertEqual(self.pool, [self.cold])
        self.warm.close.assert_called_once()

    def test_readiness_is_not_a_reply_or_a_live_signal_after_exit(self):
        import queue
        import threading
        from types import SimpleNamespace
        worker = self.worker_type.__new__(self.worker_type)
        worker.results = queue.Queue()
        worker.ready = threading.Event()

        def lines():
            yield 'XINGTU_CAREER_READY\n'
            self.assertTrue(worker.ready.is_set())
            self.assertTrue(worker.results.empty())
            yield 'XINGTU_CAREER_RESULT:{"data":{}}\n'

        worker.process = SimpleNamespace(stdout=lines())
        worker._read()
        self.assertFalse(worker.ready.is_set())
        self.assertEqual(json.loads(worker.results.get_nowait()), {'data': {}})
        self.assertIsNone(worker.results.get_nowait())


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.engine=create_engine('sqlite://')
        metadata.create_all(self.engine)
        with self.engine.begin() as conn:
            conn.execute(text('CREATE TABLE resumes (id INTEGER PRIMARY KEY, user_id INTEGER)'))
        self.store=CareerStore(sessionmaker(bind=self.engine))
        self.thread=self.store.create_thread('jobseeker:1')['id']
    def tearDown(self):self.engine.dispose()
    def test_cross_user_reads_and_mutations_are_rejected(self):
        for fn,args in [(self.store.get_thread,('jobseeker:2',self.thread)),
                        (self.store.messages,('jobseeker:2',self.thread)),
                        (self.store.append_message,('jobseeker:2',self.thread,'user','hello')),
                        (self.store.delete_thread,('jobseeker:2',self.thread))]:
            with self.assertRaises(CareerStoreError):fn(*args)
    def test_idempotency_and_parallel_thread_lock(self):
        run=self.store.create_run('jobseeker:1',self.thread,'market:2','request-one')
        duplicate=self.store.create_run('jobseeker:1',self.thread,'market:2','request-one')
        self.assertEqual(run['id'],duplicate['id']);self.assertFalse(duplicate['created'])
        self.assertTrue(self.store.claim_run('jobseeker:1',run['id']))
        self.assertFalse(self.store.claim_run('jobseeker:1',run['id']))
        self.assertTrue(self.store.acquire_thread_run('jobseeker:1',self.thread,run['id']))
        self.assertFalse(self.store.acquire_thread_run('jobseeker:1',self.thread,'another'))
        self.store.release_thread_run('jobseeker:1',self.thread,'another')
        self.assertFalse(self.store.acquire_thread_run('jobseeker:1',self.thread,'another'))
        self.store.release_thread_run('jobseeker:1',self.thread,run['id'])
        self.assertTrue(self.store.acquire_thread_run('jobseeker:1',self.thread,'another'))
        with self.assertRaises(CareerStoreError):self.store.create_run('jobseeker:1',self.thread,'market:3','request-one')
    def test_memory_conflict_requires_explicit_resolution(self):
        a=self.store.upsert_fact('jobseeker:1','preference','城市','郑州',{'type':'user_message','thread_id':self.thread}, {'quote':'想去郑州'},False)
        self.assertFalse(a['confirmed'])
        b=self.store.upsert_fact('jobseeker:1','preference','城市','上海',{'type':'user_message','thread_id':'other'}, {'quote':'想去上海'},False)
        self.assertEqual(b['status'],'conflict')
        with self.assertRaises(CareerStoreError):self.store.confirm_fact('jobseeker:2',b['id'])
        self.store.confirm_fact('jobseeker:1',b['id'])
        self.assertEqual([f['value'] for f in self.store.list_facts('jobseeker:1')],['上海'])
        with self.assertRaises(CareerStoreError):self.store.upsert_fact('jobseeker:1','skill','Java','Java',{'type':'assistant'}, {'quote':'Java'})
    def test_deleting_thread_retracts_derived_memory(self):
        self.store.upsert_fact('jobseeker:1','skill','Python','Python',{'type':'user_message','thread_id':self.thread},{'quote':'Python'})
        self.store.delete_thread('jobseeker:1',self.thread)
        self.assertEqual(self.store.list_facts('jobseeker:1'),[])
    def test_forgetting_and_refreshing_source_does_not_revive_it(self):
        args=('jobseeker:1','skill','Python','Python',{'type':'resume','attachment':'1_file.json'},{'quote':'Python'})
        fact=self.store.upsert_fact(*args)
        self.store.confirm_fact('jobseeker:1',fact['id'])
        self.assertEqual(self.store.upsert_fact(*args)['status'],'active')
        self.store.delete_fact('jobseeker:1',fact['id'])
        self.assertEqual(self.store.upsert_fact(*args)['status'],'retracted')
        self.assertEqual(self.store.list_facts('jobseeker:1'),[])


class EvidenceTests(unittest.TestCase):
    def test_assistant_graph_uses_bounded_direct_relations(self):
        from services.career_context import retrieve_graph
        from services import kg_service
        with patch('services.job_graph_explorer.current_dataset',return_value=None), \
             patch.object(kg_service,'semantic_search_jobs',return_value=[{'id':7}]), \
             patch.object(kg_service,'get_job_detail',return_value={'id':7,'title':'Python'}), \
             patch.object(kg_service,'get_job_neighbors') as visual, \
             patch.object(kg_service,'_query',return_value=[{'name':'Python','relationship':'REQUIRES'}]) as query:
            result=retrieve_graph('Python')
        visual.assert_not_called()
        self.assertIn('LIMIT 12',query.call_args.args[0])
        self.assertNotIn('UNWIND',query.call_args.args[0])
        self.assertEqual(result[1]['data'][0]['name'],'Python')

    def test_active_graph_is_scoped_to_role_aggregates_and_does_not_send_private_text(self):
        from services import job_graph_explorer as graph, kg_service
        from services.career_context import retrieve_graph
        current = {'id': 'current', 'updated': '2026-01-01'}
        data = {'role': '数据分析与BI', 'samples': 9, 'full': 3,
                'skills': [{'name': 'SQL', 'body_count': 2, 'tag_count': 5}]}
        with patch.object(graph, 'current_dataset', return_value=current), \
             patch.object(graph, 'query', return_value=[data]) as read, \
             patch.object(kg_service, 'semantic_search_jobs') as legacy:
            result = retrieve_graph('我的邮箱是 abc@example.org，想做数据分析，要学 SQL 吗')
            self.assertEqual(read.call_args.kwargs['dataset'], 'current')
            self.assertEqual(read.call_args.kwargs['roles'], ['数据分析与BI'])
            self.assertIn('SQL', read.call_args.kwargs['skills'])
            self.assertNotIn('example.org', str(read.call_args))
            self.assertEqual(result[0]['scope'], 'role_group_aggregate')
            self.assertEqual(result[0]['data'], data)
            self.assertNotIn('job_key', result[0])
            read.return_value = []
            self.assertEqual(retrieve_graph('数据分析'), [])
            self.assertEqual(retrieve_graph('我最近有些焦虑'), [])
            self.assertEqual(read.call_count, 2)
            legacy.assert_not_called()

    def test_graph_terms_distinguish_skills_from_job_seeker_requests(self):
        from services.job_graph_explorer import _graph_terms as terms
        for text in ('能推荐几个岗位吗', 'AI帮我做简历', 'CV 怎样写', '请修改我的CV', 'trust'):
            self.assertEqual(terms(text), ([], []), text)
        self.assertEqual(terms('JavaScript 需要哪些技能'), (['Web前端开发'], ['JavaScript']))
        self.assertEqual(terms('js 与 Java')[1], ['JavaScript', 'Java'])
        self.assertEqual(terms('大模型评测')[0], ['AI数据与标注'])
        self.assertIn('推荐系统', terms('推荐系统')[1])
        self.assertEqual(terms('C++、C# 和 K8s')[1], ['C++', 'C#', 'Kubernetes'])

    def test_search_and_selection_use_only_live_recruitment_rows(self):
        from database import CrawledJob
        from services import job_market
        from services.career_context import retrieve_jobs, get_target
        from services.public_snapshot import PublicSnapshot
        engine = create_engine('sqlite://')
        self.addCleanup(engine.dispose)
        CrawledJob.__table__.create(engine)
        sessions = sessionmaker(bind=engine)
        with sessions.begin() as s:
            s.add_all([
                CrawledJob(id=1, title='JavaScript开发', skill_tags=['JavaScript'], city='北京'),
                CrawledJob(id=2, title='Java后端开发', skill_tags=['Java', 'SQL'], city='郑州',
                           job_description='服务端开发', source_url='https://example.org/posting/2'),
                CrawledJob(id=3, title='Java开发', skill_tags=['Java'], source='ai_discovered'),
                CrawledJob(id=4, title='Java开发', skill_tags=['Java'], data_type=2),
                CrawledJob(id=5, title='C++开发', skill_tags=['C++'], city='北京'),
                CrawledJob(id=6, title='SQL分析师', skill_tags=[], city='北京'),
                CrawledJob(id=207, title='开发', skill_tags=['Python 3.11'], city='北京'),
                *(CrawledJob(id=i, title='开发', skill_tags=['Python 2.7'], city='郑州') for i in range(8, 114)),
            ])
        with patch('database.get_session', sessions), patch.object(job_market, '_index', PublicSnapshot(30)):
            def search(term, city=''):
                return retrieve_jobs(term, {'profile': {'skills': ['SQL', 'JavaScript'], 'target_city': city}})

            def ids(term, city=''):
                return [j['id'] for j in search(term, city)]

            self.assertEqual(ids('Java'), [2])
            self.assertEqual(ids('Java后端'), [2])
            self.assertEqual(ids('JS'), [1])
            self.assertEqual(ids('C'), [])
            self.assertEqual(ids('c++'), [5])
            self.assertEqual(ids('SQL'), ids('sql'))
            self.assertEqual(ids('sql', '郑州市'), [2])
            self.assertEqual(ids('郑州市 Java', '北京'), [2])
            self.assertEqual(ids('北京JS', '郑州市'), [1])
            self.assertEqual(ids('Java 北京', '郑州市'), [])
            self.assertEqual(ids('Python 3'), [207])
            self.assertEqual(ids('Python3.1'), [])
            self.assertEqual(ids('Python3.11'), [207])
            self.assertEqual(ids('', '郑州'), [2])
            self.assertEqual(ids('%'), [])
            self.assertNotIn('description', search('Java')[0])
            self.assertEqual(get_target('market:2')['description'], '服务端开发')
            for key in ['market:3', 'market:4', 'role:1']:
                with self.assertRaises(ValueError):
                    get_target(key)
            with sessions.begin() as s:
                s.get(CrawledJob, 2).source = 'ai_discovered'
                js = s.get(CrawledJob, 1)
                js.title, js.skill_tags = '运营', []
            self.assertEqual(ids('SQL'), [6])
            self.assertEqual(ids('JavaScript'), [])
            self.assertEqual(ids(''), [])

    def test_forged_quote_and_wish_cannot_be_auto_confirmed(self):
        self.assertEqual(validated_facts([{'kind':'skill','value':'Java','quote':'我会Java'}],'我想学Java'),[])
    def test_fact_guard_blocks_new_metrics_and_identity(self):
        base={'projects':{'items':[{'description':'查询耗时800ms','highlights':[]}]},'personal_info':{'fullName':'张三'}}
        evidence=[{'id':'account','type':'user_entered','text':'查询耗时800ms'}]
        proposal={'rewrites':[{'path':'projects.items.0.description','text':'查询耗时80ms','source_ids':['account']},
                              {'path':'personal_info.fullName','text':'李四','source_ids':['account']}]}
        result,_,issues=apply_rewrites(base,proposal,evidence)
        self.assertEqual(result,base);self.assertEqual(len(issues),2)
    def test_unconfirmed_repo_does_not_become_personal_achievement(self):
        base={'projects':{'items':[{'description':'已有项目'}]}}
        result,_,issues=apply_rewrites(base,{'rewrites':[{'path':'projects.items.0.description','text':'我实现了缓存','source_ids':['github:1']}]},
                                      [{'id':'github:1','type':'github','text':'仓库实现了缓存'}])
        self.assertTrue(issues);self.assertEqual(result,base)
    def test_github_url_cannot_address_internal_or_arbitrary_hosts(self):
        self.assertEqual(repository_parts('https://github.com/team/project.git'),('team','project'))
        for url in ['http://github.com/a/b','https://127.0.0.1/a/b','https://github.com@evil.test/a/b','https://github.com/a/../secret','https://github.com/a/b?token=secret']:
            with self.assertRaises(ValueError):repository_parts(url)


class WorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def test_api_requires_jobseeker_and_scopes_owner_from_identity(self):
        import httpx
        from fastapi import FastAPI
        from auth_guard import require_user
        from routers import career_assistant as api
        app=FastAPI();app.include_router(api.router)
        transport=httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport,base_url='http://test') as client:
            self.assertEqual((await client.get('/api/career-assistant/threads')).status_code,401)
            app.dependency_overrides[require_user]=lambda:{'user_id':2,'role':'enterprise'}
            self.assertEqual((await client.get('/api/career-assistant/threads')).status_code,403)
            app.dependency_overrides[require_user]=lambda:{'user_id':7,'role':'jobseeker'}
            with patch.object(api,'call',return_value=[]) as call:
                response=await client.get('/api/career-assistant/threads?user_id=99')
                self.assertEqual(response.status_code,200)
                call.assert_called_once_with('list_threads','jobseeker:7')

    async def test_resume_review_rechecks_the_pending_job_before_writing(self):
        from services import career_workflow as workflow
        from sqlalchemy.pool import StaticPool
        engine = create_engine('sqlite://', poolclass=StaticPool, connect_args={'check_same_thread': False})
        self.addCleanup(engine.dispose)
        metadata.create_all(engine)
        store = CareerStore(sessionmaker(bind=engine))
        owner = 'jobseeker:1'
        old = {'job_key': 'market:2', 'title': 'Java开发'}
        for i, fresh in enumerate([None, {**old, 'title': '其他岗位', 'description': '新职责'}]):
            tid = store.create_thread(owner)['id']
            store.update_thread(owner, tid, {'job_key': 'market:2', 'job_snapshot': old, 'resume_pending': True})
            run = store.create_run(owner, tid, '', f'changed-{i}', {'request': {'message': '继续'}})
            with patch.object(workflow.career_context, 'load_profile', return_value={'profile': {'basic': {}}, 'facts': []}), \
                 patch.object(workflow.career_context, 'get_target', side_effect=[fresh or ValueError()]) as read, \
                 patch.object(workflow, 'save_resume') as save:
                await workflow.execute_run(owner, run['id'], store)
            read.assert_called_once_with('market:2')
            save.assert_not_called()
            state = store.get_run(owner, run['id'])
            self.assertEqual(state['status'], 'needs_input')
            job_event = next(x for x in state['payload']['events'] if x['event'] == 'jobs')
            self.assertEqual(len(job_event['jobs']), i)
            self.assertNotIn('新职责', str(job_event))
            self.assertEqual(job_event['changed'], ['岗位名称', '岗位描述'] if fresh else [])
            self.assertNotIn('job_snapshot', store.get_thread(owner, tid)['metadata'])

    async def test_material_errors_stop_before_reasoning_and_identify_the_next_step(self):
        from contextlib import ExitStack
        from services import career_workflow as workflow, chat_materials
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            engine = create_engine('sqlite:///' + str(Path(directory) / 'test.sqlite'),
                                   connect_args={'check_same_thread': False})
            stack.callback(engine.dispose)
            metadata.create_all(engine)
            store = CareerStore(sessionmaker(bind=engine))
            owner = 'jobseeker:1'
            tid = store.create_thread(owner)['id']
            for failure, step in [('attachment', 'load_materials'), ('image', 'material_context')]:
                run = store.create_run(owner, tid, '', 'test-' + failure)
                request = {'message': '分析我的经历', 'attachment_ids': ['a' * 32]}
                store.update_run(owner, run['id'], 'pending', {'request': request})
                with patch.object(workflow.career_context, 'load_profile', return_value={'evidence': []}), \
                     patch.object(workflow.career_context, 'retrieve_graph', return_value=[]), \
                     patch.object(chat_materials, 'load_materials', return_value=[{'kind': 'image'}]), \
                     patch.object(chat_materials, step, side_effect=chat_materials.MaterialError('private details')):
                    await workflow.execute_run(owner, run['id'], store)
                result = store.get_run(owner, run['id'])
                self.assertEqual(result['status'], 'failed')
                error = result['payload']['events'][-1]
                self.assertEqual((error['event'], error['reason']), ('error', failure))
                self.assertNotIn('private details', str(error))

    async def test_repository_network_failure_is_recoverable(self):
        import httpx
        from services.career_github import inspect_repository
        with patch('services.career_github.httpx.AsyncClient.get',AsyncMock(side_effect=httpx.ConnectError('unavailable'))):
            with self.assertRaisesRegex(ValueError,'跳过'):
                await inspect_repository('https://github.com/team/project')

    async def test_runtime_agents_overlap_and_supervisor_blocks_save(self):
        from services import career_workflow as workflow
        temp=tempfile.TemporaryDirectory()
        engine=create_engine('sqlite:///'+str(Path(temp.name)/'test.sqlite'),connect_args={'check_same_thread':False})
        metadata.create_all(engine)
        store=CareerStore(sessionmaker(bind=engine))
        owner='jobseeker:1';tid=store.create_thread(owner)['id']
        run=store.create_run(owner,tid,'market:7','test-request')
        store.update_run(owner,run['id'],'pending',{'request':{'message':'帮我做一份简历','source_job_key':'market:7'}})
        context={'profile':{'basic':{'fullName':'张三','years':None,'bio':''},'skills':['Python'],'projects':[],'work':[],'education':[],'has_any':True},
                 'evidence':[{'id':'account','type':'user_entered','text':'Python 张三'}],'facts':[]}
        target={'job_key':'market:7','title':'Python开发','description':'使用Python','skills':['Python']}
        started=[];ready=asyncio.Event()
        async def branch(label):
            started.append(label)
            if len(started)==2:ready.set()
            await asyncio.wait_for(ready.wait(),.5)
            return {'questions':[],'requirements':[]}
        async def personal(_, *, stop):return await branch('profile')
        async def job(_, *, stop):return await branch('job')
        with patch.object(workflow.career_context,'load_profile',return_value=context),patch.object(workflow.career_context,'retrieve_graph',return_value=[]),\
             patch.object(workflow.career_context,'get_target',return_value=target),\
             patch.object(workflow.career_deerflow,'plan_turn',AsyncMock(return_value={'intent':'create_resume','facts':[]})),\
             patch.object(workflow.career_deerflow,'analyze_profile',personal),\
             patch.object(workflow.career_deerflow,'analyze_job',job),\
             patch.object(workflow.career_deerflow,'compose_resume',AsyncMock(return_value={'rewrites':[],'questions':[]})),\
             patch.object(workflow.career_deerflow,'supervise',AsyncMock(return_value={'approved':False,'questions':['请确认职责']})),\
             patch.object(workflow,'save_resume') as save:
            await workflow.execute_run(owner,run['id'],store)
        self.assertEqual(set(started),{'profile','job'});save.assert_not_called()
        self.assertEqual(store.get_run(owner,run['id'])['status'],'needs_input')
        self.assertIsNone(store.get_thread(owner,tid)['active_run_id'])
        engine.dispose();temp.cleanup()

    async def test_approved_resume_transaction_and_repeated_save(self):
        from services.career_workflow import save_resume
        from database import Resume,ResumeSection
        from services.career_context import load_profile
        from database import Jobseeker,Base
        from services.career_review import apply_rewrites
        engine=create_engine('sqlite://')
        metadata.create_all(engine)
        for table in (Jobseeker.__table__,Resume.__table__,ResumeSection.__table__):table.create(engine)
        with engine.begin() as conn:conn.execute(text('CREATE TABLE user_skills (id INTEGER, user_id INTEGER,skill_name TEXT,mastered INTEGER,job_id INTEGER)'))
        factory=sessionmaker(bind=engine);store=CareerStore(factory)
        s=factory();s.add(Jobseeker(id=1,password='unused',real_name='张三',skills='Python',school='示例大学',education='本科'));s.commit();s.close()
        owner='jobseeker:1';thread=store.create_thread(owner)['id']
        run=store.create_run(owner,thread,'market:7','save-once')
        sections={'personal_info':{'fullName':'张三','jobTitle':'Python开发'},'skills':{'categories':[{'name':'编程','skills':['Python']}]},
                  'projects':{'items':[]},'work_experience':{'items':[]},'education':{'items':[]},'summary':{'text':''}}
        job={'job_key':'market:7','title':'Python开发','company':'示例公司','description':'Python开发','skills':['Python']}
        with patch('database.get_session',factory):
            result=save_resume(owner,run['id'],sections,job,{},store)
            again=save_resume(owner,run['id'],sections,job,{},store)
            context=load_profile(1,store)
        self.assertEqual(result['resume_id'],again['resume_id'])
        self.assertIn('resumeId=',result['url'])
        self.assertIsNone(context['profile']['source_resume']['id'])
        self.assertEqual(store.recover_run(owner,run['id']),'completed')
        recovered=store.get_run(owner,run['id'])
        self.assertEqual(recovered['payload']['events'][0]['event'],'resume_ready')
        s=factory();self.assertEqual(s.query(Resume).count(),1);s.close();engine.dispose()


if __name__=='__main__':unittest.main()
