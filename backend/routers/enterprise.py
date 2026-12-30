"""企业招聘管理、候选匹配和沟通。"""
from fastapi import APIRouter, Query, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from hashlib import sha256
from typing import Optional
from sqlalchemy import func, text
import bisect
import json

from auth_guard import require_enterprise, require_admin
from services.enterprise_verification import VerificationSubmission, submit, require_approved_enterprise, lock_enterprise
from database import get_session, CrawledJob, Job, Jobseeker, MatchRecord, Message, JobPublication, JobSaveReceipt
from services.conversations import ReadWindow, history, inbox, mark_incoming, unread_count
from services.posting_evidence import comparable_pay, recruitment_filter
from database import get_neo4j_driver
from services import candidate_pool, direct_jobs
from services.deerflow_compare import Comparison, run_deep_compare
# 库里存的是 UTC，返回前统一转北京时间（time_util.fmt）
from time_util import fmt
# services 模块已迁移到 services/ 子目录
from services.match_engine import (
    run_match_batch,
    calibrate_weights_from_feedback,
    get_active_weights,
    WEIGHTS,
    has_skill_overlap, split_skills,
)

router = APIRouter(prefix='/api/enterprise', tags=['enterprise'])


@router.post('/verification')
def submit_verification(req: VerificationSubmission, ent: dict = Depends(require_enterprise)):
    with get_session() as session:
        return {'success': True, 'data': submit(session, ent['user_id'], req.credit_code)}


def _err(code: str, message: str, details=None):
    """统一错误响应格式: {success:false, error:{code, message, details}}"""
    return {'success': False, 'error': {'code': code, 'message': message, 'details': details or {}}}


def _own_job(session, job_id: int, eid: int, *, lock=False) -> Job:
    """取本企业岗位：别人的岗位一律按不存在处理，避免枚举"""
    query = session.query(Job).filter(Job.id == job_id, Job.enterprise_id == eid, Job.managed())
    job = (query.with_for_update() if lock else query).first()
    if not job:
        raise HTTPException(404, f'岗位不存在: id={job_id}')
    return job


def _own_record(session, match_record_id: int, eid: int) -> MatchRecord:
    """取本企业岗位下的会话记录"""
    mr = (session.query(MatchRecord)
          .join(Job, MatchRecord.job_id == Job.id)
          .filter(MatchRecord.id == match_record_id, Job.enterprise_id == eid)
          .first())
    if not mr:
        raise HTTPException(404, '会话不存在或无权访问')
    return mr


@router.get('/candidates')
def list_candidates(
    job_id: int | None = Query(None, ge=1),
    mode: str = Query('', pattern='^(high|pending)?$'),
    keyword: str = Query('', max_length=100, description='按候选人代号、岗位或匹配技能过滤'),
    page: int = Query(1, ge=1),
    size: int = Query(10, ge=1, le=100),
    ent: dict = Depends(require_enterprise),
):
    eid = ent['user_id']
    with get_session() as session:
        if job_id is not None:
            _own_job(session, job_id, eid)
        return {'success': True, 'data': candidate_pool.candidates(session, eid, job_id, keyword, page, size, mode)}


@router.post('/run-match')
def trigger_match(ent: dict = Depends(require_enterprise)):
    try:
        result = run_match_batch(enterprise_id=ent['user_id'])
        public = {key: result[key] for key in ('total_jobs', 'total_matches', 'updated', 'inserted',
                                                'unconfigured_jobs', 'dimensions')}
        return {'success': True, 'data': public,
                'message': f"匹配完成，共 {result['total_matches']} 条符合要求的记录"}
    except HTTPException:
        raise
    except Exception:
        return _err('MATCH_ENGINE_ERROR', '匹配未完成，请稍后重试')


@router.get('/match-weights')
def get_match_weights(ent: dict = Depends(require_enterprise)):
    """
    查看当前匹配权重 — 返回默认权重与当前生效权重（反馈校准后两者可能不同）。
    """
    return {
        'success': True,
        'data': {
            'active': get_active_weights(),        # 当前生效（校准后的学习值）
            'default': dict(WEIGHTS),              # 代码内置默认值
        },
        'message': '企业推荐排序权重；基础匹配分使用统一固定权重',
    }


