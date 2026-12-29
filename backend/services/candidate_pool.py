"""Current, role-scoped recommendations are distinct from durable conversation history."""
from collections import Counter, defaultdict

from fastapi import HTTPException
from sqlalchemy import JSON, func, type_coerce
from sqlalchemy.orm import load_only

from database import Job, Jobseeker, MatchRecord
from services.enterprise_verification import approved
from services.match_engine import (
    JOB_FIELDS, PROFILE_FIELDS, apply_pool_normalization, request_scorer, skill_keys, split_skills,
)
from services.skill_claims import requirements


def removal_block(session, job):
    """The caller holds the posting lock throughout the decision and deletion."""
    if job.status == 'active':
        return '请先在岗位管理中关闭招聘，岗位可以随时重新开放'
    if session.query(MatchRecord.id).filter_by(job_id=job.id).with_for_update().first():
        return '岗位已关联匹配或沟通记录，保留关闭状态即可'
    return None


def candidate_name(record_id):
    return f'候选人 {record_id}'


def active_jobs(session, eid):
    return (session.query(Job).options(load_only(*JOB_FIELDS, Job.status))
            .filter(Job.enterprise_id == eid, Job.status == 'active')
            .order_by(Job.created_at.desc(), Job.id.desc()).all())


def _requirements(jobs):
    return {job.id: skill_keys(job.skills_required, aliases=True)
            for job in jobs if job.status == 'active' and job.skills_required}


def _links_by_candidate(session, eid, job_ids, ids=None, *, counts_only=False):
    """Read each person's current fields once, even across many active jobs.

    Group only the scoped match references. Pool order comes from scores and
    record IDs, never the database's unspecified JSON aggregation order.
    """
    fields = (Jobseeker.skills,) if counts_only else PROFILE_FIELDS
    scope = (Job.enterprise_id == eid, Job.status == 'active', MatchRecord.job_id.in_(job_ids))
    if ids is not None:
        scope += (MatchRecord.id.in_(ids),)
    value = MatchRecord.job_id if counts_only else func.json_array(
        MatchRecord.id, MatchRecord.job_id, MatchRecord.status)
    if len(job_ids) == 1 or ids is not None:
        # For a single posting or a short comparison, avoid a grouped temporary table.
        rows = (session.query(Jobseeker.id, *fields, type_coerce(func.json_array(value), JSON).label('refs'))
                .select_from(MatchRecord)
                .join(Job, Job.id == MatchRecord.job_id)
                .join(Jobseeker, Jobseeker.id == MatchRecord.jobseeker_id)
                .filter(*scope))
    else:
        aggregate = func.json_group_array if session.get_bind().dialect.name == 'sqlite' else func.json_arrayagg
        scoped = (session.query(MatchRecord.jobseeker_id.label('person'),
                                type_coerce(aggregate(value), JSON).label('refs'))
                  .join(Job, Job.id == MatchRecord.job_id)
                  .filter(*scope).group_by(MatchRecord.jobseeker_id).subquery())
        rows = (session.query(Jobseeker.id, *fields, scoped.c.refs)
                .join(scoped, scoped.c.person == Jobseeker.id))
    for row in rows:
        yield row, row.refs


def counts_for_jobs(session, eid, jobs, *, verified=None):
    required = _requirements(jobs)
    if not required or not (approved(session, eid) if verified is None else verified):
        return {}
    counts = Counter()
    for seeker, postings in _links_by_candidate(session, eid, required, counts_only=True):
        skills = skill_keys(seeker.skills)
        counts.update(jid for jid in postings if not required[jid].isdisjoint(skills))
    return counts


def _eligible(session, eid, jobs, ids=None):
    required = _requirements(jobs)
    if not required:
        return
    by_id = {job.id: job for job in jobs}
    for seeker, links in _links_by_candidate(session, eid, required, ids):
        skills = skill_keys(seeker.skills)
        for record, jid, status in links:
            if not required[jid].isdisjoint(skills):
                yield record, by_id[jid], status, seeker, skills


