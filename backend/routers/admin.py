"""管理员后台接口 — 企业/求职者/职位管理

@owner: 张东阳（管理员后台扩展）

接口分组:
    /api/admin/stats          — 概览统计
    /api/admin/jobseekers     — 求职者列表/创建/删除/重置密码
    /api/admin/enterprises    — 企业列表/创建/删除/重置密码
    /api/admin/jobs           — 职位列表/删除（关联企业名）

鉴权:
    所有接口必须携带管理员 token（role=admin），通过 require_admin 依赖统一校验。
    前端通过 ?token=xxx 注入，与 QualityDashboard 一致。
"""

import os
import re
from urllib.parse import urlsplit
import bcrypt

from fastapi import APIRouter, Query, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator, ConfigDict

from database import (
    get_session, verify_token,
    Jobseeker, Enterprise, Admin, Job, MatchRecord, SkillResource, LlmConfig,
)
from sqlalchemy import inspect, text, func, select
from database import EnterpriseVerification, Resume
from services.candidate_pool import removal_block
from services.posting_evidence import recruitment_filter
from services.learning_path import invalidate_cache as _invalidate_resource_cache, public_resource_link
from services.llm import (
    CONFIG_KEYS, LLMTier, configuration_view, default_base_url,
    invalidate_config_cache, test_connection,
)


# ─── 管理员鉴权依赖 — 所有 admin 接口强制校验 token + role=admin ──────────────
from auth_guard import require_admin
from services.enterprise_verification import VerificationDecision, review, verification_data, current_company_matches



# 路由级依赖：注册到此 router 的所有接口都自动应用 require_admin 鉴权
router = APIRouter(prefix='/api/admin', tags=['admin'], dependencies=[Depends(require_admin)])


def _err(code: str, message: str, details=None):
    """统一错误响应格式: {success:false, error:{code, message, details}}"""
    return {'success': False, 'error': {'code': code, 'message': message, 'details': details or {}}}


def _like_escape(s: str) -> str:
    """转义 LIKE 通配符，防止 % _ 注入"""
    return s.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


# ─── 密码强度校验 — 与 auth.py 注册接口保持一致 ─────────────────────────────
def _validate_password(password: str):
    """密码至少 8 位，且包含大小写字母 + 数字"""
    if len(password.encode('utf-8')) > 72:
        raise HTTPException(400, '密码不能超过72字节')
    if len(password) < 8:
        raise HTTPException(400, '密码至少8位')
    if not re.search(r'[a-z]', password):
        raise HTTPException(400, '密码需包含小写字母')
    if not re.search(r'[A-Z]', password):
        raise HTTPException(400, '密码需包含大写字母')
    if not re.search(r'\d', password):
        raise HTTPException(400, '密码需包含数字')


def _hash_password(password: str) -> str:
    """bcrypt 加密密码"""
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


# ════════════════════════════════════════════════════════════════════════
# 概览统计
# ════════════════════════════════════════════════════════════════════════
def _recent_activity(session):
    """Only show timestamps and public labels. Account details stay on their management page."""
    from time_util import to_local
    latest = []
    for source, query, model in (
        ('jobseekers', session.query(Jobseeker.created_at, Jobseeker.target_position), Jobseeker),
        ('enterprises', session.query(Enterprise.created_at, Enterprise.company_name), Enterprise),
        ('jobs', session.query(Job.created_at, Job.title).filter(Job.managed()), Job),
    ):
        for ts, label in query.order_by(model.created_at.desc(), model.id.desc()).limit(10):
            if ts:
                latest.append({'page': source, 'at': to_local(ts).isoformat(), 'label': label or ''})
    return sorted(latest, key=lambda item: item['at'], reverse=True)[:10]


