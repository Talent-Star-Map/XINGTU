"""岗位数据 + 按技能查询 + 企业统计

@owner: 静怡、议桓（多源异构数据采集+求职端岗位界面+企业端行业报告）
"""

import logging
import re
from datetime import datetime, timedelta, timezone
from functools import lru_cache

from fastapi import APIRouter, Query, HTTPException, Request, Response
from typing import Literal, NamedTuple
from sqlalchemy import case, exists, func, literal, or_
from sqlalchemy.orm import load_only
from sqlalchemy.exc import SQLAlchemyError
from services import direct_jobs
from database import engine, get_session, CrawledJob
from services.china_regions import GROUPS, province_for_city
from services.posting_evidence import pay_label, recruitment_filter, source_link, technology_filter
from services.skill_claims import technology_pattern, technology_words
from services.public_snapshot import PublicSnapshot
from time_util import CST, fmt

router = APIRouter(prefix='/api/jobs', tags=['jobs'])

DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100


def _like_escape(s: str) -> str:
    """转义 LIKE 通配符，防止用户输入里的 % / _ 被当成通配符（CLAUDE.md 第 27 条）"""
    return s.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


def _tag_matches(session, pattern: str):
    """Match tag values only. JSON columns otherwise use a binary collation."""
    if session.get_bind().dialect.name == 'sqlite':
        tags = func.json_each(CrawledJob.skill_tags).table_valued('type', 'value')
        return exists().select_from(tags).where(
            tags.c.type == 'text', tags.c.value.like(pattern, escape='\\')
        )
    term = literal(pattern).collate('utf8mb4_unicode_ci')
    return func.json_search(CrawledJob.skill_tags, 'one', term).is_not(None)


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


def search_card(card, keyword, words):
    """Name the matching label without changing the job's skill order or the scored evidence."""
    pattern = re.compile(technology_pattern(words)) if words else None
    text = keyword.casefold()
    for skill in card['skills']:
        if (pattern.search(skill) if pattern else text in skill.casefold()):
            return {**card, 'search_skill': skill}
    return card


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


JobPeriod = Literal['7d', '30d']
TimeWindow = tuple[datetime, datetime]


def job_window(period: JobPeriod | None) -> TimeWindow | None:
    """Include today and preceding calendar days in Beijing. Database times are UTC."""
    if not period:
        return None
    now = datetime.now(CST)
    days = 7 if period == '7d' else 30
    start = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=days - 1)
    return start.astimezone(timezone.utc).replace(tzinfo=None), now.astimezone(timezone.utc).replace(tzinfo=None)


_WORD_LIMIT = 4000


class WordPage(NamedTuple):
    latest: int
    total: int
    ids: tuple[int, ...]


@lru_cache(maxsize=24)
def _word_window(words: tuple[str, ...]) -> PublicSnapshot[WordPage]:
    # Keys are predefined alias sets, never raw search text or personal filters.
    return PublicSnapshot(5)


def _latest_id(session):
    return session.query(func.max(CrawledJob.id)).scalar() or 0


def _word_page(words: tuple[str, ...]) -> WordPage | None:
    def read():
        with get_session() as session:
            latest = _latest_id(session)
            query = _scope_query(session, words=words, narrow=False)
            # Computing the exact count reads all matching rows. Avoid a random
            # table lookup for every entry of the optional recent-order index.
            query = query.with_hint(CrawledJob, 'USE INDEX (PRIMARY)', dialect_name='mysql')
            hits = query.with_entities(CrawledJob.id, func.count().over()).order_by(
                CrawledJob.crawl_time.desc(), CrawledJob.id
            ).limit(_WORD_LIMIT).all()
            return WordPage(latest, hits[0][1] if hits else 0, tuple(row[0] for row in hits))

    page = _word_window(words).get(read)
    # An append may change any page, including a query with no previous hits.
    with get_session() as session:
        return page if _latest_id(session) == page.latest else None


