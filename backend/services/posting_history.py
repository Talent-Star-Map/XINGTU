"""Compare successive public versions of one recruitment posting."""
from itertools import groupby
from math import isfinite

from services.jobseeker_visuals import posting_identity
from services.posting_evidence import comparable_pay, pay_label, recruitment_filter, source_link
from services.skill_synonyms import canonical_name
from time_util import fmt

_LIMIT = 120
_FIELDS = ('title', 'city', 'education', 'experience', 'pay')


def _clean(value):
    return value.strip() if isinstance(value, str) else ''


def _version(row):
    fields = row.extraction
    tags = row.skill_tags
    skills = None
    if isinstance(tags, list) and all(isinstance(item, str) for item in tags):
        skills = sorted({canonical_name(s.strip()) for s in tags if s.strip()})
    low, high = fields.get('salary_min'), fields.get('salary_max')
    months = fields.get('salary_months')
    pay = ''
    if all(type(n) in (int, float) and isfinite(n) for n in (low, high)) and comparable_pay(low, high):
        pay = pay_label(low, high)
        if type(months) is int and months > 0:
            pay += f' · {months}薪'
    return {
        'at': fmt(row.observed_at, '%Y-%m-%d %H:%M:%S'),
        'title': _clean(row.title),
        'skills': skills, 'pay': pay,
        **{field: _clean(fields.get(field)) for field in ('city', 'education', 'experience')},
    }


def _summarize(rows):
    """Rows are newest first. Do not choose between conflicting observations."""
    truncated = len(rows) > _LIMIT
    if truncated:
        boundary = rows[_LIMIT].observed_at
        rows = [row for row in rows[:_LIMIT] if row.observed_at > boundary]
    versions = []
    conflicts = 0
    for _, group in groupby(reversed(rows), key=lambda row: row.observed_at):
        first = next(group)
        if any(row.content_hash != first.content_hash for row in group):
            conflicts += 1
            continue
        versions.append((_version(first), _clean(first.extraction.get('method'))))

    events = []
    skipped = 0
    for (before, old_method), (after, method) in zip(versions, versions[1:]):
        same_method = bool(method and method == old_method)
        fields = {key: [before[key], after[key]] for key in _FIELDS
                  if (key == 'title' or same_method) and before[key] and after[key] and before[key] != after[key]}
        added, removed = [], []
        if same_method and before['skills'] is not None and after['skills'] is not None:
            old, new = set(before['skills']), set(after['skills'])
            added, removed = sorted(new - old), sorted(old - new)
        else:
            skipped += 1
        if fields or added or removed:
            events.append({'at': after['at'], 'previous': before['at'], 'fields': fields,
                           'added': added, 'removed': removed})

    return {'count': len(versions), 'first': versions[0][0]['at'] if versions else None,
            'latest': versions[-1][0] if versions else None, 'events': events[::-1],
            'truncated': truncated, 'conflicts': conflicts, 'skipped': skipped}


def load_posting_history(job_id):
    from database import CrawledJob as Job, JobObservation as Obs, get_session
    with get_session() as session:
        job = (session.query(Job.source, Job.source_url, Job.company_name, Job.title)
               .filter(Job.id == job_id, recruitment_filter()).one_or_none())
    if not job:
        return None

    url = source_link(job.source_url)
    data = {'title': job.title, 'company': job.company_name, 'source': job.source, 'url': url}
    if not (url and _clean(job.company_name) and _clean(job.source)):
        return {**data, 'reason': 'incomplete'}
    # Do not hold a second connection while waiting on the shared weekly read.
    identity = posting_identity(job.source, url, job.company_name)
    if not identity:
        return {**data, 'reason': 'unobserved'}
    external_id, through = identity
    if not _clean(external_id):
        return {**data, 'reason': 'ambiguous'}

    with get_session() as session:
        rows = (session.query(Obs.source, Obs.source_job_id, Obs.source_url, Obs.company_name,
                              Obs.observed_at, Obs.title, Obs.extraction, Obs.skill_tags, Obs.content_hash)
                .filter(Obs.source == job.source, Obs.source_job_id == external_id,
                        Obs.source_url == url, Obs.company_name == job.company_name, Obs.observed_at <= through,
                        Obs.extraction['description_scope'].as_string() == 'full_public')
                .order_by(Obs.observed_at.desc(), Obs.id.desc()).limit(_LIMIT + 1).all())
    # MySQL may match distinct paths under a case-insensitive collation.
    if any((r.source, r.source_job_id, r.source_url, r.company_name) !=
           (job.source, external_id, url, job.company_name) or
           r.extraction.get('description_scope') != 'full_public' for r in rows):
        return {**data, 'reason': 'ambiguous'}
    return {**data, **_summarize(rows)}
