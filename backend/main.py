from dotenv import load_dotenv
load_dotenv()

import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from database import init_db
from auth_guard import APIAuthorizationMiddleware
# 路由模块已迁移到 routers/ 子目录，import 路径需带前缀
from routers.auth import router as auth_router
from routers.jobs import router as jobs_router
from routers.company import router as company_router
from routers.quality_api import router as quality_router
from routers.enterprise import router as enterprise_router
from routers.match_api import router as match_router
from routers.chat_api import router as chat_router
from routers.learning_api import router as learning_router
from routers.admin import router as admin_router
from routers.admin_analytics import router as admin_analytics_router
from routers.resume_center import router as resume_router
from routers.kg import router as kg_router
try:
    from routers.chat import router as kg_chat_router  # 需要 langchain_core,缺失则跳过
except Exception as _e:  # noqa: BLE001
    print(f"[WARN] routers.chat 加载失败(可选): {_e}")
    kg_chat_router = None
from routers.apply_api import router as apply_router
from routers.jobseeker_msg_api import router as jobseeker_msg_router
from routers.trend import router as trend_router
from routers.data_board import router as data_board_router
from routers.collector_observations import router as collector_observations_router
from routers.job_graph_explorer import router as job_graph_explorer_router
from routers.career_assistant import router as career_assistant_router
import os

async def expire_interview_sessions():
    # Clean up abandoned rooms even when traffic stops or the browser crashes.
    from services.interview_audio import expire_rooms
    from services.interview_context import expire_contexts
    while True:
        await asyncio.sleep(60)
        expire_rooms()
        expire_contexts()


@asynccontextmanager
async def lifespan(app: FastAPI):
    if os.getenv('XINGTU_SKIP_DB_INIT', '').lower() not in ('1', 'true'):
        init_db()
    from services.career_deerflow import prewarm_workers
    await asyncio.to_thread(prewarm_workers)
    expiry = asyncio.create_task(expire_interview_sessions())
    try:
        yield
    finally:
        expiry.cancel()
        await asyncio.gather(expiry, return_exceptions=True)

app = FastAPI(title='星图 API', version='1.0.0', lifespan=lifespan)

os.makedirs(os.path.join(os.path.dirname(__file__), 'uploads', 'avatars'), exist_ok=True)
# 只公开头像；简历附件是私有数据，走 /api/auth/resume-file 校验归属后下载
# （整目录挂载会让知道文件名的任何人绕过登录下载他人简历）
app.mount(
    '/uploads/avatars',
    StaticFiles(directory=os.path.join(os.path.dirname(__file__), 'uploads', 'avatars')),
    name='avatars',
)

app.add_middleware(APIAuthorizationMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_credentials=True,
    allow_methods=['*'],
    allow_headers=['*'],
)

app.include_router(auth_router)
app.include_router(jobs_router)
app.include_router(company_router)
app.include_router(quality_router)
app.include_router(enterprise_router)
app.include_router(match_router)
app.include_router(chat_router)
app.include_router(learning_router)
app.include_router(admin_router)
app.include_router(admin_analytics_router)
app.include_router(resume_router)
# ── 岗位图谱 (Neo4j + LangChain) ──
app.include_router(kg_router)
if kg_chat_router is not None:
    app.include_router(kg_chat_router)
# ── 管理员人工审核（AI 生成内容 review gate） ──
from routers.review import router as review_router
app.include_router(review_router)
# ── 投递 + 求职者消息（通信闭环） ──
app.include_router(apply_router)
app.include_router(jobseeker_msg_router)
# ── 趋势洞察(Neo4j + AI 新岗位/能力 diff) ──
app.include_router(trend_router)
app.include_router(data_board_router)
app.include_router(collector_observations_router)
app.include_router(job_graph_explorer_router)
app.include_router(career_assistant_router)
from routers.classification_review import router as classification_review_router
app.include_router(classification_review_router)

from routers.interview import router as interview_router
app.include_router(interview_router)

@app.get('/api/health')
def health():
    return {'status': 'ok', 'service': 'xingtu-api'}


if __name__ == '__main__':
    import uvicorn
    port = int(os.getenv('BACKEND_PORT', 8000))
    uvicorn.run('main:app', host='0.0.0.0', port=port, reload=True)