@router.post('/calibrate')
def calibrate_match_weights(admin: dict = Depends(require_admin)):
    """
    管理员全局校准 — 从 HR 的 accept/reject 历史数据学习共享五维权重。

    逻辑:
        1. 统计 accepted / rejected 两组在各维度的平均分差（区分度）
        2. 分差大的维度权重上调，分差小的下调，学习率 λ=0.3
        3. 样本不足（两类各 <6 条）时不校准，返回当前权重

    校准仅改变企业推荐排序权重，不改变基础匹配分。
    """
    try:
        result = calibrate_weights_from_feedback()
        return {'success': True, 'data': result, 'message': result['message']}
    except Exception as e:
        return _err('CALIBRATE_ERROR', '权重校准失败，请稍后重试')


class CompareReq(BaseModel):
    """候选人对比请求体（支持 2~10 人对比，前端可配置上限）"""
    ids: list[int] = Field(..., min_length=2, max_length=10, description='要对比的 match_record id 列表（2-10个）')


@router.post('/candidates/compare')
def compare_candidates(req: CompareReq, ent: dict = Depends(require_enterprise)):
    """
    候选人对比 — 支持同时对比 2-10 个候选人（前端可配置上限）

    返回结构:
        {
          "success": true,
          "data": {
            "candidates": [...],          # 各候选人详情（含五维度分数）
            "skill_analysis": {            # 技能交集/差异分析
              "common": [...],             # 共同拥有的技能
              "unique": {id: [...]}        # 各候选人独有的技能
            },
            "dimension_ranking": [...]     # 各维度最优候选人
          }
        }
    """
    session = get_session()
    try:
        candidates, _ = candidate_pool.compare_inputs(session, ent['user_id'], req.ids)

        # ── 技能交集/差异分析 ──
        skill_sets = [set(c['skills']) for c in candidates]
        # 交集：所有候选人都拥有的技能
        common = sorted(set.intersection(*skill_sets)) if skill_sets else []
        # 各候选人独有技能
        unique = {}
        for i, c in enumerate(candidates):
            others = set()
            for j, s in enumerate(skill_sets):
                if i != j:
                    others |= s
            unique[c['id']] = sorted(skill_sets[i] - others)

        # ── 各维度排名（分数最高的候选人）──
        dims = ['skill', 'exp', 'edu', 'location', 'salary']
        dimension_ranking = []
        for dim in dims:
            ranked = sorted(candidates, key=lambda c: c['match_breakdown'].get(dim) or 0, reverse=True)
            best = ranked[0]
            dimension_ranking.append({
                'dimension': dim,
                'best_id': best['id'],
                'best_name': best['name'],
                'best_score': best['match_breakdown'].get(dim),
                'scores': {c['id']: c['match_breakdown'].get(dim) for c in candidates},
            })

        return {
            'success': True,
            'data': {
                'candidates': candidates,
                'skill_analysis': {
                    'common': common,
                    'unique': unique,
                },
                'dimension_ranking': dimension_ranking,
            },
            'message': 'ok',
        }
    except HTTPException:
        raise
    except Exception:
        return _err('COMPARE_ERROR', '暂时无法对比，请稍后重试')
    finally:
        session.close()


@router.post('/candidates/deep-compare')
def deep_compare_candidates(req: CompareReq, ent: dict = Depends(require_enterprise)):
    # Release the connection before any model call. Use request-local labels
    # so that external processors do not receive persistent identifiers.
    with get_session() as session:
        candidates, job = candidate_pool.compare_inputs(session, ent['user_id'], req.ids)
    labels = {i: row for i, row in enumerate(candidates, 1)}
    payload = [{'id': i, 'name': f'候选人{i}', 'skills': c['skills'], 'match': c['match'],
                'match_breakdown': c['match_breakdown']} for i, c in labels.items()]
    try:
        result = run_deep_compare(payload, job)
        if not result.get('success'):
            return _err('DEEP_COMPARE_FAILED', 'AI 暂时不可用，仍可查看岗位维度对比')
        data = Comparison.model_validate(result['data']).model_dump()
        ranked = data['ranking']
        by_id = {r['candidate_id']: r for r in ranked}
        if len(ranked) != len(labels) or by_id.keys() != labels.keys():
            raise ValueError('Incomplete comparison')
        # Preserve the recruiter's selection order, regardless of model order.
        data['ranking'] = [
            {**by_id[i], 'candidate_id': row['id'], 'candidate_name': f"候选人{i} · {row['name']}"}
            for i, row in labels.items()
        ]
        return {'success': True, 'data': data, 'message': 'AI 深度分析完成'}
    except Exception:
        return _err('DEEP_COMPARE_ERROR', 'AI 结果不完整，仍可查看岗位维度对比')


