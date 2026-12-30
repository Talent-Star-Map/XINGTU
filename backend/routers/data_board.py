"""企业端「市场数据大屏」接口。

数据范围：
- /overview   市场全景（KPI、城市、领域、薪资、来源与完整率）
- /skills     技能深潜（需求/溢价、共现网络、岗位簇）
- /benchmark  企业岗位 vs 市场对标
- /jobs       图表下钻的岗位明细
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from auth_guard import require_enterprise

from database import Enterprise, Job, get_session
from services.market_board import (
    build_benchmark,
    build_overview,
    build_skills,
    filter_rows,
    get_dataset,
    reference_rows,
)

router = APIRouter(prefix='/api/enterprise/data-board', tags=['enterprise-data-board'], dependencies=[Depends(require_enterprise)])


def _ok(data, message: str = 'ok'):
    return {'success': True, 'data': data, 'message': message}


@router.get('/overview')
def overview(
    city: str = Query(''),
    field: str = Query(''),
    experience: str = Query(''),
    education: str = Query(''),
    salary: str = Query(''),
):
    dataset = get_dataset()
    rows = filter_rows(dataset['rows'], city, field, experience, education, salary)
    return _ok(build_overview(dataset, rows))


@router.get('/skills')
def skills(
    city: str = Query(''),
    field: str = Query(''),
    experience: str = Query(''),
    education: str = Query(''),
    salary: str = Query(''),
):
    dataset = get_dataset()
    rows = filter_rows(dataset['rows'], city, field, experience, education, salary)
    return _ok(build_skills(dataset, rows))


@router.get('/benchmark')
def benchmark(me: dict = Depends(require_enterprise)):
    eid = me['user_id']
    with get_session() as session:
        own_jobs = (
            session.query(Job.id, Job.title, Job.skills_required, Job.location,
                          Job.salary_min, Job.salary_max, Job.experience)
            .filter(Job.enterprise_id == eid, Job.status == 'active')
            .order_by(Job.id)
            .all()
        )
        company_name = session.query(Enterprise.company_name).filter(Enterprise.id == eid).scalar()
    return _ok(build_benchmark(get_dataset(), own_jobs, company_name or ''))


@router.get('/jobs')
def board_jobs(
    me: dict = Depends(require_enterprise),
    reference_job: int | None = Query(None, ge=1),
    city: str = Query(''),
    field: str = Query(''),
    experience: str = Query(''),
    education: str = Query(''),
    salary: str = Query(''),
    skill: str = Query(''),
    also_skill: str = Query(''),
    cluster_id: int = Query(0),
    limit: int = Query(20, ge=1, le=100),
):
    reference = None
    if reference_job is not None:
        with get_session() as session:
            reference = session.query(Job.title, Job.skills_required).filter(
                Job.id == reference_job, Job.enterprise_id == me['user_id'], Job.status == 'active'
            ).one_or_none()
        if reference is None:
            raise HTTPException(404, '请选择当前在招岗位')
    dataset = get_dataset()
    scope = reference_rows(dataset, *reference) if reference is not None else dataset['rows']
    rows = filter_rows(scope, city, field, experience, education, salary)
    requested = {tag.casefold() for tag in (skill, also_skill) if tag}
    if requested:
        rows = [r for r in rows if requested.issubset(s.casefold() for s in r['skills'])]
    if cluster_id:
        cluster = next((c for c in dataset['clusters'] if c['id'] == cluster_id), None)
        allowed = set(cluster['job_ids']) if cluster else set()
        rows = [r for r in rows if r['id'] in allowed]

    def visible_skills(tags: list[str]) -> list[str]:
        if not requested or len(tags) <= 8:
            return tags[:8]
        return sorted(tags, key=lambda tag: tag.casefold() not in requested)[:8]

    rows = sorted(rows, key=lambda r: (-(r['salary_mid'] or 0), r['title']))
    items = [{
        'id': r['id'],
        'title': r['title'],
        'company': r['company'],
        'city': r['city'],
        'field': r['field'],
        'salary_min': r['salary_min'],
        'salary_max': r['salary_max'],
        'salary_mid_k': round(r['salary_mid'] / 1000, 1) if r['salary_mid'] else None,
        'education': r['education'],
        'experience': r['experience'],
        'skills': visible_skills(r['skills']),
        'source': r['source'],
    } for r in rows[:limit]]

    return _ok({'total': len(rows), 'items': items})
