"""管理员数据看板聚合接口。

五个只读端点供管理端数据大屏取数。

    /overview  — 全局规模 + 今日/近 7 日/近 30 日新增
    /trend     — 按天的新增曲线（求职者/企业/企业岗位/简历）
    /jobs      — 平台岗位画像（城市、薪资、学历、经验、来源、技能热度）
    /funnel    — 各项活动覆盖的去重求职者数
    /resumes   — 简历中心运营（模板使用、区块完整度、分享访问）

两个口径上的注意点：
1. `jobs`（爬虫采集）和 `enterprise_jobs`（企业发布）是两张表，统计必须分开报，
   否则「平台岗位数」会把 600 多条采集岗位漏掉，看起来平台只有十来条岗位。
2. 库里的时间字段是 UTC（MySQL 服务器时区就是 UTC），按天聚合必须先转北京时间，
   否则日界整体偏 8 小时——凌晨 0~8 点产生的数据会被算到前一天。
"""

from collections import Counter, OrderedDict
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import JSON, case, column, func, select, table, text, type_coerce
from services.enterprise_verification import current_company_matches
from services.public_snapshot import PublicSnapshot
from services.market_board import parse_skills
from services.resume_profile import ORIGIN_KEY, _filled
from services.posting_evidence import recruitment_filter, comparable_pay

from database import (
    get_session, Jobseeker, Enterprise, Job, MatchRecord, Message, SkillResource,
    Resume, ResumeSection, ResumeTemplate, ResumeShare, CrawledJob, EnterpriseVerification,
)
from routers.admin import require_admin
from time_util import to_local

router = APIRouter(
    prefix='/api/admin/analytics',
    tags=['admin-analytics'],
    dependencies=[Depends(require_admin)],
)

SECTION_LABELS = OrderedDict([
    ('personal_info', '个人信息'),
    ('summary', '个人简介'),
    ('work_experience', '工作经历'),
    ('education', '教育背景'),
    ('skills', '技能特长'),
    ('projects', '项目经历'),
])

SALARY_BUCKETS = [
    (0, 8000, '8K 以下'),
    (8000, 12000, '8-12K'),
    (12000, 18000, '12-18K'),
    (18000, 25000, '18-25K'),
    (25000, 35000, '25-35K'),
    (35000, 10 ** 9, '35K 以上'),
]


def _ok(data, message='ok'):
    return {'success': True, 'data': data, 'message': message}


def _cst_today_start_utc() -> datetime:
    """北京时间今天 0 点对应的 UTC naive 时间（数据库存的就是 UTC naive）"""
    cst_now = to_local(datetime.utcnow())
    midnight = cst_now.replace(hour=0, minute=0, second=0, microsecond=0)
    return (midnight - timedelta(hours=8)).replace(tzinfo=None)


def _match_counts(session):
    state = func.coalesce(MatchRecord.status, 'pending')
    return dict(session.query(state, func.count()).join(Job, MatchRecord.job_id == Job.id)
                .filter(Job.managed()).group_by(state).all())


def _registration_summary(session, model, today, *, week=False):
    fields = {
        'total': func.count(),
        'today': func.count(case((model.created_at >= today, 1))),
        'month': func.count(case((model.created_at >= today - timedelta(days=29), 1))),
    }
    if week:
        fields['week'] = func.count(case((model.created_at >= today - timedelta(days=6), 1)))
    if model is Job:
        fields['active'] = func.count(case((Job.status == 'active', 1)))
    query = select(*(expr.label(k) for k, expr in fields.items())).select_from(model)
    if model is Job:
        query = query.where(Job.managed())
    return dict(session.execute(query).mappings().one())


def _shares(session):
    links, visits = session.query(func.count(ResumeShare.id), func.sum(ResumeShare.visit_count)).one()
    return links, int(visits or 0)


def _diagnoses():
    return table('diagnosis_history', column('created_at'), column('user_id'))


