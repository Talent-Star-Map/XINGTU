"""
学习数据 API — 技能掌握 / 诊断历史 / 学习进度

GET  /api/learning/skills      ← 获取用户已掌握技能
POST /api/learning/skills      ← 标记/取消技能掌握
GET  /api/learning/history     ← 获取诊断历史
POST /api/learning/history     ← 新增诊断历史
GET  /api/learning/progress    ← 获取学习进度
POST /api/learning/progress    ← 更新学习进度
"""

from auth_guard import request_token
from fastapi import APIRouter, Query, HTTPException, Depends
from pydantic import BaseModel, Field
from typing import Optional
from datetime import datetime
import json
import re

from database import get_session, get_user_model_by_role, verify_token
from sqlalchemy import and_, text, func
from services.skill_synonyms import learning_name
from time_util import to_local

router = APIRouter(prefix='/api/learning', tags=['learning'])


def _get_uid(token: str) -> tuple[int, str]:
    """验证 token，返回 (user_id, role)

    学习数据只属于求职者：企业/管理员 token 即便 id 撞上了也不该读到这些记录。
    """
    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))
    role = payload.get('role', 'jobseeker')
    if role != 'jobseeker':
        raise HTTPException(403, '需要求职者身份')
    return payload['user_id'], role


# ─── 技能掌握 ────────────────────────────────────

class SkillReq(BaseModel):
    skill_name: str = Field(min_length=1, max_length=128)
    job_id: Optional[int] = Field(default=None, gt=0)
    mastered: bool = True


def _profile_skills(session, uid):
    """The editor shortcut needs an ID, not the resume body, contact info or photo."""
    from database import Jobseeker, Resume, ResumeSection
    latest = session.query(Resume.id).filter(Resume.user_id == uid).order_by(
        func.coalesce(Resume.updated_at, Resume.created_at).desc(), Resume.id.desc()
    ).limit(1).subquery()
    row = session.query(latest.c.id, ResumeSection.content).select_from(latest).outerjoin(
        ResumeSection, and_(ResumeSection.resume_id == latest.c.id, ResumeSection.visible == 1,
                            ResumeSection.section_type == 'skills')
    ).order_by(ResumeSection.sort_order, ResumeSection.id).first()
    resume_id = row[0] if row else None
    categories = []
    content = row[1] if row and isinstance(row[1], dict) else {}
    for cat in content.get('categories') or []:
        if not isinstance(cat, dict) or not isinstance(cat.get('skills'), list):
            continue
        values = [learning_name(s) for s in cat['skills'] if isinstance(s, str) and s.strip()]
        if values:
            categories.append({'name': str(cat.get('name') or '其他技能'), 'skills': values})
    if categories:
        return {'categories': categories, 'source': 'resume', 'recent_resume_id': resume_id}
    account = session.query(Jobseeker.skills).filter(Jobseeker.id == uid).scalar()
    names = account if isinstance(account, list) else re.split(r'[,，、;；\n]+', account or '')
    return {'skills': '、'.join(learning_name(s) for s in names if isinstance(s, str) and s.strip()),
            'source': 'account', 'recent_resume_id': resume_id}


@router.get('/skills')
def get_skills(token: str = Depends(request_token), job_id: Optional[int] = Query(None), with_profile: bool = False):
    uid, role = _get_uid(token)
    session = get_session()
    try:
        query = 'SELECT id, skill_name, mastered, mastered_at, job_id FROM user_skills WHERE user_id = :uid'
        params = {'uid': uid}
        if job_id is not None:
            query += ' AND (job_id = :jid OR job_id IS NULL)'
            params['jid'] = job_id
        query += ' ORDER BY id DESC'
        result = session.execute(text(query), params)
        rows = result.fetchall()
        return {
            'success': True,
            **({'profile': _profile_skills(session, uid)} if with_profile else {}),
            'data': [{
                'id': r[0], 'skill_name': learning_name(r[1]) if with_profile else r[1],
                'mastered': bool(r[2]), 'mastered_at': str(r[3]) if r[3] else None,
                'job_id': r[4],
            } for r in rows]
        }
    finally:
        session.close()


@router.post('/skills')
def toggle_skill(req: SkillReq, token: str = Depends(request_token)):
    from database import Jobseeker
    uid, _ = _get_uid(token)
    skill = learning_name(req.skill_name)
    if not skill or len(skill) > 128:
        raise HTTPException(422, '技能名称须为 1 到 128 个字符')
    with get_session() as session:
        try:
            # A nullable job_id is not unique in MySQL. Serialize writes per
            # owner and never let a job-specific mark change the global one.
            session.query(Jobseeker.id).filter(Jobseeker.id == uid).with_for_update().one()
            args = dict(uid=uid, skill=skill, jid=req.job_id, m=int(req.mastered))
            row = session.execute(text(
                'SELECT id, mastered FROM user_skills WHERE user_id = :uid AND skill_name = :skill '
                'AND (job_id = :jid OR (:jid IS NULL AND job_id IS NULL)) ORDER BY id DESC LIMIT 1'
            ), args).first()
            if not row:
                session.execute(text(
                    'INSERT INTO user_skills (user_id, job_id, skill_name, mastered, mastered_at) '
                    'VALUES (:uid, :jid, :skill, :m, CASE WHEN :m=1 THEN CURRENT_TIMESTAMP END)'
                ), args)
            elif bool(row[1]) != req.mastered:
                session.execute(text(
                    'UPDATE user_skills SET mastered=:m, mastered_at=CASE WHEN :m=1 THEN CURRENT_TIMESTAMP END WHERE id=:id'
                ), {**args, 'id': row[0]})
            session.commit()
            return {'success': True, 'message': '已更新', 'data': {
                'skill_name': skill, 'job_id': req.job_id, 'mastered': req.mastered,
            }}
        except Exception:
            session.rollback()
            raise HTTPException(500, '技能保存失败，请稍后重试') from None