@router.get('/stats')
def admin_stats(home: bool = False):
    from database import CrawledJob, ReviewTask
    session = get_session()
    try:
        def count(model, *filters):
            return select(func.count()).select_from(model).where(*filters).scalar_subquery()

        metrics = {
            'jobseeker_count': count(Jobseeker),
            'enterprise_count': count(Enterprise),
            'job_count': count(Job, Job.managed()),
            'crawled_job_count': count(CrawledJob, recruitment_filter()),
            'article_count': count(CrawledJob, CrawledJob.data_type == 2),
            'resume_count': count(Resume),
            'match_count': (select(func.count()).select_from(MatchRecord)
                            .join(Job, MatchRecord.job_id == Job.id).where(Job.managed()).scalar_subquery()),
            'admin_count': count(Admin),
        }
        if home:
            metrics.update({
                'resources': count(SkillResource),
                'reviews': count(ReviewTask, ReviewTask.status == 'pending'),
                'pending_enterprises': (select(func.count()).select_from(EnterpriseVerification)
                        .join(Enterprise).where(EnterpriseVerification.status == 'pending',
                                                current_company_matches(session)).scalar_subquery()),
            })
        row = session.execute(select(*(expr.label(k) for k, expr in metrics.items()))).mappings().one()
        data = dict(row)
        if home:
            data['recent'] = _recent_activity(session)
        return {'success': True, 'data': data, 'message': 'ok'}
    except Exception:
        return _err('INTERNAL_ERROR', '查询统计失败，请稍后重试')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════════
# 求职者管理
# ════════════════════════════════════════════════════════════════════════
class JobseekerCreateReq(BaseModel):
    """管理员创建求职者账号的请求体"""
    email: str = Field(..., description='登录邮箱')
    username: str = Field('', description='用户名（可选）')
    password: str = Field(..., description='初始密码，需符合强度规则')


class ResetPasswordReq(BaseModel):
    """重置密码请求体"""
    password: str = Field(..., description='新密码，需符合强度规则')


def _jobseeker_to_dict(js: Jobseeker) -> dict:
    """求职者 ORM → 前端字典"""
    return {
        'id': js.id,
        'email': js.email or '',
        'phone': js.phone or '',
        'username': js.username or '',
        'real_name': js.real_name or '',
        'target_position': js.target_position or '',
        'city': js.city or '',
        'experience': js.experience or '',
        'education': js.education or '',
        'skills': js.skills or '',
        'created_at': js.created_at.strftime('%Y-%m-%d %H:%M') if js.created_at else '',
    }


@router.get('/jobseekers')
def list_jobseekers(
    keyword: str = Query('', description='按邮箱/用户名/姓名/手机号模糊搜索'),
    page: int = Query(1, ge=1),
    size: int = Query(10, ge=1, le=100),
):
    """求职者列表（分页 + 关键字搜索）"""
    session = get_session()
    try:
        q = session.query(Jobseeker)
        if keyword:
            kw = f'%{_like_escape(keyword)}%'
            q = q.filter(
                (Jobseeker.email.like(kw)) |
                (Jobseeker.username.like(kw)) |
                (Jobseeker.real_name.like(kw)) |
                (Jobseeker.phone.like(kw))
            )
        total = q.count()
        rows = q.order_by(Jobseeker.id.desc()).offset((page - 1) * size).limit(size).all()
        return {
            'success': True,
            'data': {
                'list': [_jobseeker_to_dict(js) for js in rows],
                'total': total, 'page': page, 'size': size,
            },
            'message': 'ok',
        }
    except Exception:
        return _err('INTERNAL_ERROR', '查询求职者列表失败，请稍后重试')
    finally:
        session.close()


@router.post('/jobseekers')
def create_jobseeker(req: JobseekerCreateReq):
    """管理员创建求职者账号（无需邮箱验证码）"""
    _validate_password(req.password)
    session = get_session()
    try:
        # 邮箱唯一性校验
        if req.email and session.query(Jobseeker).filter(Jobseeker.email == req.email).first():
            return _err('DUPLICATE_EMAIL', '该邮箱已注册')
        js = Jobseeker(
            email=req.email,
            username=req.username or req.email.split('@')[0],
            password=_hash_password(req.password),
        )
        session.add(js); session.commit(); session.refresh(js)
        return {
            'success': True,
            'data': _jobseeker_to_dict(js),
            'message': f'求职者「{js.username}」创建成功',
        }
    except Exception:
        session.rollback()
        return _err('CREATE_ERROR', '创建求职者失败，请稍后重试')
    finally:
        session.close()


