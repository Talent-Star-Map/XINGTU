"""Read-only jobseeker aggregates. Sourced postings only; no synthetic history."""
from collections import Counter, defaultdict
from datetime import date, datetime, timezone, timedelta
import os
from statistics import median
from functools import lru_cache

from services.role_catalog import classify_title, _skill_list
from services.skill_synonyms import canonical_name
from services.china_regions import province_for_city
from services.posting_evidence import comparable_pay, source_link
from services.public_snapshot import PublicSnapshot
from time_util import to_local


_postings = PublicSnapshot[list](40)
_weekly = PublicSnapshot[tuple](55)
_open_source = PublicSnapshot[dict](55)
_heat = PublicSnapshot[list](40)


def percentile(values, fraction):
    ordered = sorted(values)
    index = (len(ordered) - 1) * fraction
    low = int(index)
    return ordered[low] + (ordered[min(low + 1, len(ordered) - 1)] - ordered[low]) * (index - low)


def prepare(rows, family='', experience=''):
    output, seen = [], set()
    normalize = lru_cache(maxsize=4096)(canonical_name)
    for row in rows:
        row = dict(row)
        url = str(row.get('source_url') or '').strip()
        source = str(row.get('source') or '')
        if not source or source == 'ai_discovered' or not source_link(url):
            continue
        identity = (source, url.rstrip('/'))
        if identity in seen:
            continue
        seen.add(identity)
        match = classify_title(row.get('title'))
        if not match or (family and match[0] != family):
            continue
        if experience and experience not in str(row.get('experience') or ''):
            continue
        row['source_url'] = url
        row['family'], row['role'] = match
        row['city'] = str(row.get('city') or '').strip() or '地点未注明'
        row['skills'] = sorted({normalize(s) for s in _skill_list(row.pop('skill_tags', None))})
        low, high = row.get('salary_min'), row.get('salary_max')
        # Monthly RMB as stored by the collector; unknown or invalid values remain missing.
        row['salary_mid_k'] = round((low + high) / 2000, 2) if comparable_pay(low, high) else None
        output.append(row)
    return output


def group_cities(rows):
    cities = defaultdict(list)
    for row in rows:
        cities[row['city']].append(row)
    city_stats = []
    for city, items in cities.items():
        salaries = [r['salary_mid_k'] for r in items if r['salary_mid_k'] is not None]
        city_stats.append({
            'city': city, 'jobs': len(items),
            'companies': len({str(r.get('company_name')).strip() for r in items if r.get('company_name')}),
            'salary_samples': len(salaries),
            'salary_values_k': sorted(salaries),
            'median_salary_k': round(median(salaries), 2) if salaries else None,
            'q1': round(percentile(salaries, .25), 2) if salaries else None,
            'q3': round(percentile(salaries, .75), 2) if salaries else None,
            'minimum': min(salaries) if salaries else None,
            'maximum': max(salaries) if salaries else None,
        })
    return sorted(city_stats, key=lambda c: (-c['jobs'], c['city']))


def aggregate(rows):
    counts = Counter(skill for r in rows for skill in r['skills'])
    latest = max((str(r['crawl_time']) for r in rows if r.get('crawl_time')), default=None)
    return {
        'total_jobs': len(rows), 'companies': len({str(r['company_name']).strip() for r in rows if r.get('company_name')}),
        'salary_samples': sum(r['salary_mid_k'] is not None for r in rows), 'latest_collection': latest,
        'latest_salary_collection': max((str(r['crawl_time']) for r in rows if r['salary_mid_k'] is not None and r.get('crawl_time')), default=None),
        'cities': group_cities(rows),
        'skills': [{'name': name, 'count': count, 'rate': round(100 * count / len(rows), 1)} for name, count in counts.most_common(20)],
        'sources': dict(Counter(r['source'] for r in rows)),
        'family_counts': dict(Counter(r['family'] for r in rows)),
    }