def _project(record, job, status, scores, skills):
    # Only echo the employer's matching tags. Never expose account ids, free-text
    # profile fields or searchable personal details during initial screening.
    return {
        'id': record, 'job_id': job.id, 'job_title': job.title,
        'name': candidate_name(record), 'av': '候',
        'skills': skills, 'match_status': status or 'pending',
        'match': scores['match_score'], 'score_version': scores['score_version'],
        'recommendation_score': scores['ranking_score'],
        'match_breakdown': {dim: scores[dim + '_match']
                            for dim in ('skill', 'exp', 'edu', 'location', 'salary')},
    }


def candidates(session, eid, job_id, keyword, page, size, mode=''):
    jobs = active_jobs(session, eid)
    verified = approved(session, eid)
    selected = [j for j in jobs if job_id is None or j.id == job_id]
    counts = Counter()
    if job_id is not None:
        counts.update(counts_for_jobs(session, eid, [j for j in jobs if j.id != job_id], verified=verified))
    pools = defaultdict(list)
    score = request_scorer()
    if verified:
        for record, job, status, seeker, skills in _eligible(session, eid, selected):
            fit = score(job, seeker)
            pools[job.id].append((fit, record, job, status, skills))
            counts[job.id] += 1

    # Normalize before filtering. A search must never change a person's rank.
    query = keyword.strip().casefold()
    ranked = []
    for pool in pools.values():
        apply_pool_normalization([row[0] for row in pool])
        tags = requirements(split_skills(pool[0][2].skills_required))
        for fit, record, job, status, keys in pool:
            if (mode == 'high' and fit['match_score'] < 85) or (mode == 'pending' and status != 'pending'):
                continue
            skills = [name for key, name in tags.items() if key in keys]
            if query and not any(query in text.casefold() for text in [candidate_name(record), job.title, *skills]):
                continue
            ranked.append((record, job, status, fit, skills))
    ranked.sort(key=lambda row: (-row[3]['ranking_score'], row[0]))
    return {
        'jobs': [{'id': j.id, 'title': j.title, 'status': j.status, 'count': counts[j.id],
                  'configured': bool(skill_keys(j.skills_required, aliases=True))} for j in jobs],
        'verification_required': not verified,
        'candidates': [_project(*row) for row in ranked[(page - 1) * size:page * size]],
        'total': len(ranked), 'page': page, 'size': size,
    }


def compare_inputs(session, eid, ids):
    if not approved(session, eid):
        raise HTTPException(403, '请先在企业资料中完成企业核验')
    if len(set(ids)) != len(ids):
        raise HTTPException(422, '请选择不同的候选人')
    rows = list(_eligible(session, eid, active_jobs(session, eid), ids))
    if len(rows) != len(ids):
        raise HTTPException(409, '候选人列表已更新，请刷新后重新选择')
    if len({job.id for _, job, *_ in rows}) != 1:
        raise HTTPException(422, '请选择同一岗位的候选人进行对比')
    job = rows[0][1]
    labels = requirements(split_skills(job.skills_required))
    score = request_scorer()
    projected = {record: _project(record, job, status, score(job, seeker),
                                  [name for key, name in labels.items() if key in keys])
                 for record, _, status, seeker, keys in rows}
    return [projected[i] for i in ids], {
        'title': job.title, 'skills_required': labels,
        'experience': job.experience or '', 'education': job.education or '',
    }


def summary(session, eid):
    jobs = active_jobs(session, eid)
    verified = approved(session, eid)
    counts = Counter()
    distribution = {'high': 0, 'mid': 0, 'low': 0}
    people, pending = set(), set()
    if verified:
        score = request_scorer()
        for _, job, status, seeker, _ in _eligible(session, eid, jobs):
            fit = score(job, seeker)['match_score']
            distribution['high' if fit >= 85 else 'mid' if fit >= 60 else 'low'] += 1
            people.add(seeker.id)
            counts[job.id] += 1
            if status == 'pending':
                pending.add(seeker.id)
    return {
        'active_jobs': len(jobs), 'total_candidates': len(people),
        'high_match': distribution['high'], 'pending_count': len(pending),
    }, distribution, counts, verified