@router.delete('/jobseekers/{js_id}')
def delete_jobseeker(js_id: int):
    """仅删除无关联的求职者账号。"""
    session = get_session()
    try:
        js = session.query(Jobseeker).filter(Jobseeker.id == js_id).with_for_update().first()
        if not js:
            return _err('NOT_FOUND', f'求职者不存在: id={js_id}')
        name = js.real_name or js.username or js.email or f'id={js_id}'
        linked = (session.query(MatchRecord.id).filter_by(jobseeker_id=js_id).first()
                  or session.query(Resume.id).filter_by(user_id=js_id).first())
        if not linked:
            tables = inspect(session.connection()).get_table_names()
            for table in ('diagnosis_history', 'user_skills', 'learning_progress'):
                if table in tables and session.execute(
                        text(f'SELECT 1 FROM {table} WHERE user_id=:uid LIMIT 1'), {'uid': js_id}).first():
                    linked = True
                    break
        if linked:
            return _err('ACCOUNT_IN_USE', '账号有关联记录，无法直接删除')
        session.delete(js); session.commit()
        return {'success': True, 'data': {'id': js_id}, 'message': f'求职者「{name}」已删除'}
    except Exception:
        session.rollback()
        return _err('DELETE_ERROR', '删除求职者失败，请稍后重试')
    finally:
        session.close()


@router.post('/jobseekers/{js_id}/reset-password')
def reset_jobseeker_password(js_id: int, req: ResetPasswordReq):
    """重置求职者密码"""
    _validate_password(req.password)
    session = get_session()
    try:
        js = session.query(Jobseeker).filter(Jobseeker.id == js_id).first()
        if not js:
            return _err('NOT_FOUND', f'求职者不存在: id={js_id}')
        js.password = _hash_password(req.password)
        session.commit()
        return {'success': True, 'message': '密码已重置'}
    except Exception:
        session.rollback()
        return _err('RESET_ERROR', '重置密码失败，请稍后重试')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════════
# 企业管理
# ════════════════════════════════════════════════════════════════════════
class EnterpriseCreateReq(BaseModel):
    """管理员创建企业账号的请求体"""
    email: str = Field(..., description='登录邮箱')
    username: str = Field('', description='用户名（可选）')
    password: str = Field(..., description='初始密码')
    company_name: str = Field('', description='企业名称（可选，可后续补充）')


def _enterprise_to_dict(ent: Enterprise, verification=None) -> dict:
    """企业 ORM → 前端字典"""
    return {
        'id': ent.id,
        'email': ent.email or '',
        'phone': ent.phone or '',
        'username': ent.username or '',
        'company_name': ent.company_name or '',
        'industry': ent.industry or '',
        'city': ent.city or '',
        'verified': int(verification is not None and verification.status == 'approved'),
        'verification': verification_data(verification, reviewer=True),
        'created_at': ent.created_at.strftime('%Y-%m-%d %H:%M') if ent.created_at else '',
    }


@router.get('/enterprises')
def list_enterprises(
    verification: str = '',
    keyword: str = Query('', description='按邮箱/用户名/公司名/手机号模糊搜索'),
    page: int = Query(1, ge=1),
    size: int = Query(10, ge=1, le=100),
):
    """企业列表（分页 + 关键字搜索）"""
    session = get_session()
    try:
        q = (session.query(Enterprise).outerjoin(EnterpriseVerification,
             (EnterpriseVerification.enterprise_id == Enterprise.id) & current_company_matches(session)))
        if verification == 'unsubmitted':
            q = q.filter(EnterpriseVerification.enterprise_id.is_(None))
        elif verification:
            q = q.filter(EnterpriseVerification.status == verification)
        if keyword:
            kw = f'%{_like_escape(keyword)}%'
            q = q.filter(
                (Enterprise.email.like(kw)) |
                (Enterprise.username.like(kw)) |
                (Enterprise.company_name.like(kw)) |
                (Enterprise.phone.like(kw))
            )
        total = q.count()
        rows = (q.add_entity(EnterpriseVerification)
                .order_by(Enterprise.id.desc()).offset((page - 1) * size).limit(size).all())
        return {
            'success': True,
            'data': {
                'list': [_enterprise_to_dict(ent, record if record and record.company_name == ent.company_name else None)
                         for ent, record in rows],
                'total': total, 'page': page, 'size': size,
            },
            'message': 'ok',
        }
    except Exception:
        return _err('INTERNAL_ERROR', '查询企业列表失败，请稍后重试')
    finally:
        session.close()