def _scope_query(session, *, keyword='', province='', exact_city='', district='', window=None, words=(), narrow=True):
    query = session.query(CrawledJob).filter(recruitment_filter())

    if words:
        matches = technology_filter(session, words, CrawledJob.title, CrawledJob.company_name,
                                    CrawledJob.skill_tags, json_tags=True)
        page = _word_window(words).peek() if narrow else None
        if page is not None and page.total <= len(page.ids):
            query = query.filter(or_(CrawledJob.id > page.latest, CrawledJob.id.in_(page.ids)))
        # Check edits and withdrawals even within the five-second window.
        query = query.filter(matches)
    elif keyword:
        like = f'%{_like_escape(keyword)}%'
        query = query.filter(or_(
            CrawledJob.title.like(like, escape='\\'),
            CrawledJob.company_name.like(like, escape='\\'),
            _tag_matches(session, like),
        ))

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

    if window:
        query = query.filter(CrawledJob.crawl_time.between(*window))
    return query


def market_scope_ids(**scope) -> set[int]:
    with get_session() as session:
        return {i for i, in _scope_query(session, **scope).with_entities(CrawledJob.id)}


def load_jobs_by_ids(job_ids: list[int], *, include_description: bool = True, scope=None) -> list[dict]:
    """按 id 批量查询，保持传入顺序"""
    if not job_ids:
        return []
    session = get_session()
    try:
        query = _scope_query(session, narrow=False, **(scope or {})).filter(CrawledJob.id.in_(job_ids))
        if not include_description:
            query = query.options(_SUMMARY)
        by_id = {r.id: _format_job(r, include_description) for r in query}
        return [by_id[i] for i in job_ids if i in by_id]
    finally:
        session.close()


# The landing page and the first few plain browse pages ask the same question.
# Share only the count and first ids briefly. Always re-read the job cards.
_landing = PublicSnapshot[tuple](5)


def _landing_jobs():
    def read():
        with get_session() as session:
            q = session.query(CrawledJob.id).filter(recruitment_filter())
            total = q.with_entities(func.count(CrawledJob.id)).scalar()
            recent = q.order_by(CrawledJob.crawl_time.desc(), CrawledJob.id).limit(MAX_PAGE_SIZE)
            return total, tuple(job_id for job_id, in recent)
    return _landing.get(read)


@router.get('/stats')
def job_stats(company: str = Query('')):
    """企业岗位统计 — 传 company 过滤公司名"""
    if not company:
        total, _ = _landing_jobs()
    else:
        with get_session() as session:
            total = session.query(func.count(CrawledJob.id)).filter(
                recruitment_filter(), CrawledJob.company_name == company
            ).scalar()
    return {'success': True, 'data': {'total': total, 'active': total, 'closed': 0, 'draft': 0, 'company': company}}


_locations = PublicSnapshot[tuple](15)


def _location_options():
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
    return tuple((province_for_city(city) or '', city, tuple(sorted(districts)))
                 for city, districts in sorted(cities.items()))


@router.get('/locations')
def job_locations():
    """Offer only the cities and districts present in the searchable catalog."""
    return {'success': True, 'data': [
        {'province': province, 'city': city, 'districts': list(districts)}
        for province, city, districts in _locations.get(_location_options)
    ]}


@lru_cache(maxsize=24)
def _public_count(words: tuple[str, ...]) -> PublicSnapshot[int]:
    # Share identical scans in progress. A later search needs a fresh count.
    return PublicSnapshot(0)


CountMode = Literal['exact', 'page', 'only']