@router.get('/dashboard')
def dashboard(ent: dict = Depends(require_enterprise)):
    eid = ent['user_id']
    with get_session() as session:
        metrics, distribution, counts, verified = candidate_pool.summary(session, eid)
        recent = (session.query(Job.id, Job.title, Job.status, Job.created_at)
                  .filter(Job.enterprise_id == eid, Job.managed())
                  .order_by(Job.created_at.desc(), Job.id.desc()).limit(5).all())
        return {'success': True, 'data': {
            'metrics': metrics, 'verification_required': not verified,
            'recent_jobs': [{'id': j.id, 'title': j.title, 'status': j.status,
                             'candidates': counts[j.id], 'created_at': fmt(j.created_at, '%Y-%m-%d')}
                            for j in recent],
            'match_distribution': distribution,
        }}


@router.get('/jobs')
def list_enterprise_jobs(
    status: str = Query('', description='按状态过滤: active/closed/draft'),
    page: int = Query(1, ge=1),
    size: int = Query(50, ge=1, le=200),
    ent: dict = Depends(require_enterprise),
):
    """
    企业岗位列表（带候选人数） — 供 JobManage 页面使用
    返回结构:
        {
          "success": true,
          "data": {
            "jobs": [{id, title, location, salary_range, experience, skills_required, status, candidates, created_at}],
            "total": int, "page": int, "size": int
          }
        }
    """
    session = get_session()
    try:
        q = session.query(Job).filter(Job.enterprise_id == ent['user_id'], Job.managed())
        stats = dict(q.with_entities(Job.status, func.count()).group_by(Job.status).all())
        if status:
            q = q.filter(Job.status == status)
        total = stats.get(status, 0) if status else sum(stats.values())
        rows = q.order_by(Job.created_at.desc(), Job.id.desc()).offset((page - 1) * size).limit(size).all()
        owner = direct_jobs.publisher(session, ent['user_id'])
        counts = candidate_pool.counts_for_jobs(session, ent['user_id'], rows, verified=bool(owner))
        publications = {p.job_id: p for p in session.query(JobPublication).filter(
            JobPublication.job_id.in_([row.id for row in rows]))} if rows else {}
        jobs = []
        for j in rows:
            cnt = counts.get(j.id, 0)
            jobs.append({
                'id': j.id,
                'title': j.title,
                'location': j.location or '',
                'salary_range': j.salary_range or '',
                'experience': j.experience or '',
                'skills_required': j.skills_required or '',
                'status': j.status or 'active',
                'listed': direct_jobs.listed(j, publications.get(j.id), owner),
                'version': direct_jobs.version(j, publications.get(j.id)),
                'candidates': cnt,
                'created_at': fmt(j.created_at, '%Y-%m-%d'),
            })

        return {
            'success': True,
            'data': {'jobs': jobs, 'publisher': owner, 'stats': stats, 'total': total, 'page': page, 'size': size},
            'message': 'ok',
        }
    except Exception as e:
        return _err('INTERNAL_ERROR', '岗位列表暂时无法加载，请重试')
    finally:
        session.close()


# ─── 岗位 CRUD：支撑岗位管理页面的发布/编辑/查看/状态切换 ────────────────



class JobCreateReq(BaseModel):
    """创建/更新岗位的请求体"""
    title: str = Field(..., min_length=1, max_length=200, description='岗位名称')
    description: str = Field('', max_length=2000, description='岗位描述')
    location: str = Field('', max_length=100, description='工作城市')
    salary_min: Optional[int] = Field(None, gt=0, le=2147483647, description='薪资下限(K)')
    salary_max: Optional[int] = Field(None, gt=0, le=2147483647, description='薪资上限(K)')
    salary_range: str = Field('', max_length=50, description='展示用薪资字符串，如 30K-50K')
    education: str = Field('', max_length=50, description='学历要求')
    experience: str = Field('', max_length=100, description='经验要求，如 3-5年')
    skills_required: str = Field('', max_length=500, description='要求技能，逗号分隔')
    status: str = Field('active', description='状态: active/draft/closed')

    request_id: Optional[str] = Field(None, pattern='^[0-9a-f]{32}$')
    publish_as: Optional[str] = Field(None, min_length=1, max_length=32)
    expected_version: Optional[str] = Field(None, min_length=64, max_length=64)

    @model_validator(mode='after')
    def normalize_fields(self):
        self.title = self.title.strip()
        if not self.title:
            raise ValueError('请填写岗位名称')
        self.skills_required = ','.join(dict.fromkeys(split_skills(self.skills_required)))
        if self.publish_as:
            if self.status != 'active':
                raise ValueError('只能展示招聘中的岗位')
            self.location = self.location.strip()
            self.description = self.description.strip()
            if not self.location or not self.description:
                raise ValueError('向求职者展示前，请填写工作城市和岗位描述')
        if self.salary_min is not None and self.salary_max is not None:
            if self.salary_max < self.salary_min:
                raise ValueError('薪资上限不能低于下限')
            self.salary_range = f'{self.salary_min}K-{self.salary_max}K'
        elif self.salary_min is not None:
            self.salary_range = f'{self.salary_min}K 以上'
        elif self.salary_max is not None:
            self.salary_range = f'{self.salary_max}K 以下'
        return self