@router.post('/enterprises/{ent_id}/verification')
def review_enterprise(ent_id: int, req: VerificationDecision, admin: dict = Depends(require_admin)):
    with get_session() as session:
        return {'success': True, 'data': review(session, ent_id, admin['user_id'], req)}


@router.post('/enterprises')
def create_enterprise(req: EnterpriseCreateReq):
    """管理员创建企业账号"""
    _validate_password(req.password)
    session = get_session()
    try:
        if req.email and session.query(Enterprise).filter(Enterprise.email == req.email).first():
            return _err('DUPLICATE_EMAIL', '该邮箱已注册')
        ent = Enterprise(
            email=req.email,
            username=req.username or req.email.split('@')[0],
            password=_hash_password(req.password),
            company_name=req.company_name,
        )
        session.add(ent); session.commit(); session.refresh(ent)
        return {
            'success': True,
            'data': _enterprise_to_dict(ent),
            'message': f'企业「{ent.company_name or ent.username}」创建成功',
        }
    except Exception:
        session.rollback()
        return _err('CREATE_ERROR', '创建企业失败，请稍后重试')
    finally:
        session.close()


@router.delete('/enterprises/{ent_id}')
def delete_enterprise(ent_id: int):
    """仅删除未关联岗位、沟通或核验记录的企业。"""
    session = get_session()
    try:
        ent = session.query(Enterprise).filter(Enterprise.id == ent_id).with_for_update().first()
        if not ent:
            return _err('NOT_FOUND', f'企业不存在: id={ent_id}')
        name = ent.company_name or ent.username or ent.email or f'id={ent_id}'
        if session.query(Job.id).filter_by(enterprise_id=ent_id).first() or session.get(EnterpriseVerification, ent_id):
            return _err('ACCOUNT_IN_USE', '企业已关联岗位、沟通或核验记录，无法直接删除')
        session.delete(ent); session.commit()
        return {'success': True, 'data': {'id': ent_id}, 'message': f'企业「{name}」已删除'}
    except Exception:
        session.rollback()
        return _err('DELETE_ERROR', '删除企业失败，请稍后重试')
    finally:
        session.close()


@router.post('/enterprises/{ent_id}/reset-password')
def reset_enterprise_password(ent_id: int, req: ResetPasswordReq):
    """重置企业密码"""
    _validate_password(req.password)
    session = get_session()
    try:
        ent = session.query(Enterprise).filter(Enterprise.id == ent_id).first()
        if not ent:
            return _err('NOT_FOUND', f'企业不存在: id={ent_id}')
        ent.password = _hash_password(req.password)
        session.commit()
        return {'success': True, 'message': '密码已重置'}
    except Exception:
        session.rollback()
        return _err('RESET_ERROR', '重置密码失败，请稍后重试')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════════
# 职位管理（企业端发布的岗位，即 enterprise_jobs 表）
# ════════════════════════════════════════════════════════════════════════
def _job_to_dict(j: Job, ent_name: str = '', candidates: int = 0) -> dict:
    """职位 ORM → 前端字典（带企业名和候选人数）"""
    return {
        'id': j.id,
        'enterprise_id': j.enterprise_id,
        'enterprise_name': ent_name,
        'title': j.title,
        'location': j.location or '',
        'salary_range': j.salary_range or '',
        'experience': j.experience or '',
        'education': j.education or '',
        'skills_required': j.skills_required or '',
        'status': j.status or 'active',
        'candidates': candidates,
        'created_at': j.created_at.strftime('%Y-%m-%d %H:%M') if j.created_at else '',
    }


