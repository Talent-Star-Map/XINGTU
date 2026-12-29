"""岗位数据 + 按技能查询 + 企业统计

@owner: 静怡、议桓（多源异构数据采集+求职端岗位界面+企业端行业报告）
"""

from fastapi import APIRouter, Query, HTTPException
import json
from typing import Literal
from sqlalchemy import or_, func
from sqlalchemy.orm import load_only
from database import get_session, CrawledJob
from services.china_regions import GROUPS, province_for_city
from services.posting_evidence import pay_label, recruitment_filter, source_link
from time_util import fmt

router = APIRouter(prefix='/api/jobs', tags=['jobs'])

DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100


def _like_escape(s: str) -> str:
    """转义 LIKE 通配符，防止用户输入里的 % / _ 被当成通配符（CLAUDE.md 第 27 条）"""
    return s.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


_SUMMARY = load_only(
    CrawledJob.id, CrawledJob.title, CrawledJob.company_name, CrawledJob.city, CrawledJob.area,
    CrawledJob.education, CrawledJob.experience, CrawledJob.skill_tags, CrawledJob.salary_min,
    CrawledJob.salary_max, CrawledJob.source, CrawledJob.source_url, CrawledJob.crawl_time,
)


def _format_job(job: CrawledJob, include_description: bool = True) -> dict:
    """将 CrawledJob ORM 对象转为前端期望的格式（唯一一份映射，避免重复实现漂移）。

    include_description=False 用于列表接口：列表卡片不展示 JD 全文，
    去掉 description 能让列表响应轻量、首屏更快（详情页仍返回全文）。
    """
    data = {
        'id': job.id,
        'title': job.title or '',
        'company': job.company_name or '',
        'location': f'{job.city or ""}{job.area or ""}'.strip(),
        'salary': pay_label(job.salary_min, job.salary_max),
        'education': job.education or '',
        'experience': job.experience or '',
        'status': 'active',
        'skills': [tag for tag in job.skill_tags if isinstance(tag, str) and tag.strip()]
                  if isinstance(job.skill_tags, list) else [],
        'source': job.source or '',
        'collected_at': fmt(job.crawl_time, '%Y-%m-%d'),
        'has_source_link': bool(source_link(job.source_url)),
    }
    if include_description:
        data['description'] = job.job_description or ''
    return data


def load_all_jobs(include_description: bool = False) -> list[dict]:
    """实时从数据库读取全部岗位（data_type=1）。

    注意：不要在模块导入期缓存结果。爬虫会持续写入新岗位，
    缓存成常量会导致「前端看得到新岗位、点诊断却 404」。

    include_description 默认 False：匹配/推荐/交叉验证/技能频率统计
    都只用 skills/source 等字段，不读 JD 全文能显著减小内存与传输量。
    """
    session = get_session()
    try:
        query = session.query(CrawledJob).filter(recruitment_filter())
        if not include_description:
            query = query.options(_SUMMARY)
        return [_format_job(j, include_description=include_description) for j in query]
    finally:
        session.close()


def load_job_by_id(job_id: int) -> dict | None:
    """按 id 实时查询单个岗位"""
    session = get_session()
    try:
        job = session.query(CrawledJob).filter(
            CrawledJob.id == job_id, recruitment_filter()
        ).first()
        return _format_job(job) if job else None
    finally:
        session.close()


def load_jobs_by_ids(job_ids: list[int], *, include_description: bool = True) -> list[dict]:
    """按 id 批量查询，保持传入顺序"""
    if not job_ids:
        return []
    session = get_session()
    try:
        query = session.query(CrawledJob).filter(
            CrawledJob.id.in_(job_ids), recruitment_filter()
        )
        if not include_description:
            query = query.options(_SUMMARY)
        by_id = {r.id: _format_job(r, include_description) for r in query}
        return [by_id[i] for i in job_ids if i in by_id]
    finally:
        session.close()


@router.get('/stats')
def job_stats(company: str = Query('')):
    """企业岗位统计 — 传 company 过滤公司名"""
    session = get_session()
    try:
        query = session.query(CrawledJob).filter(recruitment_filter())
        if company:
            query = query.filter(CrawledJob.company_name == company)
        total = query.with_entities(func.count(CrawledJob.id)).scalar()
        return {'success': True, 'data': {'total': total, 'active': total, 'closed': 0, 'draft': 0, 'company': company}}
    finally:
        session.close()


@router.get('/locations')
def job_locations():
    """Offer only the cities and districts present in the searchable catalog."""
    with get_session() as session:
        places = session.query(CrawledJob.city, CrawledJob.area).filter(
            recruitment_filter(), CrawledJob.city != ''
        ).distinct().all()
    cities = {}
    for city, area in places:
        city = (city or '').strip().removesuffix('市')
        if not city:
            continue
        districts = cities.setdefault(city, set())
        if (area or '').strip():
            districts.add(area.strip())
    return {'success': True, 'data': [
        {'province': province_for_city(city) or '', 'city': city, 'districts': sorted(districts)}
        for city, districts in sorted(cities.items())
    ]}