class JobStatusReq(BaseModel):
    """修改岗位状态的请求体"""
    status: str = Field(..., description='目标状态: active/closed/draft')
    expected_version: Optional[str] = Field(None, min_length=64, max_length=64)


def _check_list_action(session, job, expected):
    if not expected:
        return
    publication = session.get(JobPublication, job.id, with_for_update=True)
    if expected != direct_jobs.version(job, publication):
        raise HTTPException(409, '岗位已更新，本次操作未执行。请核对最新内容。')


def _job_to_dict(session, j: Job, candidates: Optional[int] = None) -> dict:
    """把 Job ORM 对象转成前端可用的字典"""
    cnt = candidates if candidates is not None else 0
    publication = session.get(JobPublication, j.id)
    owner = direct_jobs.publisher(session, j.enterprise_id)
    return {
        'publisher': owner,
        'listed': direct_jobs.listed(j, publication, owner),
        'version': direct_jobs.version(j, publication),
        'id': j.id,
        'enterprise_id': j.enterprise_id,
        'title': j.title,
        'description': j.description or '',
        'location': j.location or '',
        'salary_min': j.salary_min,
        'salary_max': j.salary_max,
        'salary_range': j.salary_range or '',
        'education': j.education or '',
        'experience': j.experience or '',
        'skills_required': j.skills_required or '',
        'status': j.status or 'active',
        'candidates': cnt,
        'created_at': fmt(j.created_at, '%Y-%m-%d'),
        'updated_at': fmt(j.updated_at),
    }


def _save_hash(req, job_id):
    return sha256(f'{job_id}:{req.model_dump_json()}'.encode()).hexdigest()


def _receipt(session, eid, req, job_id=None):
    if not req.request_id:
        return None
    row = session.get(JobSaveReceipt, (eid, req.request_id))
    if not row:
        return None
    if row.request_hash != _save_hash(req, job_id):
        raise HTTPException(409, '上次提交已保存，请返回岗位列表核对，再编辑原岗位。')
    job = _own_job(session, row.job_id, eid)
    return _job_to_dict(session, job, candidate_pool.counts_for_jobs(session, eid, [job]).get(job.id, 0))


def _save_receipt(session, job, req, job_id=None):
    if req.request_id:
        session.add(JobSaveReceipt(enterprise_id=job.enterprise_id, request_id=req.request_id, job_id=job.id,
                                   request_hash=_save_hash(req, job_id)))


@router.post('/jobs/check-save')
def check_save(req: JobCreateReq, job_id: Optional[int] = None, ent: dict = Depends(require_enterprise)):
    """Read only. Check the exact request after a lost response without repeating the write."""
    with get_session() as session:
        return {'success': True, 'data': _receipt(session, ent['user_id'], req, job_id)}


@router.post('/jobs')
def create_job(req: JobCreateReq, ent: dict = Depends(require_enterprise)):
    """
    创建岗位 — 供"发布新岗位"按钮调用
    成功返回新岗位详情（含 candidates=0）
    """
    # 状态白名单校验，防止前端传非法值
    if req.status not in ('active', 'draft', 'closed'):
        return _err('INVALID_STATUS', f'非法状态值: {req.status}')

    session = get_session()
    try:
        employer = lock_enterprise(session, ent['user_id'])
        replay = _receipt(session, employer.id, req)
        if replay:
            return {'success': True, 'data': replay, 'message': '岗位已保存'}
        job = Job(
            enterprise_id=ent['user_id'],
            title=req.title,
            description=req.description,
            location=req.location,
            salary_min=req.salary_min,
            salary_max=req.salary_max,
            salary_range=req.salary_range,
            education=req.education,
            experience=req.experience,
            skills_required=req.skills_required,
            status=req.status,
        )
        session.add(job)
        session.flush()
        direct_jobs.set_listing(session, employer, job, None, req.publish_as)
        _save_receipt(session, job, req)
        session.flush()
        result = _job_to_dict(session, job)
        session.commit()
        return {
            'success': True,
            'data': result,
            'message': '已向求职者展示岗位' if result['listed'] else '岗位已保存',
        }
    except HTTPException:
        raise
    except Exception:
        session.rollback()
        return _err('CREATE_JOB_ERROR', '未能创建岗位，请稍后重试')
    finally:
        session.close()