@router.get('/jobs')
def list_jobs(
    keyword: str = Query('', description='按岗位名/技能/企业名模糊搜索'),
    status: str = Query('', description='按状态过滤: active/closed/draft'),
    page: int = Query(1, ge=1),
    size: int = Query(10, ge=1, le=100),
):
    """职位列表（分页 + 关键字 + 状态过滤，关联企业名）"""
    session = get_session()
    try:
        q = (session.query(Job, Enterprise).outerjoin(Enterprise, Job.enterprise_id == Enterprise.id)
             .filter(Job.managed()))
        if status:
            q = q.filter(Job.status == status)
        if keyword:
            kw = f'%{_like_escape(keyword)}%'
            q = q.filter(
                (Job.title.like(kw)) |
                (Job.skills_required.like(kw)) |
                (Enterprise.company_name.like(kw))
            )
        total = q.count()
        rows = q.order_by(Job.id.desc()).offset((page - 1) * size).limit(size).all()

        # 一次性查出所有候选人数（避免 N+1）
        job_ids = [j.id for j, _ in rows]
        cnt_map = {}
        if job_ids:
            from sqlalchemy import func as _func
            cnt_rows = (session.query(MatchRecord.job_id, _func.count())
                        .filter(MatchRecord.job_id.in_(job_ids))
                        .group_by(MatchRecord.job_id).all())
            cnt_map = {jid: c for jid, c in cnt_rows}

        jobs = [_job_to_dict(j, (ent.company_name or '') if ent else '', cnt_map.get(j.id, 0)) for j, ent in rows]
        return {
            'success': True,
            'data': {
                'list': jobs,
                'total': total, 'page': page, 'size': size,
            },
            'message': 'ok',
        }
    except Exception:
        return _err('INTERNAL_ERROR', '查询职位列表失败，请稍后重试')
    finally:
        session.close()


@router.delete('/jobs/{job_id}')
def delete_job(job_id: int):
    """保留在招岗位和有历史记录的岗位。"""
    session = get_session()
    try:
        job = session.query(Job).filter(Job.id == job_id, Job.managed()).with_for_update().first()
        if not job:
            return _err('NOT_FOUND', f'职位不存在: id={job_id}')
        title = job.title
        issue = removal_block(session, job)
        if issue:
            return _err('JOB_IN_USE', issue)
        session.delete(job); session.commit()
        return {'success': True, 'data': {'id': job_id}, 'message': f'职位「{title}」已删除'}
    except Exception:
        session.rollback()
        return _err('DELETE_ERROR', '删除职位失败，请稍后重试')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════════
# 管理员账号管理（仅列出，便于查看；不提供创建/删除，沿用 seed_admin.sql）
# ════════════════════════════════════════════════════════════════════════
@router.get('/admins')
def list_admins():
    """管理员账号列表（只读，不返回密码）"""
    session = get_session()
    try:
        rows = session.query(Admin).order_by(Admin.id.asc()).all()
        return {
            'success': True,
            'data': {
                'list': [{
                    'id': a.id,
                    'email': a.email,
                    'username': a.username or '',
                    'created_at': a.created_at.strftime('%Y-%m-%d %H:%M') if a.created_at else '',
                } for a in rows],
            },
            'message': 'ok',
        }
    except Exception:
        return _err('INTERNAL_ERROR', '查询管理员列表失败，请稍后重试')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════════
