"""
人岗匹配 API

POST /api/match/analyze    单个岗位的匹配诊断
POST /api/match/recommend  同一评分口径的候选岗位
DELETE /api/match/cache    清理当前用户的匹配结果缓存，保留简历和个人资料

@owner: 我和吴家（新岗位发现+求职端趋势+企业端市场洞察）
"""

from auth_guard import request_token
from fastapi import APIRouter, Query, HTTPException, Depends
from pydantic import BaseModel, Field
from typing import Optional
import os, re, json, glob, logging
from datetime import datetime, timezone
from collections import Counter

from database import get_session, get_user_model_by_role
# 跨模块引用：routers/services 已分目录
from routers.jobs import JobPeriod, job_window, load_job_by_id, load_jobs_by_ids, market_scope_ids, search_card
from services.job_market import current_market, learning_frequencies, build_market
from services.match_cache import MatchCache
from services.match_analyzer import compute_match_score, extract_profile_features, SCORE_VERSION
from services.skill_claims import family, split_labels, technology_words
from services.match_contract import complete_profile, cache_fingerprint

router = APIRouter(prefix='/api/match', tags=['match'])
logger = logging.getLogger(__name__)

# uploads 目录在 backend/ 根，不在 routers/，需向上跳一层
UPLOAD_DIR = os.path.join(os.path.dirname(__file__), '..', 'uploads')
MATCH_CACHE_DIR = os.path.join(os.path.dirname(__file__), '..', 'match_cache')
_results = MatchCache()


def _remember_diagnosis(user_id: int, job: dict, result: dict) -> None:
    """诊断成功后写入 diagnosis_history，供能力图谱读取。写入失败不阻断诊断结果。"""
    skills = result.get('skills') or {}
    have = skills.get('have') or []
    miss = skills.get('miss') or []
    try:
        from routers.learning_api import record_diagnosis
        history_id = record_diagnosis(
            user_id,
            job_id=int(job['id']),
            job_title=job.get('title') or '',
            job_company=job.get('company') or '',
            job_location=job.get('location') or '',
            job_salary=job.get('salary') or '',
            overall=float(result.get('overall') or 0),
            grade=str(result.get('grade') or ''),
            have_count=len(have),
            miss_count=len(miss),
            skills=skills,
            phases=result.get('phases') or [],
            recommendations=result.get('recommendations') or [],
        )
        if history_id:
            result['history_id'] = history_id
    except Exception:
        logger.exception('保存诊断历史失败')


# ──────────────────────────────────────────────
# 请求/响应 schema
# ──────────────────────────────────────────────

class AnalyzeReq(BaseModel):
    job_id: int
    # 优先使用显式技能列表：直接是结构化的，不必对假文本跑一遍 LLM
    skills: list[str] = Field(default_factory=list)
    resume_text: Optional[str] = None
    use_profile_skills: bool = True
    use_parsed_resume_cache: bool = True


# ──────────────────────────────────────────────
# 主分析入口
# ──────────────────────────────────────────────

def _profile(req, user, user_id):
    """Explicit input, then user-approved fallbacks shared by both endpoints."""
    skills = [s.strip() for s in req.skills or [] if s.strip()]
    source = 'skill_list'
    if not skills and req.resume_text and req.resume_text.strip():
        profile = extract_profile_features(req.resume_text, 'resume_text')
        return complete_profile(profile, user) if profile.get('skills') else None
    if not skills and getattr(req, 'use_parsed_resume_cache', True):
        files = [f for f in glob.glob(os.path.join(UPLOAD_DIR, 'resumes', f'{user_id}_*.json'))
                 if not os.path.islink(f) and os.path.isfile(f[:-5]) and not os.path.islink(f[:-5])]
        if files:
            try:
                with open(max(files, key=os.path.getmtime), encoding='utf-8') as file:
                    cached = json.load(file).get('skills')
                if isinstance(cached, list):
                    skills = [s.strip() for s in cached if isinstance(s, str) and s.strip()]
                    source = 'resume_cache'
            except (OSError, ValueError, AttributeError):
                pass
    if not skills and getattr(req, 'use_profile_skills', True):
        skills = split_labels(user.skills)
        source = 'profile_field'
    if not skills:
        return None
    profile = extract_profile_features(skills, 'skill_list')
    profile['raw_source'] = source
    return complete_profile(profile, user)