@router.get('/jobs/{job_id}')
def get_job(job_id: int, ent: dict = Depends(require_enterprise)):
    """
    岗位详情 — 供"查看"按钮调用
    返回完整字段 + 候选人数
    """
    session = get_session()
    try:
        job = _own_job(session, job_id, ent['user_id'])
        cnt = candidate_pool.counts_for_jobs(session, ent['user_id'], [job]).get(job_id, 0)
        return {
            'success': True,
            'data': _job_to_dict(session, job, candidates=cnt),
            'message': 'ok',
        }
    except HTTPException:
        raise
    except Exception as e:
        return _err('INTERNAL_ERROR', '查询岗位详情失败，请稍后重试')
    finally:
        session.close()


@router.put('/jobs/{job_id}')
def update_job(job_id: int, req: JobCreateReq, ent: dict = Depends(require_enterprise)):
    """
    更新岗位 — 供"编辑"按钮调用
    所有字段全量更新
    """
    if req.status not in ('active', 'draft', 'closed'):
        return _err('INVALID_STATUS', f'非法状态值: {req.status}')

    session = get_session()
    try:
        employer = lock_enterprise(session, ent['user_id'])
        replay = _receipt(session, employer.id, req, job_id)
        if replay:
            return {'success': True, 'data': replay, 'message': '岗位已保存'}
        job = _own_job(session, job_id, ent['user_id'], lock=True)
        publication = session.get(JobPublication, job.id, with_for_update=True)
        direct_jobs.check_edit(job, publication, req)

        job.title = req.title
        job.description = req.description
        job.location = req.location
        job.salary_min = req.salary_min
        job.salary_max = req.salary_max
        job.salary_range = req.salary_range
        job.education = req.education
        job.experience = req.experience
        job.skills_required = req.skills_required
        job.status = req.status
        direct_jobs.set_listing(session, employer, job, publication, req.publish_as)
        _save_receipt(session, job, req, job_id)
        session.flush()
        cnt = candidate_pool.counts_for_jobs(session, ent['user_id'], [job]).get(job_id, 0)
        result = _job_to_dict(session, job, candidates=cnt)
        session.commit()
        return {'success': True, 'data': result, 'message': '岗位已更新'}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('UPDATE_JOB_ERROR', '更新岗位失败，请稍后重试')
    finally:
        session.close()


@router.patch('/jobs/{job_id}/status')
def update_job_status(job_id: int, req: JobStatusReq, ent: dict = Depends(require_enterprise)):
    """
    修改岗位状态 — 供"关闭岗位/重新开放"按钮调用
    关闭或转为草稿时同步撤回展示，重新开放仅恢复匹配。
    """
    if req.status not in ('active', 'draft', 'closed'):
        return _err('INVALID_STATUS', f'非法状态值: {req.status}')

    session = get_session()
    try:
        employer = lock_enterprise(session, ent['user_id'])
        job = _own_job(session, job_id, ent['user_id'], lock=True)
        _check_list_action(session, job, req.expected_version)
        if req.status != 'active' or job.status != 'active':
            publication = session.get(JobPublication, job.id, with_for_update=True)
            direct_jobs.set_listing(session, employer, job, publication, None)
        job.status = req.status
        session.flush()
        cnt = candidate_pool.counts_for_jobs(session, ent['user_id'], [job]).get(job_id, 0)
        result = _job_to_dict(session, job, candidates=cnt)
        session.commit()
        return {'success': True, 'data': result, 'message': f'岗位状态已更新为「{_status_label(req.status)}」'}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('UPDATE_STATUS_ERROR', '更新状态失败，请稍后重试')
    finally:
        session.close()