# 学习资源管理（skill_resources 表）
# ════════════════════════════════════════════════════════════════════════
class ResourceCreateReq(BaseModel):
    """创建/更新学习资源的请求体"""
    model_config = ConfigDict(str_strip_whitespace=True)
    skill_name: str = Field(..., min_length=1, max_length=100, description='技能名称，如 Python')
    resource_type: str = Field('文档', min_length=1, max_length=20, description='类型：文档/教程/视频/课程/搜索')
    title: str = Field(..., min_length=1, max_length=300, description='资源标题')
    url: str = Field(..., max_length=500, description='资源链接（必须 http/https 开头）')
    sort_order: int = Field(0, ge=-2147483648, le=2147483647, description='排序权重（越小越靠前）')

    @model_validator(mode='after')
    def validate_url(self):
        if not public_resource_link(self.url):
            raise ValueError('请填写完整的 http 或 https 链接，不包含登录信息')
        return self


def _resource_to_dict(r: SkillResource) -> dict:
    """资源 ORM → 前端字典"""
    return {
        'id': r.id,
        'skill_name': r.skill_name,
        'resource_type': r.resource_type or '文档',
        'title': r.title,
        'url': r.url,
        'sort_order': r.sort_order or 0,
        'created_at': r.created_at.strftime('%Y-%m-%d %H:%M') if r.created_at else '',
    }


@router.get('/resources')
def list_resources(
    skill: str = Query('', description='按技能名称筛选'),
    keyword: str = Query('', description='按标题/URL 模糊搜索'),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=200),
):
    """学习资源列表（分页 + 筛选）"""
    session = get_session()
    try:
        q = session.query(SkillResource)
        if skill:
            q = q.filter(SkillResource.skill_name == skill)
        if keyword:
            kw = f'%{_like_escape(keyword)}%'
            q = q.filter(
                (SkillResource.title.like(kw)) | (SkillResource.url.like(kw))
            )
        total = q.count()
        rows = q.order_by(SkillResource.skill_name, SkillResource.sort_order, SkillResource.id).offset((page - 1) * size).limit(size).all()
        return {
            'success': True,
            'data': {
                'list': [_resource_to_dict(r) for r in rows],
                'total': total, 'page': page, 'size': size,
            },
            'message': 'ok',
        }
    except Exception:
        return _err('INTERNAL_ERROR', '查询资源列表失败，请稍后重试')
    finally:
        session.close()


@router.get('/resources/skills')
def list_resource_skills():
    """返回所有有资源的技能名称列表（用于筛选下拉）"""
    session = get_session()
    try:
        rows = session.query(SkillResource.skill_name).distinct().order_by(SkillResource.skill_name).all()
        return {
            'success': True,
            'data': [r[0] for r in rows],
            'message': 'ok',
        }
    except Exception:
        return _err('INTERNAL_ERROR', '查询技能列表失败，请稍后重试')
    finally:
        session.close()


@router.post('/resources')
def create_resource(req: ResourceCreateReq):
    """新增学习资源"""
    from services.skill_synonyms import canonical_name
    session = get_session()
    try:
        r = SkillResource(
            skill_name=canonical_name(req.skill_name),
            resource_type=req.resource_type,
            title=req.title,
            url=req.url,
            sort_order=req.sort_order,
        )
        session.add(r); session.commit(); session.refresh(r)
        _invalidate_resource_cache()
        return {
            'success': True,
            'data': _resource_to_dict(r),
            'message': f'资源「{r.title}」创建成功',
        }
    except Exception:
        session.rollback()
        return _err('CREATE_ERROR', '创建资源失败，请稍后重试')
    finally:
        session.close()


@router.put('/resources/{res_id}')
def update_resource(res_id: int, req: ResourceCreateReq):
    """更新学习资源"""
    from services.skill_synonyms import canonical_name
    session = get_session()
    try:
        r = session.query(SkillResource).filter(SkillResource.id == res_id).first()
        if not r:
            return _err('NOT_FOUND', f'资源不存在: id={res_id}')
        r.skill_name = canonical_name(req.skill_name)
        r.resource_type = req.resource_type
        r.title = req.title
        r.url = req.url
        r.sort_order = req.sort_order
        session.commit(); session.refresh(r)
        _invalidate_resource_cache()
        return {
            'success': True,
            'data': _resource_to_dict(r),
            'message': f'资源「{r.title}」更新成功',
        }
    except Exception:
        session.rollback()
        return _err('UPDATE_ERROR', '更新资源失败，请稍后重试')
    finally:
        session.close()