@router.get('/overview')
def overview():
    with get_session() as session:
        day0 = _cst_today_start_utc()
        by_status = _match_counts(session)
        history = _diagnoses()
        total, week = session.execute(select(
            func.count(), func.count(case((history.c.created_at >= day0 - timedelta(days=6), 1)))
        ).select_from(history)).one()
        links, visits = _shares(session)
        jobs = _registration_summary(session, Job, day0)
        crawled, articles = session.query(
            func.count(case((recruitment_filter(), 1))),
            func.count(case((CrawledJob.data_type == 2, 1))),
        ).one()
        verified = session.query(EnterpriseVerification).join(Enterprise).filter(
            EnterpriseVerification.status == 'approved', current_company_matches(session)
        ).count()
        return _ok({
            'jobseekers': _registration_summary(session, Jobseeker, day0, week=True),
            'enterprises': {**_registration_summary(session, Enterprise, day0), 'verified':verified},
            'jobs': {
                'enterprise_total': jobs['total'], 'enterprise_active': jobs['active'],
                'crawled': crawled, 'articles': articles, 'today': jobs['today'], 'month': jobs['month'],
            },
            'resumes': {**_registration_summary(session, Resume, day0), 'shares':links, 'share_visits':visits},
            'matches': {
                'total': sum(by_status.values()), 'by_status': by_status,
                'today': session.query(MatchRecord).join(Job, MatchRecord.job_id == Job.id)
                         .filter(Job.managed(), MatchRecord.created_at >= day0).count(),
            },
            'diagnosis': {'total':total, 'week':week},
            'resources': {'total': session.query(SkillResource).count()},
        })


@router.get('/trend')
def trend(days: int = Query(30, ge=7, le=90)):
    session = get_session()
    try:
        day0 = _cst_today_start_utc()
        start = day0 - timedelta(days=days - 1)
        buckets: OrderedDict[str, dict] = OrderedDict()
        for i in range(days):
            d = (to_local(start) + timedelta(days=i)).date()
            key = d.isoformat()
            buckets[key] = {'date': key, 'jobseeker': 0, 'enterprise': 0, 'job': 0, 'resume': 0}

        def fill(model, field):
            if session.get_bind().dialect.name == 'sqlite':
                day = func.date(model.created_at, '+8 hours')
            else:
                day = func.date(model.created_at + text('INTERVAL 8 HOUR'))
            q = session.query(day, func.count()).filter(model.created_at >= start,
                                                       model.created_at < day0 + timedelta(days=1))
            if model is Job:
                q = q.filter(Job.managed())
            for key, count in q.group_by(day):
                buckets[str(key)][field] = count

        fill(Jobseeker, 'jobseeker')
        fill(Enterprise, 'enterprise')
        fill(Job, 'job')
        fill(Resume, 'resume')

        items = list(buckets.values())
        return _ok({
            'days': days,
            'items': items,
            'totals': {
                'jobseeker': sum(i['jobseeker'] for i in items),
                'enterprise': sum(i['enterprise'] for i in items),
                'job': sum(i['job'] for i in items),
                'resume': sum(i['resume'] for i in items),
            },
        })
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
# 岗位画像（基于爬虫采集的 jobs 表）
# ════════════════════════════════════════════════════════════════════
def _salary_bucket(low, high):
    if not comparable_pay(low, high):
        return None
    mid = (low + high) / 2
    for lo, hi, label in SALARY_BUCKETS:
        if lo <= mid < hi:
            return label
    return SALARY_BUCKETS[-1][2]


_market = PublicSnapshot(ttl=30)


@router.get('/jobs')
def jobs_profile(top: int = Query(10, ge=5, le=30)):
    summary = _market.get(_profile)
    return _ok({**summary, 'city': summary['city'][:top], 'field': summary['field'][:top]})