@router.delete('/jobs/{job_id}')
def delete_job(job_id: int, expected_version: Optional[str] = Query(None, min_length=64, max_length=64),
               ent: dict = Depends(require_enterprise)):
    """仅删除无关联的草稿或已关闭岗位。"""
    session = get_session()
    try:
        job = _own_job(session, job_id, ent['user_id'], lock=True)
        _check_list_action(session, job, expected_version)
        title = job.title
        issue = candidate_pool.removal_block(session, job)
        if issue:
            return _err('JOB_IN_USE', issue)
        session.delete(job)
        session.commit()
        return {
            'success': True,
            'data': {'id': job_id},
            'message': f'岗位「{title}」已删除',
        }
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('DELETE_JOB_ERROR', '删除岗位失败，请稍后重试')
    finally:
        session.close()


def _status_label(status: str) -> str:
    """状态码转中文，供消息展示"""
    return {'active': '招聘中', 'draft': '草稿', 'closed': '已关闭'}.get(status, status)


# ─── 沟通消息 API ─────────────────────────────────────────────────────

class SendMessageReq(BaseModel):
    """发送消息请求体"""
    match_record_id: int = Field(..., description='关联的匹配记录 ID')
    content: str = Field(..., min_length=1, max_length=2000, description='消息内容')


@router.get('/messages/{match_record_id}')
def get_messages(match_record_id: int, ent: dict = Depends(require_enterprise),
                 page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200),
                 latest: bool = False, before: int | None = Query(None, ge=1),
                 after: int | None = Query(None, ge=0)):
    """
    获取沟通消息列表 — 按时间正序（旧→新），支持分页

    返回结构:
        {
          "success": true,
          "data": {
            "messages": [{id, sender_type, sender_id, content, is_read, created_at}, ...],
            "total": int,
            "page": int,
            "size": int
          }
        }
    """
    session = get_session()
    try:
        # 会话必须属于本企业岗位
        _own_record(session, match_record_id, ent['user_id'])

        data = history(session, match_record_id, page, size, latest=latest, before=before, after=after)
        for message in data['messages']:
            if message['sender_type'] == 'jobseeker':
                message.pop('sender_id', None)
        return {'success': True, 'data': data, 'message': 'ok'}
    except HTTPException:
        raise
    except Exception as e:
        return _err('GET_MESSAGES_ERROR', '获取消息失败，请稍后重试')
    finally:
        session.close()


@router.post('/messages')
def send_message(req: SendMessageReq, ent: dict = Depends(require_enterprise)):
    """
    发送沟通消息 — 企业端发起沟通或回复

    同时将关联 match_record 的状态更新为 'communicating'（首次沟通时）。
    """
    session = get_session()
    try:
        mr = _own_record(session, req.match_record_id, ent['user_id'])

        require_approved_enterprise(session, ent['user_id'])
        if mr.status != 'communicating':
            target = (session.query(Job.status, Job.skills_required, Jobseeker.skills)
                      .select_from(Job).join(Jobseeker, Jobseeker.id == mr.jobseeker_id)
                      .filter(Job.id == mr.job_id, Job.enterprise_id == ent['user_id'])
                      .with_for_update().first())
            if (not target or target.status != 'active' or mr.status == 'rejected'
                    or not has_skill_overlap(target.skills_required, target.skills)):
                raise HTTPException(409, '当前岗位或匹配条件已变化，请刷新候选人列表')
        if not req.content.strip():
            raise HTTPException(422, '请先输入消息')
        msg = Message(
            match_record_id=req.match_record_id,
            sender_type='enterprise',   # 企业端发送
            sender_id=ent['user_id'],   # 发送者是企业（此前误记成了岗位 id）
            content=req.content,
            is_read=0,
        )
        session.add(msg)

        # 首次沟通时更新匹配状态
        if mr.status != 'communicating':
            mr.status = 'communicating'
            mr.updated_at = func.now()

        session.commit()
        session.refresh(msg)

        return {
            'success': True,
            'data': {
                'id': msg.id,
                'sender_type': msg.sender_type,
                'content': msg.content,
                'created_at': fmt(msg.created_at, '%Y-%m-%d %H:%M:%S'),
            },
            'message': '消息已发送',
        }
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('SEND_MESSAGE_ERROR', '发送消息失败，请稍后重试')
    finally:
        session.close()


@router.post('/messages/read')
def mark_messages_read(match_record_id: int, ent: dict = Depends(require_enterprise),
                       window: ReadWindow | None = None):
    """
    将指定对话中所有来自求职者的消息标记为已读。
    在用户打开聊天对话框时调用。
    """
    session = get_session()
    try:
        _own_record(session, match_record_id, ent['user_id'])
        mark_incoming(session, match_record_id, 'jobseeker', window)
        return {'success': True, 'data': {'match_record_id': match_record_id}, 'message': '已读'}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('MARK_READ_ERROR', '标记已读失败，请稍后重试')
    finally:
        session.close()