# ─── 诊断历史 ────────────────────────────────────

class HistoryReq(BaseModel):
    job_id: int
    job_title: str = ''
    job_company: str = ''
    job_location: str = ''
    job_salary: str = ''
    overall: float = 0
    grade: str = ''
    have_count: int = 0
    miss_count: int = 0
    skills: Optional[dict] = None
    phases: Optional[list] = None
    recommendations: Optional[list] = None


@router.get('/history')
def get_history(token: str = Depends(request_token), limit: int = Query(20, ge=1, le=100)):
    uid, role = _get_uid(token)
    session = get_session()
    try:
        result = session.execute(
            text('SELECT id, job_id, job_title, job_company, job_location, job_salary, '
                 'overall, grade, have_count, miss_count, skills, phases, recommendations, created_at '
                 'FROM diagnosis_history WHERE user_id = :uid ORDER BY created_at DESC, id DESC LIMIT :limit'),
            {'uid': uid, 'limit': limit}
        )
        rows = result.fetchall()
        data = []
        for r in rows:
            skills_val = json.loads(r[10]) if r[10] else {'have': [], 'miss': [], 'extra': []}
            # Bring historical diagnoses onto the same learning vocabulary as new ones.
            if isinstance(skills_val, dict) and isinstance(skills_val.get('miss'), list):
                for index, item in enumerate(skills_val['miss']):
                    if isinstance(item, str):
                        skills_val['miss'][index] = learning_name(item)
                    elif isinstance(item, dict) and isinstance(item.get('skill') or item.get('name'), str):
                        item['learning_name'] = learning_name(item.get('skill') or item['name'])
            phases_val = json.loads(r[11]) if r[11] else []
            recs_val = json.loads(r[12]) if r[12] else []
            data.append({
                'id': r[0], 'job_id': r[1], 'job_title': r[2], 'job_company': r[3],
                'job_location': r[4], 'job_salary': r[5], 'overall': float(r[6]),
                'grade': r[7], 'have_count': r[8], 'miss_count': r[9],
                'skills': skills_val, 'phases': phases_val,
                'recommendations': recs_val, 'created_at': to_local(r[13]).isoformat() if isinstance(r[13], datetime) else str(r[13] or '')
            })
        total = len(rows)
        if len(rows) == limit:
            total = session.execute(text('SELECT COUNT(*) FROM diagnosis_history WHERE user_id = :uid'),
                                    {'uid': uid}).scalar()
        return {'success': True, 'data': data, 'total': total}
    finally:
        session.close()


def _clip(value, limit: int) -> str:
    return str(value or '')[:limit]


def record_diagnosis(user_id: int, *, job_id: int, job_title: str = '', job_company: str = '',
                     job_location: str = '', job_salary: str = '', overall: float = 0, grade: str = '',
                     have_count: int = 0, miss_count: int = 0, skills=None, phases=None,
                     recommendations=None) -> int:
    """写入一条诊断历史。供诊断接口和学习历史接口共用。"""
    session = get_session()
    try:
        values = {
            'uid': user_id, 'jid': job_id, 'title': _clip(job_title, 255),
            'company': _clip(job_company, 255), 'loc': _clip(job_location, 255),
            'salary': _clip(job_salary, 64), 'overall': overall, 'grade': _clip(grade, 16),
            'have': have_count, 'miss': miss_count,
            'skills': json.dumps(skills or {}, ensure_ascii=False),
            'phases': json.dumps(phases or [], ensure_ascii=False),
            'recs': json.dumps(recommendations or [], ensure_ascii=False),
        }
        # A matching score and count can still mask entirely different skills.
        # Serialize two simultaneous writes for this person only.
        session.execute(text('SELECT id FROM jobseekers WHERE id=:uid FOR UPDATE'), {'uid': user_id})
        existing = session.execute(
            text('SELECT id FROM diagnosis_history '
                 'WHERE user_id = :uid AND job_id = :jid AND grade = :grade AND overall = :overall '
                 'AND have_count = :have AND miss_count = :miss '
                 'AND created_at >= NOW() - INTERVAL 2 MINUTE '
                 'AND job_title = :title AND job_company = :company AND job_location = :loc AND job_salary = :salary '
                 'AND CAST(skills AS JSON) = CAST(:skills AS JSON) '
                 'AND CAST(phases AS JSON) = CAST(:phases AS JSON) '
                 'AND CAST(recommendations AS JSON) = CAST(:recs AS JSON) '
                 'ORDER BY id DESC LIMIT 1'), values
        ).scalar()
        if existing:
            return int(existing)
        result = session.execute(
            text('INSERT INTO diagnosis_history '
                 '(user_id, job_id, job_title, job_company, job_location, job_salary, '
                 'overall, grade, have_count, miss_count, skills, phases, recommendations) '
                 'VALUES (:uid, :jid, :title, :company, :loc, :salary, '
                 ':overall, :grade, :have, :miss, :skills, :phases, :recs)'), values
        )
        session.commit()
        return int(result.lastrowid or 0)
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