@router.get('')
def list_jobs(
    request: Request, response: Response,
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
    direct_page: int = Query(0, ge=0, le=100000),
    period: JobPeriod | None = None,
    smart: bool = False,
    count: CountMode = 'exact',
):
    """岗位列表。

    - count: exact 返回精确分页，page 允许先看本页（有下一页时 total 可为空），only 只取市场岗位数
    - keyword: 对 标题/公司/技能 做模糊搜索
    - smart: 完整技术名按单词和技术别名查找，如 Java 不会命中 JavaScript
    - skill:   完整匹配技能标签，忽略大小写，避免 Java 命中 JavaScript
    - city:    城市/地区模糊匹配
    - period: 最近 7 天或 30 天（含今天），市场按最近采集时间，直招按公开或更新时间
    - ids:     逗号分隔的 id 列表，用于按推荐结果取岗位详情
    """
    if direct_page and getattr(request.state, 'identity', {}).get('role') != 'jobseeker':
        raise HTTPException(403, '请使用求职者账号浏览企业直招')
    window = job_window(period)
    words = technology_words(keyword.strip()) if smart else ()
    result = _market_jobs(keyword, skill, city, company, ids, page, size, sort, province, exact_city, district,
                          window, words, count)
    if smart and keyword.strip() and not ids:
        result['data'] = [search_card(card, keyword.strip(), words) for card in result['data']]
    if window and not ids:
        result['period'] = period
    if count != 'only' and direct_page and page == 1 and not (ids or skill or city or company):
        response.headers['Cache-Control'] = 'private, no-store'
        try:
            with get_session() as session:
                result['direct'] = direct_jobs.search(session, direct_page, keyword.strip(), province,
                                                      exact_city, district, sort, window=window, words=words)
        except SQLAlchemyError:
            # A missing migration must not make previously available market results unreadable.
            logging.getLogger(__name__).warning('Enterprise listings unavailable')
            result['direct'] = {'unavailable': True}
    return result


@lru_cache(maxsize=1)
def _can_page_first(engine) -> bool:
    # This is an optional, manually installed optimization. Before installation
    # a page-only lookup may still scan the whole table, then count it twice.
    if engine.dialect.name != 'mysql':
        return False
    try:
        with engine.connect() as connection:
            keys = connection.exec_driver_sql('SHOW INDEX FROM jobs').mappings()
            parts = sorted((r['Seq_in_index'], r['Column_name'], r['Collation']) for r in keys
                           if r['Key_name'] == 'ix_jobs_market_recent' and r.get('Visible', 'YES') == 'YES')
        return parts[:3] == [(1, 'data_type', 'A'), (2, 'crawl_time', 'D'), (3, 'id', 'A')]
    except SQLAlchemyError:
        logging.getLogger(__name__).warning('Could not inspect job order index, using exact pagination')
        return False


_RECENT_PROBE = 2048


def _ordered_ids(query, offset, size):
    return query.with_entities(CrawledJob.id).order_by(
        CrawledJob.crawl_time.desc(), CrawledJob.id
    ).offset(offset).limit(size + 1)


def _recent_probe(query, offset, size):
    """Return a proven page or None when a wider search is needed."""

    # Looking up titles and JSON via a secondary index is fast for common
    # searches but expensive for a miss. A partial prefix proves that this
    # page is full only when we find the following row too.
    if offset + size < _RECENT_PROBE:
        boundary = query.session.query(CrawledJob.id, CrawledJob.crawl_time).filter(
            recruitment_filter()
        ).order_by(CrawledJob.crawl_time.desc(), CrawledJob.id).offset(_RECENT_PROBE - 1).first()
        if not boundary:
            return _ordered_ids(query, offset, size).all()
        t, i = boundary.crawl_time, boundary.id
        if t is None:
            prefix = or_(CrawledJob.crawl_time.isnot(None), CrawledJob.id <= i)
        else:
            prefix = or_(CrawledJob.crawl_time > t, (CrawledJob.crawl_time == t) & (CrawledJob.id <= i))
        rows = _ordered_ids(query.filter(prefix), offset, size).all()
        if len(rows) > size:
            return rows
    return None


def _first_word_ids(words, size, probe):
    if probe and _word_window(words).peek() is None:
        with get_session() as session:
            rows = _recent_probe(_scope_query(session, words=words, narrow=False), 0, size)
            if rows is not None:
                return (None if len(rows) > size else len(rows)), tuple(r.id for r in rows)
    # Readers of an uncommon term share the same full search across both
    # list sizes. Release the probe connection before joining an in-flight read.
    hits = _word_page(words)
    return (hits.total, hits.ids) if hits is not None else None