def _profile():
    session = get_session()
    try:
        rows = session.query(
            CrawledJob.city, CrawledJob.technology_field, CrawledJob.education,
            CrawledJob.experience, CrawledJob.source, CrawledJob.salary_min,
            CrawledJob.salary_max, CrawledJob.skill_tags,
        ).filter(recruitment_filter()).yield_per(512)
        total = 0

        city, field, edu, exp, source = Counter(), Counter(), Counter(), Counter(), Counter()
        salary = Counter()
        skills: dict[str, list] = {}
        memo = {}

        for city_v, field_v, edu_v, exp_v, src_v, low, high, tags in rows:
            total += 1
            for counts, value in ((city, city_v), (field, field_v), (edu, edu_v), (exp, exp_v), (source, src_v)):
                label = (value or '').strip()
                if label:
                    counts[label] += 1
            bucket = _salary_bucket(low, high)
            if bucket:
                salary[bucket] += 1
            # Administrators see ingestion volume, including repeated postings.
            # Within one record use the same aliases and counts as the employer view.
            for name in parse_skills(tags, memo=memo):
                key = name.casefold()
                entry = skills.setdefault(key, [name, 0])
                entry[1] += 1

        def top_list(counter: Counter, limit: int):
            return [{'name': k, 'value': v} for k, v in sorted(counter.items(), key=lambda item: (-item[1], item[0]))[:limit]]

        skill_list = sorted(skills.values(), key=lambda x: (-x[1], x[0]))[:15]
        return {
            'total': total, 'salary_sample': sum(salary.values()),
            'city': top_list(city, 30),
            'field': top_list(field, 30),
            'education': top_list(edu, 8),
            'experience': top_list(exp, 8),
            'source': top_list(source, 8),
            'salary': [
                {'name': label, 'value': salary.get(label, 0)}
                for _, _, label in SALARY_BUCKETS
            ],
            'skills': [{'name': n, 'value': c} for n, c in skill_list],
        }
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
@router.get('/funnel')
def funnel():
    """Distinct registered accounts reached by each activity. Events need not occur in sequence."""
    with get_session() as session:
        history = _diagnoses()
        # Count actual message threads, including direct inquiries, separately from scored matches.
        real_match = (select(MatchRecord.jobseeker_id).join(Job, MatchRecord.job_id == Job.id)
                      .where(Job.managed(), MatchRecord.match_score.isnot(None)))
        sent = select(MatchRecord.jobseeker_id).join(Message, Message.match_record_id == MatchRecord.id)
        events = [
            ('resume', '创建简历', select(Resume.user_id)),
            ('diagnosis', '岗位诊断', select(history.c.user_id)),
            ('match', '获得匹配分', real_match),
            ('communicating', '收到或发送消息', sent),
            ('feedback', '获得企业反馈', select(MatchRecord.jobseeker_id)
             .join(Job, MatchRecord.job_id == Job.id).where(Job.managed(), MatchRecord.status.in_(('accepted','rejected')))),
        ]
        def reach(users):
            return (select(func.count()).select_from(Jobseeker)
                    .where(Jobseeker.id.in_(users)).scalar_subquery())
        total, *counts = session.execute(select(
            select(func.count()).select_from(Jobseeker).scalar_subquery(),
            *(reach(users) for _,_,users in events),
        )).one()
        by_status = _match_counts(session)
        return _ok({
            'unit': 'distinct_jobseekers', 'base': total,
            'steps': [
                {'key': key, 'label': label, 'value': n, 'ratio': round(n / total * 100, 1) if total else 0}
                for (key, label, _), n in zip(events, counts)
            ],
            'status': [{'name': k, 'value': v} for k, v in sorted(by_status.items(), key=lambda x: -x[1])],
        })


@router.get('/resumes')
def resumes():
    session = get_session()
    try:
        day0 = _cst_today_start_utc()
        month_ago = day0 - timedelta(days=29)

        templates = dict(session.query(ResumeTemplate.template_key, ResumeTemplate.name).all())
        key = func.coalesce(func.nullif(Resume.template_key, ''), 'classic')
        tpl_counter = Counter(dict(session.query(key, func.count()).group_by(key).all()))
        total = sum(tpl_counter.values())
        tpl_top = [{
            'key': key,
            'name': templates.get(key, key),
            'value': count,
            'ratio': round(count / total * 100, 1) if total else 0,
        } for key, count in tpl_counter.most_common(8)]

        # 区块填充率：同一份简历的同一类型只算一次
        filled: dict[str, set] = {k: set() for k in SECTION_LABELS}
        generated = set()
        body = ResumeSection.content
        if session.get_bind().dialect.name in ('mysql','mariadb'):
            body = type_coerce(func.json_remove(body, '$.photo', '$.avatar'), JSON)
        sections = (session.query(ResumeSection.resume_id, ResumeSection.section_type, body, ResumeSection.visible)
                    .join(Resume, Resume.id == ResumeSection.resume_id).yield_per(256))
        for rid, stype, content, visible in sections:
            if isinstance(content, dict) and content.get(ORIGIN_KEY):
                generated.add(rid)
            if visible and stype in filled and _filled(content):
                filled[stype].add(rid)
        ai_generated = len(generated)
        section_fill = [{
            'key': stype,
            'label': label,
            'value': len(filled[stype]),
            'rate': round(len(filled[stype]) / total * 100, 1) if total else 0,
        } for stype, label in SECTION_LABELS.items()]

        links, visits = _shares(session)
        top_shared = (session.query(ResumeShare.id, ResumeShare.visit_count)
                      .filter(ResumeShare.visit_count > 0)
                      .order_by(ResumeShare.visit_count.desc(), ResumeShare.id.desc()).limit(5).all())
        return _ok({
            'total': total,
            'month_new': session.query(Resume).filter(Resume.created_at >= month_ago).count(),
            'ai_generated': ai_generated,
            'ai_ratio': round(ai_generated / total * 100, 1) if total else 0,
            'templates': tpl_top,
            'sections': section_fill,
            'shares': {
                'links': links,
                'visits': visits,
                'top': [{
                    'title': f'分享链接 {share_id}', 'value': int(count),
                } for share_id, count in top_shared],
            },
        })
    finally:
        session.close()