@router.get('/unread-total')
def unread_total(ent: dict = Depends(require_enterprise)):
    with get_session() as session:
        count = unread_count(session, 'enterprise', ent['user_id'])
        return {'success': True, 'data': {'unread_total': count}, 'message': 'ok'}


@router.get('/conversations')
def get_conversations(page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100),
                      ent: dict = Depends(require_enterprise)):
    """
    获取沟通对话列表 — 按最后消息时间倒序，类似微信聊天列表

    每条对话 = 一个 match_record（岗位-候选人配对），
    聚合该 match_record 下的最新消息、未读数、候选人信息。

    返回结构:
        {
          "success": true,
          "data": {
            "conversations": [
              {
                "match_record_id": int,
                "candidate_name": str,
                "candidate_av": str,
                "job_title": str,
                "match_score": int | null,
                "last_message": str | null,    # 最后一条消息的摘要
                "last_time": str | null,        # 最后消息时间
                "unread_count": int,            # 未读消息数（企业视角）
                "status": str,                  # 匹配状态
              }
            ],
            "total": int,
            "unread_total": int,    # 所有对话的未读总数（用于导航栏徽标）
            "page": int,
            "size": int,
          }
        }
    """
    session = get_session()
    try:
        data = inbox(session, 'enterprise', ent['user_id'], page, size)
        return {'success': True, 'data': data, 'message': 'ok'}
    except Exception:
        return _err('CONVERSATIONS_ERROR', '暂时无法获取会话，请重试')
    finally:
        session.close()


# ────────────────────────────────────────────────────────────
# 市场洞察 — 从 HR 需求出发的二维图谱
# ────────────────────────────────────────────────────────────

def _split_skills(raw):
    return [s.strip() for s in (raw or '').replace('、', ',').split(',') if s.strip()]