def _page_ids(query, offset, size, sort, first, search_text):
    if first:
        rows = _recent_probe(query, offset, size) if search_text else _ordered_ids(query, offset, size).all()
        if rows is None:
            rows = _ordered_ids(query, offset, size).with_hint(
                CrawledJob, 'USE INDEX (PRIMARY)', dialect_name='mysql'
            ).all()
        total = None if len(rows) > size else offset + len(rows)
        ids = [row.id for row in rows[:size]]
    else:
        # Sort only the keys, without carrying descriptions into the temporary table.
        columns = [CrawledJob.id, CrawledJob.crawl_time, func.count().over().label('matched')]
        if sort != 'match':
            disclosed = (CrawledJob.salary_min >= 1000) & (CrawledJob.salary_max >= CrawledJob.salary_min)
            columns.append(case((disclosed, CrawledJob.salary_min)).label('pay'))
        hits = query.with_entities(*columns).subquery().c
        keys = query.session.query(hits.id, hits.matched)
        if sort != 'match':
            keys = keys.order_by(hits.pay.is_(None), hits.pay.desc() if sort == 'salary-desc' else hits.pay.asc())
        rows = keys.order_by(hits.crawl_time.desc(), hits.id).offset(offset).limit(size).all()
        ids = [row.id for row in rows]
        total = rows[0].matched if rows else 0
    if not ids and offset:
        total = query.order_by(None).with_entities(func.count(CrawledJob.id)).scalar()
    return ids, total


def _market_jobs(keyword, skill, city, company, ids, page, size, sort, province, exact_city, district,
                 window=None, words=(), count='exact'):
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

    keyword, skill, city = keyword.strip(), skill.strip(), city.strip()
    offset = (page - 1) * size
    first = count == 'page' and sort == 'match' and _can_page_first(engine)
    global_scope = not any((window, skill, city, company, province, exact_city, district))
    simple = global_scope and count != 'only' and sort == 'match'
    cached = None
    if simple and not first and not keyword and offset + size <= MAX_PAGE_SIZE:
        cached = _landing_jobs()
    # A withdrawal before the offset shifts every subsequent page.
    # Only the first technology page can be checked without scanning earlier results.
    elif simple and words and page == 1 and size <= _WORD_LIMIT:
        cached = _first_word_ids(words, size, first)
    if cached is not None:
        total, recent = cached
        requested = recent[offset:offset + size]
        # Only ids/counts are shared. Re-evaluate both membership and public
        # visibility on current rows, refilling a short page through live SQL.
        cards = load_jobs_by_ids(list(requested), include_description=False, scope={'words': words})
        if len(cards) == len(requested):
            return {'success': True, 'data': cards, 'total': total, 'page': page, 'size': size,
                    **({'has_more': total is None or total > size} if first else {})}

    session = get_session()
    try:
        query = _scope_query(session, keyword=keyword, province=province, exact_city=exact_city,
                             district=district, window=window, words=words, narrow=count != 'only' and not first)

        if skill:
            query = query.filter(_tag_matches(session, _like_escape(skill)))

        if city:
            like = f'%{_like_escape(city)}%'
            query = query.filter(or_(CrawledJob.city.like(like, escape='\\'),
                                     CrawledJob.area.like(like, escape='\\')))

        if company:
            query = query.filter(CrawledJob.company_name == company)

        if count == 'only':
            def read_count():
                return query.with_entities(func.count(CrawledJob.id)).scalar()

            # Only unrestricted browse and dictionary terms are public keys.
            # No connection has been checked out by waiting readers.
            if global_scope and (not keyword or words):
                total = _public_count(words).get(read_count)
            else:
                total = read_count()
            return {'success': True, 'data': [], 'total': total, 'page': page, 'size': size}
        page_ids, total = _page_ids(query, offset, size, sort, first, bool(keyword or skill))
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
            **({'has_more': total is None} if first else {}),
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