@router.post('/analyze')
def api_match_analyze(req: AnalyzeReq, token: str = Depends(request_token)):
    # 1. 鉴权
    from database import verify_token
    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))

    user_id = payload['user_id']
    role = payload.get('role', 'jobseeker')
    if role != 'jobseeker':
        raise HTTPException(403, '需要求职者身份')

    # 2. 加载岗位（实时查库，不用启动期的静态快照）
    job = load_job_by_id(req.job_id)
    if not job:
        raise HTTPException(404, '岗位不存在')

    if not job.get('skills'):
        return {'success': False, 'code': 'NO_JOB_SKILLS', 'message': '该岗位尚未标注技能，暂时无法计算匹配度。'}

    Model = get_user_model_by_role(role)
    session = get_session()
    try:
        user = session.query(Model).filter(Model.id == user_id).first()
    finally:
        session.close()
    if not user:
        raise HTTPException(404, '用户不存在')

    profile = _profile(req, user, user_id)
    if profile is None:
        return {
            'success': False,
            'code': 'NO_PROFILE',
            'message': '无可用技能数据。请先在个人主页上传简历或在个人资料中填写技能字段',
            'data': {'has_profile': False},
        }

    key = cache_fingerprint(profile, job, user_id=user_id)
    result = _results.get(user_id, key)
    if result is None:
        result = compute_match_score(profile, job, frequency_loader=learning_frequencies)
        result.update(has_profile=True, cache_hit=False, computed_at=datetime.now(timezone.utc).isoformat())
        _results.put(user_id, key, result)
    else:
        result['cache_hit'] = True
    _remember_diagnosis(user_id, job, result)
    return {'success': True, 'data': result}


class RecommendReq(BaseModel):
    smart: bool = False
    keyword: str = Field(default='', max_length=256)
    province: str = Field(default='', max_length=64)
    exact_city: str = Field(default='', max_length=64)
    district: str = Field(default='', max_length=64)
    period: JobPeriod | None = None
    n: int = Field(default=5, ge=1, le=50, description='返回数量')
    skills: list[str] = Field(default_factory=list)
    resume_text: str | None = None