@router.post('/history')
def add_history(req: HistoryReq, token: str = Depends(request_token)):
    uid, role = _get_uid(token)
    try:
        record_diagnosis(
            uid, job_id=req.job_id, job_title=req.job_title, job_company=req.job_company,
            job_location=req.job_location, job_salary=req.job_salary, overall=req.overall,
            grade=req.grade, have_count=req.have_count, miss_count=req.miss_count,
            skills=req.skills, phases=req.phases, recommendations=req.recommendations,
        )
        return {'success': True, 'message': '已保存'}
    except Exception as e:
        raise HTTPException(500, '学习记录保存失败，请稍后重试') from None


# ─── 学习进度 ────────────────────────────────────

class ProgressReq(BaseModel):
    job_id: int
    skill_name: str
    status: str = 'pending'  # pending / learning / mastered
    study_minutes: int = 0


@router.get('/progress')
def get_progress(token: str = Depends(request_token), job_id: Optional[int] = Query(None)):
    uid, role = _get_uid(token)
    session = get_session()
    try:
        query = 'SELECT id, job_id, skill_name, status, started_at, mastered_at, study_minutes FROM learning_progress WHERE user_id = :uid'
        params = {'uid': uid}
        if job_id is not None:
            query += ' AND job_id = :jid'
            params['jid'] = job_id
        result = session.execute(text(query), params)
        rows = result.fetchall()
        return {
            'success': True,
            'data': [{
                'id': r[0], 'job_id': r[1], 'skill_name': r[2], 'status': r[3],
                'started_at': str(r[4]) if r[4] else None,
                'mastered_at': str(r[5]) if r[5] else None,
                'study_minutes': r[6]
            } for r in rows]
        }
    finally:
        session.close()


@router.post('/progress')
def update_progress(req: ProgressReq, token: str = Depends(request_token)):
    from services.skill_synonyms import canonical_name
    uid, role = _get_uid(token)
    req.skill_name = canonical_name(req.skill_name)
    session = get_session()
    try:
        # upsert
        result = session.execute(
            text('SELECT id FROM learning_progress WHERE user_id = :uid AND job_id = :jid AND skill_name = :skill'),
            {'uid': uid, 'jid': req.job_id, 'skill': req.skill_name}
        )
        row = result.fetchone()

        if req.status == 'mastered':
            if row:
                session.execute(
                    text('UPDATE learning_progress SET status = :s, mastered_at = NOW(), study_minutes = study_minutes + :mins WHERE id = :id'),
                    {'s': req.status, 'mins': req.study_minutes, 'id': row[0]}
                )
            else:
                session.execute(
                    text('INSERT INTO learning_progress (user_id, job_id, skill_name, status, mastered_at, study_minutes) '
                         'VALUES (:uid, :jid, :skill, :s, NOW(), :mins)'),
                    {'uid': uid, 'jid': req.job_id, 'skill': req.skill_name, 's': req.status, 'mins': req.study_minutes}
                )
        elif req.status == 'learning':
            if row:
                session.execute(
                    text('UPDATE learning_progress SET status = :s, study_minutes = study_minutes + :mins WHERE id = :id'),
                    {'s': req.status, 'mins': req.study_minutes, 'id': row[0]}
                )
            else:
                session.execute(
                    text('INSERT INTO learning_progress (user_id, job_id, skill_name, status, started_at, study_minutes) '
                         'VALUES (:uid, :jid, :skill, :s, NOW(), :mins)'),
                    {'uid': uid, 'jid': req.job_id, 'skill': req.skill_name, 's': req.status, 'mins': req.study_minutes}
                )
        else:  # pending
            if row:
                session.execute(
                    text('UPDATE learning_progress SET status = :s WHERE id = :id'),
                    {'s': req.status, 'id': row[0]}
                )
            else:
                session.execute(
                    text('INSERT INTO learning_progress (user_id, job_id, skill_name, status) VALUES (:uid, :jid, :skill, :s)'),
                    {'uid': uid, 'jid': req.job_id, 'skill': req.skill_name, 's': req.status}
                )

        session.commit()
        return {'success': True, 'message': '已更新'}
    except Exception as e:
        session.rollback()
        raise HTTPException(500, '学习记录保存失败，请稍后重试') from None
    finally:
        session.close()