@router.get('/market-graph')
def market_graph(ent: dict = Depends(require_enterprise)):
    """市场洞察二维图谱 — 三层节点，从本公司在招岗位（HR 需求）出发：
    OwnJob(enterprise_jobs active) → Skill(skills_required) → 市场属性
    （市场需求数 / 人才池供给 / 市场均价 / 涨跌 / Neo4j 热度）。
    主体为 SQL + 内存聚合；Neo4j hot_score 仅作增强，连不上自动降级。
    """
    eid = ent['user_id']

    session = get_session()
    try:
        own_jobs = (session.query(Job)
                    .filter(Job.enterprise_id == eid, Job.status == 'active')
                    .order_by(Job.id).all())
        cand_map = candidate_pool.counts_for_jobs(session, eid, own_jobs)
        market_rows = (session.query(CrawledJob.skill_tags, CrawledJob.salary_min, CrawledJob.salary_max)
                       .filter(recruitment_filter()).all())
        change_rows = session.execute(text(
            "SELECT added_skills, removed_skills FROM job_skill_changes"
        )).fetchall()
        seeker_rows = session.execute(text("SELECT skills FROM jobseekers")).fetchall()
    finally:
        session.close()

    # 市场侧聚合：每个技能的需求岗位数 + 薪资样本
    own_skill_sets = {j.id: {s.casefold() for s in _split_skills(j.skills_required)} for j in own_jobs}
    job_bench = {j.id: [] for j in own_jobs}
    demand, skill_sal, sal_mids = {}, {}, []
    for tags_raw, smin, smax in market_rows:
        mid = (smin + smax) / 2 if comparable_pay(smin, smax) else None
        if mid:
            sal_mids.append(mid)
        try:
            tags = json.loads(tags_raw) if isinstance(tags_raw, str) else (tags_raw or [])
        except (ValueError, TypeError):
            tags = []
        seen = set()
        for t in tags:
            k = str(t).strip().casefold()
            if not k or k in seen:
                continue
            seen.add(k)
            demand[k] = demand.get(k, 0) + 1
            if mid:
                skill_sal.setdefault(k, []).append(mid)
        # 市场岗位薪资按技能重合度归入各岗位的对标样本（一个市场岗位只计一次）
        if mid:
            for jid, kset in own_skill_sets.items():
                if kset & seen:
                    job_bench[jid].append(mid)

    # 技能涨跌：job_skill_changes 的 added/removed 计数
    added_c, removed_c = {}, {}
    for add_raw, rem_raw in change_rows:
        for raw, bucket in ((add_raw, added_c), (rem_raw, removed_c)):
            try:
                arr = json.loads(raw) if isinstance(raw, str) else (raw or [])
            except (ValueError, TypeError):
                arr = []
            for t in arr:
                k = str(t).strip().casefold()
                if k:
                    bucket[k] = bucket.get(k, 0) + 1

    # 人才池供给：jobseekers.skills 命中计数
    supply = {}
    for (skills_raw,) in seeker_rows:
        for k in {s.casefold() for s in _split_skills(skills_raw)}:
            supply[k] = supply.get(k, 0) + 1

    # Neo4j 热度（可选增强，失败降级为 None，前端按需求数定节点大小）
    hot_map = {}
    try:
        driver = get_neo4j_driver()
        with driver.session() as ns:
            for r in ns.run("MATCH (e:Entity) RETURN e.name AS n, e.hot_score AS h"):
                if r['n']:
                    hot_map[str(r['n']).strip().casefold()] = float(r['h'] or 0)
    except Exception:
        hot_map = {}

    sal_mids.sort()

    def percentile(mid_k, sample):
        # 少于 5 个同技能对标岗位时不给分位,避免单样本误导
        vals = sample or sal_mids
        if len(vals) < 5 or not mid_k:
            return None
        return round(100.0 * bisect.bisect_left(vals, mid_k * 1000) / len(vals), 1)

    def pctl(vals, q):
        if not vals:
            return None
        s = sorted(vals)
        idx = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
        return round(s[idx] / 1000, 1)

    nodes, links, skill_nodes = [], [], {}
    for j in own_jobs:
        skills = _split_skills(j.skills_required)
        bench = sorted(job_bench.get(j.id) or sal_mids)
        nodes.append({
            'id': f'job:{j.id}', 'type': 'OwnJob', 'label': j.title,
            'salary_min_k': j.salary_min, 'salary_max_k': j.salary_max,
            'market_p25_k': pctl(bench, 0.25), 'market_p50_k': pctl(bench, 0.5),
            'market_p75_k': pctl(bench, 0.75), 'bench_count': len(bench),
            'candidate_count': cand_map.get(j.id, 0),
            'market_percentile': percentile(
                (j.salary_min + j.salary_max) / 2 if j.salary_min and j.salary_max else None, bench),
            'skills': skills,
        })
        for s in skills:
            k = s.casefold()
            links.append({'source': f'job:{j.id}', 'target': f'skill:{k}', 'type': 'REQUIRES'})
            if k in skill_nodes:
                continue
            sals = skill_sal.get(k, [])
            node = {
                'id': f'skill:{k}', 'type': 'Skill', 'label': s,
                'demand': demand.get(k, 0),
                'supply': supply.get(k, 0),
                'hot_score': hot_map.get(k),
                'market_avg_salary_k': round(sum(sals) / len(sals) / 1000, 1) if sals else None,
                'added': added_c.get(k, 0), 'removed': removed_c.get(k, 0),
                'net': added_c.get(k, 0) - removed_c.get(k, 0),
            }
            skill_nodes[k] = node
            nodes.append(node)

    # 每个岗位的"高需求零供给"技能数 — 决定招聘难度
    for n in nodes:
        if n['type'] == 'OwnJob':
            n['shortage_skills'] = sum(
                1 for s in n['skills']
                if skill_nodes.get(s.casefold(), {}).get('supply', 9) <= 1
                and skill_nodes.get(s.casefold(), {}).get('demand', 0) >= 10
            )

    def trend_items(keys):
        items = [{'name': k, 'net': added_c.get(k, 0) - removed_c.get(k, 0),
                  'added': added_c.get(k, 0), 'removed': removed_c.get(k, 0)}
                 for k in keys if added_c.get(k, 0) + removed_c.get(k, 0) > 0]
        return sorted(items, key=lambda x: -abs(x['net']))

    rising = [i for i in trend_items(skill_nodes) if i['net'] > 0][:6]
    declining = [i for i in trend_items(skill_nodes) if i['net'] < 0][:6]
    if not rising and not declining:
        overall = trend_items(set(added_c) | set(removed_c))
        rising = [i for i in overall if i['net'] > 0][:6]
        declining = [i for i in overall if i['net'] < 0][:6]

    return {
        'success': True,
        'data': {
            'nodes': nodes,
            'links': links,
            'stats': {
                'jobs': len(own_jobs),
                'skills': len(skill_nodes),
                'links': len(links),
                'candidates': sum(cand_map.values()),
            },
            'trends': {'rising': rising, 'declining': declining},
        },
        'message': 'ok',
    }