def github_data():
    from pymongo import MongoClient
    uri = os.getenv('MONGO_URI') or os.getenv('MONGODB_URI')
    if not uri:
        return {'status': 'unavailable', 'message': '开源观察暂不可用', 'skills': [], 'history': [], 'repos': []}
    with MongoClient(uri, serverSelectionTimeoutMS=4000, connectTimeoutMS=4000, socketTimeoutMS=8000) as client:
        db = client['xingtu_raw']
        docs = list(db.raw_github_repos.find({}, {'_id': 0, 'primary_language': 1, 'topics': 1, 'stars': 1,
            'source_id': 1, 'url': 1, 'name': 1, 'crawled_at': 1}).sort('crawled_at', -1))
        # Stable repository identity: multiple observations must not multiply popularity.
        unique = {}
        for row in docs:
            if row.get('source_id'):
                unique.setdefault(row['source_id'], row)
        counts = Counter()
        for row in unique.values():
            tags = [row.get('primary_language')] + (row.get('topics') or [])
            counts.update({canonical_name(t) for t in tags if isinstance(t, str) and t.strip()})
        history = list(db.github_daily_snapshots.find({}, {
            '_id': 0, 'date': 1, 'repo_count': 1, 'skills': 1, 'repos': 1, 'source_url': 1
        }).sort('date', -1).limit(60))
        for snapshot in history:
            snapshot['source_url'] = source_link(snapshot.get('source_url'))
            snapshot['repos'] = [{**repo, 'url': source_link(repo.get('url'))}
                                 for repo in snapshot.get('repos') or [] if source_link(repo.get('url'))]
        return {'status': 'available', 'repo_count': len(unique),
                'latest_collection': max((str(r['crawled_at']) for r in unique.values() if r.get('crawled_at')), default=None),
                'skills': [{'name': n, 'count': c} for n, c in counts.most_common(20)],
                'history': sorted(history, key=lambda r: r['date']),
                'repos': [{'name': r.get('source_id'), 'url': source_link(r.get('url')), 'stars': r.get('stars') or 0,
                           'language': r.get('primary_language')} for r in sorted(unique.values(), key=lambda r: r.get('stars') or 0, reverse=True)[:10] if source_link(r.get('url'))],
                'method': '按仓库主语言和Topics标签计数，同一仓库同一标签只计一次；标签不等于已核验的技能要求。'}


def _load_postings():
    from database import get_session
    from sqlalchemy import text
    with get_session() as session:
        rows = session.execute(text("""
            SELECT id,title,source,source_url,company_name,city,skill_tags,experience,
                   salary_min,salary_max,crawl_time
            FROM jobs WHERE data_type = 1 AND source <> 'ai_discovered'
            AND source_url IS NOT NULL AND source_url <> ''
            ORDER BY crawl_time DESC, id DESC
        """)).mappings().all()
    # Deduplicate before applying filters. The newest posting wins even if its
    # previous version had a different title or a lower experience requirement.
    return prepare(rows)


def title_pay():
    """Monthly pay from the same identifiable postings as the city charts."""
    salaries = defaultdict(list)
    for row in _postings.get(_load_postings):
        if row['salary_mid_k'] is not None:
            salaries[row['title']].append(row['salary_mid_k'])
    return sorted(
        ((name, round(sum(pay) / len(pay), 1), len(pay)) for name, pay in salaries.items() if len(pay) >= 2),
        key=lambda r: (-r[1], -r[2], r[0]),
    )


def recent_recruitment_heat():
    def compute():
        today = datetime.now(timezone.utc).replace(tzinfo=None)
        cutoff = today - timedelta(days=30)
        rows = [r for r in _postings.get(_load_postings)
                if r['crawl_time'] and cutoff <= r['crawl_time'] <= today]
        latest = max((str(r['crawl_time']) for r in rows), default=None)
        counts = Counter(s for row in rows for s in row['skills'])
        return [{'name': name, 'type': 'skill', 'hot_score': count, 'mention_count': count,
                 'aliases': [], 'is_real': True, 'sample_count': len(rows),
                 'latest_collection': latest, 'window_days': 30,
                 'method': '近30天可追溯技术招聘样本，同一来源链接去重，每项技能每个岗位计一次。'}
                for name, count in counts.most_common()]
    return _heat.get(compute)