@router.delete('/resources/{res_id}')
def delete_resource(res_id: int):
    """删除学习资源"""
    session = get_session()
    try:
        r = session.query(SkillResource).filter(SkillResource.id == res_id).first()
        if not r:
            return _err('NOT_FOUND', f'资源不存在: id={res_id}')
        title = r.title
        session.delete(r); session.commit()
        _invalidate_resource_cache()
        return {'success': True, 'data': {'id': res_id}, 'message': f'资源「{title}」已删除'}
    except Exception:
        session.rollback()
        return _err('DELETE_ERROR', '删除资源失败，请稍后重试')
    finally:
        session.close()


@router.post('/resources/batch')
def batch_import_resources(items: list[ResourceCreateReq]):
    """批量导入学习资源（用于初始数据迁移，上限 200 条）"""
    from services.skill_synonyms import canonical_name
    if len(items) > 200:
        return _err('BATCH_TOO_LARGE', '单次批量导入上限 200 条')
    session = get_session()
    try:
        created = 0
        for item in items:
            r = SkillResource(
                skill_name=canonical_name(item.skill_name),
                resource_type=item.resource_type,
                title=item.title,
                url=item.url,
                sort_order=item.sort_order,
            )
            session.add(r)
            created += 1
        session.commit()
        _invalidate_resource_cache()
        return {
            'success': True,
            'data': {'count': created},
            'message': f'成功导入 {created} 条资源',
        }
    except Exception:
        session.rollback()
        return _err('BATCH_ERROR', '批量导入失败，请稍后重试')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════════
# 模型配置管理（LLM 路由层配置 — 管理员可视化配置模型）
# ════════════════════════════════════════════════════════════════════════

# 允许写入的配置项白名单（同 services.llm.CONFIG_KEYS）
_LLM_CONFIG_KEYS = set(CONFIG_KEYS)


def _mask_key(value: str) -> str:
    """API Key 掩码：sk-abc12345 → sk-***45，不回显明文"""
    if not value:
        return ''
    if len(value) <= 8:
        return '*' * 4
    return value[:4] + '***' + value[-4:]


class LlmConfigReq(BaseModel):
    """保存模型配置的请求体：{config_key: value} 字典，只接受白名单 key"""
    configs: dict[str, str] = Field(..., description='仅提交修改项')
    clear_keys: set[str] = Field(default_factory=set)
    expected: dict[str, str] | None = None


class LlmTestReq(BaseModel):
    """测试模型连通性的请求体"""
    tier: str = Field('strong', description='测试档次: strong/fast/vision')


def _env_only():
    return os.getenv('LLM_CONFIG_SOURCE', '').lower() == 'env'


def _config_value(key, value):
    if key.endswith('_api_key'):
        return _mask_key(value)
    return value


@router.get('/llm-config')
def get_llm_config():
    """Read explicit overrides separately from effective defaults. Never echo an environment key."""
    try:
        locked = _env_only()
        values = {}
        if not locked:
            with get_session() as session:
                values = {r.config_key: r.config_value for r in session.query(LlmConfig)
                          .filter(LlmConfig.config_key.in_(_LLM_CONFIG_KEYS))}
        configs = {k: _config_value(k, values.get(k, '')) for k in CONFIG_KEYS}
        return {'success': True, 'data': {
            'configs': configs, 'read_only': locked,
            'mock_mode': (values.get('mock_mode') or os.getenv('mock_mode', '0')) == '1',
            'global_enabled': (values.get('global_enabled') or os.getenv('global_enabled', '1')) == '1',
            'resolved': {t.value: configuration_view(t, values) for t in LLMTier},
        }}
    except Exception:
        return _err('INTERNAL_ERROR', '读取模型配置失败，请稍后重试')


def _origin(url):
    parsed = urlsplit(url)
    if (parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username is not None
            or parsed.query or parsed.fragment or any(c.isspace() or c == chr(92) for c in url)):
        raise ValueError('invalid endpoint')
    return parsed.scheme, parsed.hostname, parsed.port


