"""Exercise graph reads through ASGI with controlled synchronous drivers."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import threading
import time
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI

import database
from routers import kg


class GraphReads(unittest.IsolatedAsyncioTestCase):
    async def test_sync_graph_queries_run_outside_the_event_loop(self):
        app = FastAPI()
        app.include_router(kg.router)
        loop_thread = threading.get_ident()
        calls = []

        def read(*args):
            calls.append(threading.get_ident())
            return []

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://local') as client:
            for path, handler in [('jobs', 'get_jobs'), ('jobs/12/changes', 'get_job_changes'),
                                  ('snapshot/timeline', 'get_timeline_anchors'),
                                  ('skills/SQL/co-occurring', 'get_co_occurring')]:
                with patch.object(kg.kg_service, handler, read):
                    response = await client.get('/api/kg/' + path)
                    self.assertEqual(response.json()['data'], [])
        self.assertEqual(len(calls), 4)
        self.assertNotIn(loop_thread, calls)

    async def test_snapshot_reads_share_one_budget_and_preserve_response(self):
        app = FastAPI()
        app.include_router(kg.router)
        loop_thread = threading.get_ident()
        calls = []
        from services.job_agent import tools
        active = 0
        peak = 0
        lock = threading.Lock()

        def read(*args):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
                calls.append(threading.get_ident())
            time.sleep(.03)
            with lock:
                active -= 1
            return [{'id': 1}]

        with patch.object(kg.kg_service, 'semantic_search_jobs', read), \
             patch.object(kg.kg_service, 'get_snapshot_at', read):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://local') as client:
                results = await asyncio.gather(
                    client.post('/api/kg/semantic-search', json={'query': 'SQL'}),
                    client.get('/api/kg/snapshot/at?date=2026-08-01'),
                    tools.snapshot_at({'date': '2026-08-01'}),
                    tools.semantic_search({'query': 'SQL'}),
                )
        self.assertEqual([r.json()['data'] for r in results[:2]] + results[2:], [[{'id': 1}]] * 4)
        self.assertEqual(peak, 1)
        self.assertNotIn(loop_thread, calls)

    async def test_no_vectors_no_provider_no_duplicate_scan_no_future_fallback(self):
        app = FastAPI()
        app.include_router(kg.router)
        rows = [{'job_id_ref': 1, 'source_job_id': 1, 'title': 'Python', 'source': 'test',
                 'captured_at': '2026-05-01T10:00:00Z'}]
        with patch.object(kg.kg_service, '_latest_snapshot_rows', return_value=rows) as read, \
             patch.object(kg.kg_service, 'get_openai_embeddings') as embed, \
             patch.object(kg.kg_service, 'search_job_catalog', return_value=[{'id': 2}]) as catalog:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://local') as client:
                for query, as_of, expected in [('Python', '2026-06-01', [1]), ('SQL', '2026-06-01', []),
                                                ('SQL', None, [2])]:
                    r = await client.post('/api/kg/semantic-search', json={'query': query, 'as_of': as_of})
                    self.assertEqual([item['id'] for item in r.json()['data']], expected)
            self.assertEqual(read.call_count, 3)
            catalog.assert_called_once()
            embed.assert_not_called()

    async def test_personal_reads_share_identity_with_the_personal_graph(self):
        app = FastAPI()
        app.include_router(kg.router)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://local') as client:
            for path, method in [('recommend?limit=5', 'get_personal_recommend'),
                                 ('gap?job_id=5', 'get_gap_analysis')]:
                uri = '/api/kg/personal/' + path
                with patch.object(kg.kg_service, method, return_value=[]) as read:
                    self.assertEqual((await client.get(uri)).status_code, 401)
                    staff = {'Authorization': 'Bearer ' + database.create_token(32, 'enterprise')}
                    self.assertEqual((await client.get(uri, headers=staff)).status_code, 403)
                    read.assert_not_called()
                    actor = {'Authorization': 'Bearer ' + database.create_token(32, 'jobseeker')}
                    self.assertEqual((await client.get(uri, headers=actor)).status_code, 200)
                    read.assert_called_once_with(32, 5)

    def test_cold_graph_driver_is_reused(self):
        start = threading.Barrier(6, timeout=3)
        def read(_):
            start.wait()
            return database.get_neo4j_driver()

        def new_driver(*args, **kwargs):
            time.sleep(.03)
            return object()

        with patch.object(database, '_NEO4J_DRIVER', None), \
             patch.object(database, 'get_neo4j_uri', return_value='bolt://localhost'), \
             patch.object(database, 'get_neo4j_auth', return_value=('test', 'test')), \
             patch('neo4j.GraphDatabase.driver', side_effect=new_driver) as factory:
            with ThreadPoolExecutor(6) as workers:
                handles = list(workers.map(read, range(6)))
            self.assertEqual(factory.call_count, 1)
            self.assertTrue(all(d is handles[0] for d in handles))