def _recommendations(scores, n):
    """Keep the best fit. Spread similar options without changing any score."""
    ranked = sorted(scores, key=lambda s: (
        s['overall'], s['matched_count'], bool(s['job'].get('has_source_link')),
        s['job'].get('collected_at') or '', -s['job_id']), reverse=True)
    if len(ranked) <= n:
        return ranked

    # Do not group all JavaScript roles (or all Java roles) by their first
    # four characters. Defer repeated titles, then fill from the same list.
    cap = max(n // 3, 3)
    def role(row):
        return re.split(r'[(（\[【]', row['title'] or '', maxsplit=1)[0].strip().casefold()

    chosen = ranked[:n]
    titles = {row['job_id']: role(row) for row in ranked}
    seen = Counter(titles[r['job_id']] for r in chosen)
    pending = list(range(n - 1, 0, -1))
    # Within a small band, favor distinct roles and more than one supported
    # skill. Always protect the best fit and keep displayed scores intact.
    max_thin = (n + 1) // 2
    thin = sum(r['matched_count'] == 1 for r in chosen)
    for other in ranked[n:]:
        title = titles[other['job_id']]
        if seen[title] >= cap:
            continue
        if max(seen.values()) <= cap and thin <= max_thin:
            break
        for i in pending:
            row = chosen[i]
            if row['overall'] - other['overall'] > 10:
                continue
            old = titles[row['job_id']]
            stronger = row['matched_count'] == 1 and other['matched_count'] > 1
            if seen[old] > cap or (thin > max_thin and stronger):
                pending.remove(i)
                chosen[i] = other
                seen[old] -= 1
                seen[title] += 1
                thin += (other['matched_count'] == 1) - (row['matched_count'] == 1)
                break
    chosen_ids = {row['job_id'] for row in chosen}
    return [row for row in ranked if row['job_id'] in chosen_ids]


@router.post('/recommend')
def api_match_recommend(
    req: RecommendReq,
    n: Optional[int] = Query(None, ge=1, le=50),
    token: str = Depends(request_token),
):
    """推荐岗位 Top N（支持传入技能列表或 resume_text）

    n 兼容两种传法：query `?n=10`（前端在用）或 body `{"n": 10}`；
    都缺省时用 RecommendReq 的默认值。
    """
    from database import verify_token
    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))

    user_id = payload['user_id']
    role = payload.get('role', 'jobseeker')
    if role != 'jobseeker':
        raise HTTPException(403, '需要求职者身份')

    model = get_user_model_by_role(role)
    session = get_session()
    try:
        person = session.query(model).filter(model.id == user_id).first()
    finally:
        session.close()
    if not person:
        raise HTTPException(404, '用户不存在')

    profile = _profile(req, person, user_id)
    if not profile:
        return {'success': False, 'code': 'NO_PROFILE', 'data': [], 'message': '无可用技能数据'}

    n = n or req.n
    market = current_market()
    scope = dict(keyword=req.keyword.strip(), province=req.province, exact_city=req.exact_city,
                 district=req.district, window=job_window(req.period),
                 words=technology_words(req.keyword.strip()) if req.smart else ())
    if any(scope.values()):
        # Apply the same constraints as browsing *before* limiting the candidates.
        # Recheck the live rows and never put a user's search terms in a shared index.
        allowed = market_scope_ids(**scope)
        ids = market.shortlist(profile, allowed=allowed)
        fresh = load_jobs_by_ids(ids, include_description=False, scope=scope)
        coverage = {'total': len(allowed), 'tagged': sum(i in market.sizes for i in allowed)}
    else:
        lookup = (market.generation, cache_fingerprint(profile))
        ids = _results.get(user_id, lookup)
        if ids is None:
            ids = market.shortlist(profile)
            _results.put(user_id, lookup, ids)
        fresh = load_jobs_by_ids(ids, include_description=False)
        coverage = {'total': market.total, 'tagged': market.tagged}
    # An edit during the short indexing window can remove the last skill in
    # common. Never recommend it just because its previous version qualified.
    live = build_market((job['id'], job['skills']) for job in fresh)
    by_id = {job['id']: job for job in fresh}
    candidate_jobs = [by_id[i] for i in live.candidates(profile['skills'])]
    # Only inputs that affect these scores belong in the cache key.
    relevant = {family(tag) for job in candidate_jobs for tag in job['skills']}
    popularity = {tag: market.popularity.get(tag, 0.0) for tag in relevant}
    key = cache_fingerprint(profile, candidate_jobs, user_id=user_id, n=n, popularity=popularity)
    response = {'success': True, 'score_version': SCORE_VERSION,
                'coverage': coverage, 'filters_applied': any(scope.values())}
    def finish(rows, hit):
        # Two searches can lead to identical scored cards but highlight different skills.
        if req.smart and scope['keyword']:
            rows = [{**r, 'job': search_card(r['job'], scope['keyword'], scope['words'])} for r in rows]
        return {**response, 'data': rows, 'cache_hit': hit}

    cached = _results.get(user_id, key)
    if cached is not None:
        return finish(cached, True)

    scores = []
    for job in candidate_jobs:
        result = compute_match_score(profile, job, skill_popularity=popularity)
        have_skills = [s["skill"] for s in result["skills"]["have"]]
        order = {"high": 0, "medium": 1, "low": 2}
        missing = sorted(result["skills"]["miss"], key=lambda s: order[s["priority"]])
        miss_high = [s["skill"] for s in missing]
        total = len(have_skills) + len(missing)
        reason = f"资料覆盖 {len(have_skills)}/{total} 项技能"
        if miss_high:
            reason += f"，待补充或确认{'、'.join(miss_high[:2])}"
        scores.append({
            "job_id": job["id"],
            "job": job,
            "title": job["title"],
            "company": job["company"],
            "salary": job.get("salary", ""),
            "location": job.get("location", ""),
            "overall": result["overall"],
            "grade": result["grade"],
            "matched_count": len(result["skills"]["have"]),
            "matched_skills": have_skills[:5],
            "job_skill_count": total,
            "top_missing": miss_high[:3],
            "recommend_reason": reason,
            "matched_skills_full": have_skills,
            "missing_skills_full": [s['skill'] for s in result['skills']['miss']],
            "dimensions": result['dims'],
        })

    result_data = _recommendations(scores, n)
    _results.put(user_id, key, result_data)
    return finish(result_data, False)


@router.delete('/cache')
def api_clear_cache(token: str = Depends(request_token)):
    from database import verify_token
    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))

    user_id = payload['user_id']
    # Reject a role mismatch before touching user-id-keyed files.
    if payload.get('role') != 'jobseeker':
        raise HTTPException(403, '需要求职者身份')
    deleted = []

    # 删除匹配缓存
    for f in glob.glob(os.path.join(MATCH_CACHE_DIR, f'{user_id}_*.json')):
        try:
            os.remove(f)
            deleted.append(os.path.basename(f))
        except OSError:
            logger.warning('旧版匹配缓存清理失败')

    count = len(deleted) + _results.clear_user(user_id)
    return {
        'success': True,
        'message': f'已清理 {count} 条匹配缓存',
        'data': {'deleted_count': count},
    }