@router.get('')
def list_jobs(
    keyword: str = Query(''),
    skill: str = Query(''),
    city: str = Query(''),
    company: str = Query(''),
    ids: str = Query(''),
    page: int = Query(1, ge=1),
    size: int = Query(DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE),
    sort: Literal['match', 'salary-desc', 'salary-asc'] = 'match',
    province: str = '',
    exact_city: str = '',
    district: str = '',
):
    """岗位列表。

    - keyword: 对 标题/公司/技能 做模糊搜索
    - skill:   精确匹配技能标签（JSON_CONTAINS，避免 java 命中 javascript）
    - city:    城市/地区模糊匹配
    - ids:     逗号分隔的 id 列表，用于按推荐结果取岗位详情
    """
    # ids 模式：忽略分页与筛选
    if ids:
        try:
            id_list = [int(x) for x in ids.split(',') if x.strip()]
        except ValueError:
            raise HTTPException(400, 'ids 参数格式错误')
        if len(id_list) > MAX_PAGE_SIZE:
            raise HTTPException(400, f'一次最多查询 {MAX_PAGE_SIZE} 个岗位')
        jobs = load_jobs_by_ids(id_list)
        return {'success': True, 'data': jobs, 'total': len(jobs), 'page': 1, 'size': len(jobs)}

    session = get_session()
    try:
        query = session.query(CrawledJob).filter(recruitment_filter())

        if keyword:
            kw = _like_escape(keyword.strip())
            if kw:
                like = f'%{kw}%'
                query = query.filter(or_(
                    CrawledJob.title.like(like),
                    CrawledJob.company_name.like(like),
                    CrawledJob.skill_tags.like(like),
                ))

        if skill:
            # 精确匹配数组元素，杜绝子串误命中
            query = query.filter(
                func.json_contains(CrawledJob.skill_tags, json.dumps(skill, ensure_ascii=False))
            )

        if city:
            c = _like_escape(city.strip())
            if c:
                like = f'%{c}%'
                query = query.filter(or_(CrawledJob.city.like(like), CrawledJob.area.like(like)))

        # The legacy city search is fuzzy. The picker must disambiguate names
        # shared by several cities, such as 朝阳区.
        if province:
            if province not in GROUPS:
                raise HTTPException(400, '请选择有效省份')
            names = GROUPS[province].split()
            query = query.filter(func.trim(CrawledJob.city).in_(names + [name + '市' for name in names]))
        if exact_city:
            name = exact_city.strip().removesuffix('市')
            query = query.filter(func.trim(CrawledJob.city).in_([name, name + '市']))
        if district:
            if not exact_city:
                raise HTTPException(400, '选择区县时请先选择城市')
            query = query.filter(func.trim(CrawledJob.area) == district.strip())

        if company:
            query = query.filter(CrawledJob.company_name == company)

        total = query.with_entities(func.count(CrawledJob.id)).scalar()
        if sort in ('salary-desc', 'salary-asc'):
            # Keep undisclosed pay last in either direction; sort before pagination.
            disclosed = (CrawledJob.salary_min >= 1000) & (CrawledJob.salary_max >= CrawledJob.salary_min)
            from sqlalchemy import case
            salary = case((disclosed, CrawledJob.salary_min))
            query = query.order_by(func.coalesce(disclosed, False).desc(),
                                   salary.desc() if sort == 'salary-desc' else salary.asc())
        # Sort narrow keys. MySQL would otherwise carry every JSON tag array and
        # source URL through filesort, even though the user sees only one page.
        keys = query.with_entities(CrawledJob.id).order_by(CrawledJob.crawl_time.desc(), CrawledJob.id)
        page_ids = [job_id for job_id, in keys.offset((page - 1) * size).limit(size)]
        jobs = {}
        if page_ids:
            jobs = {job.id: job for job in session.query(CrawledJob).options(_SUMMARY).filter(
                CrawledJob.id.in_(page_ids), recruitment_filter()
            )}
        return {
            'success': True,
            # 列表不返回 description 全文，首屏更快（详情页走 /api/jobs/{id}）
            'data': [_format_job(jobs[i], include_description=False) for i in page_ids if i in jobs],
            'total': total,
            'page': page,
            'size': size,
        }
    finally:
        session.close()


@router.get('/{job_id}')
def get_job(job_id: int):
    job = load_job_by_id(job_id)
    if not job:
        raise HTTPException(404, '岗位不存在')
    return {'success': True, 'data': job}