def weekly_counts(observations):
    # The iterator is chronological. Keep only one week of compact skill sets
    # in memory. A later observation of the same posting replaces its tags.
    output = defaultdict(list)
    by_link = {}
    days = defaultdict(set)
    normalize = lru_cache(maxsize=4096)(canonical_name)
    start = None

    def flush():
        buckets = defaultdict(dict)
        for identity, (family, skills) in by_link.items():
            buckets[''][identity] = buckets[family][identity] = skills
        for family, records in buckets.items():
            counts = Counter(skill for skills in records.values() for skill in skills)
            output[family].append({'date': start, 'samples': len(records),
                                   'observed_days': len(days[family]), 'counts': dict(counts)})
        by_link.clear()
        days.clear()

    for source, url, title, observed, tags in observations:
        if not observed or not source or source == 'ai_discovered' or not source_link(url):
            continue
        d = to_local(observed).date()
        week = date.fromordinal(d.toordinal() - d.weekday()).isoformat()
        if week != start:
            flush()
            start = week
        match = classify_title(title)
        identity = (source, url.strip().rstrip('/'))
        if match:
            days[''].add(d)
            days[match[0]].add(d)
            by_link[identity] = match[0], {normalize(t) for t in _skill_list(tags)}
        else:
            by_link.pop(identity, None)
    flush()
    return dict(output)


def _load_weekly():
    from database import get_session, JobObservation as Obs
    # The weekly scan already visits every complete public posting. Retain
    # only the key and cutoff required to look up one posting by its index.
    identities = {}

    def samples(rows):
        for source, url, title, observed, tags, company, external_id in rows:
            if source and url and company and observed:
                key = (source, url, company)
                previous = identities.get(key)
                if previous is None or previous[0] == external_id:
                    identities[key] = (external_id, observed)
                else:
                    # A reused URL cannot be assigned by the title alone.
                    identities[key] = (None, observed)
            yield source, url, title, observed, tags

    with get_session() as session:
        rows = (session.query(Obs.source, Obs.source_url, Obs.title, Obs.observed_at, Obs.skill_tags,
                              Obs.company_name, Obs.source_job_id)
                .filter(Obs.extraction['description_scope'].as_string() == 'full_public')
                .order_by(Obs.observed_at, Obs.id).yield_per(1000))
        return weekly_counts(samples(rows)), identities


def weekly_history(family):
    return _weekly.get(_load_weekly)[0].get(family, [])


def posting_identity(source, url, company):
    return _weekly.get(_load_weekly)[1].get((source, url, company))


def open_source_data():
    try:
        return _open_source.get(github_data)
    except Exception:
        return {'status': 'unavailable', 'message': '暂时无法加载开源数据，可稍后重试', 'skills': [], 'history': [], 'repos': []}


def load_visuals(family='', experience='', city='', skill='', *, market_only=False, evidence_only=False):
    rows = _postings.get(_load_postings)
    prepared = [r for r in rows if (not family or r['family'] == family) and
                (not experience or experience in str(r.get('experience') or ''))]
    scoped = [r for r in prepared if not city or r['city'] == city]
    evidence = [r for r in scoped if not skill or skill in r['skills']]
    sources = {'evidence': [{'id': r['id'], 'title': r['title'], 'city': r['city'], 'company': r['company_name'],
                             'source': r['source'], 'url': r['source_url'], 'skills': r['skills'],
                             'salary_mid_k': r['salary_mid_k'], 'collected_at': str(r['crawl_time']) if r['crawl_time'] else None}
                            for r in evidence[:30]],
               'evidence_total': len(evidence)}
    if evidence_only:
        return sources
    families = sorted({r['family'] for r in rows})
    extra = {}
    if not market_only:
        extra['history'] = [] if city or experience else weekly_history(family)
        extra['github'] = open_source_data()
    regional = []
    province_cities = defaultdict(set)
    for r in scoped:
        province = province_for_city(r['city'])
        if province:
            province_cities[province].add(r['city'])
            regional.append({'city': province, 'salary_mid_k': r['salary_mid_k'],
                             'company_name': r['company_name']})
    return {**extra, **aggregate(scoped), 'families': families, 'city_options': sorted({r['city'] for r in prepared}),
            'provinces': group_cities(regional),
            'unmapped_jobs': len(scoped) - len(regional),
            'province_cities': {name: sorted(cities) for name, cities in province_cities.items()},
            **sources, 'generated_at': datetime.now(timezone.utc).isoformat(),
            'method': '有原始链接且能识别技术职能的招聘记录；按来源与链接去重。薪资为招聘月薪上下限中点，非实际工资。企业数按名称去重，仅代表本次采集样本。',
            'history_note': '技能演化仅使用完整公开正文的真实留存观测；按来源链接每周保留最后一次。至少两个周窗口才绘制河流。城市或经验筛选下，历史字段不足，暂不绘制。'}