@router.post('/llm-config')
def save_llm_config(req: LlmConfigReq):
    if _env_only():
        return _err('READ_ONLY', '当前环境由部署配置管理，不能在此保存')
    changes = {k:v.strip() for k,v in req.configs.items()}
    if changes.get('mock_mode') not in (None, '', '0') or changes.get('global_enabled') not in (None, '1', '0', ''):
        return _err('INVALID_CONFIG', '请检查模型开关，系统仅支持真实模型')
    if not changes.keys() <= _LLM_CONFIG_KEYS or not req.clear_keys <= changes.keys():
        return _err('INVALID_KEY', '存在不支持的配置项')
    if any(not key.endswith('_api_key') or changes[key] for key in req.clear_keys):
        return _err('INVALID_CLEAR', '清除密钥需要显式确认')
    if any(len(v)>500 or any(ord(ch)<32 for ch in v) for v in changes.values()):
        return _err('INVALID_CONFIG', '配置内容过长或包含换行')
    try:
        with get_session() as session:
            rows = {r.config_key: r for r in session.query(LlmConfig)
                    .filter(LlmConfig.config_key.in_(_LLM_CONFIG_KEYS)).with_for_update()}
            old = {k:r.config_value for k,r in rows.items()}
            for key in list(changes):
                shown = _config_value(key, old.get(key,''))
                value = changes[key]
                if req.expected is not None and req.expected.get(key) != shown:
                    return _err('STALE_CONFIG', '配置已更新，请重新载入后核对修改')
                if key.endswith('_api_key'):
                    # Legacy clients send every masked value back, even on unrelated changes.
                    if value == shown or (not value and key not in req.clear_keys):
                        changes.pop(key)
                    elif '*' in value or any(ch.isspace() for ch in value):
                        return _err('INVALID_KEY', '请粘贴完整密钥，不能保存掩码')
            for tier in LLMTier:
                endpoint, secret = tier.value+'_base_url', tier.value+'_api_key'
                if endpoint not in changes and secret not in changes:
                    continue
                try:
                    default = default_base_url(tier)
                    before = old.get(endpoint) or default
                    after = changes.get(endpoint, before) or default
                    destination = _origin(after)
                except ValueError:
                    return _err('INVALID_URL', '请填写完整的模型服务地址，不含登录信息或查询参数')
                if changes.get(secret):
                    continue
                try:
                    changed = destination != _origin(before)
                except ValueError:
                    changed = True
                if (changed and old.get(secret) and secret not in req.clear_keys) or (
                        (changed or secret in req.clear_keys) and after.rstrip('/') != default.rstrip('/')):
                    return _err('KEY_REQUIRED', '切换服务地址时请同时填写对应密钥，或一起恢复环境配置')
            for key, value in changes.items():
                if value == old.get(key, ''):
                    continue
                if not value:
                    session.delete(rows[key])
                elif key in rows:
                    rows[key].config_value = value
                else:
                    session.add(LlmConfig(config_key=key, config_value=value))
            session.commit()
        invalidate_config_cache()
        return {'success': True,'message':'模型配置已保存'}
    except Exception:
        return _err('SAVE_ERROR', '保存模型配置失败，请稍后重试')


@router.post('/llm-config/test')
def test_llm_config(req: LlmTestReq):
    """测试模型连通性（发一条真实请求验证当前配置）"""
    tier_map = {'strong': LLMTier.STRONG, 'fast': LLMTier.FAST, 'vision': LLMTier.VISION}
    tier = tier_map.get(req.tier)
    if not tier:
        return _err('INVALID_TIER', f'不支持的测试档次: {req.tier}，可选 strong/fast/vision')
    try:
        result = test_connection(tier)
        if result.get('success'):
            return {'success': True, 'data': result, 'message': '连接测试成功'}
        return _err('TEST_FAILED', result.get('message', '连接失败'), {'detail': result})
    except Exception:
        return _err('TEST_ERROR', '测试连接异常，请稍后重试')
