"""Employer openings remain separate from market observations and recommendations."""
from datetime import datetime, timezone
from hashlib import sha256
import json
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import case, func, or_

from database import Enterprise, EnterpriseVerification, Job, JobPublication
from services.china_regions import GROUPS
from services.enterprise_verification import current_company_matches, current_verification, exact_text
from services.match_engine import split_skills
from services.posting_evidence import technology_filter
from time_util import fmt


def publisher(session, eid):
    row = (session.query(Enterprise.company_name, EnterpriseVerification.submission_id)
           .join(EnterpriseVerification, EnterpriseVerification.enterprise_id == Enterprise.id)
           .filter(Enterprise.id == eid, EnterpriseVerification.status == 'approved',
                   current_company_matches(session)).first())
    return {'company': row.company_name, 'approval': row.submission_id} if row else None


def version(job, publication):
    """Detect concurrent editing and withdrawals even within the same database second."""
    fields = [job.id, job.enterprise_id, job.status, job.title, job.description, job.location,
              job.salary_min, job.salary_max, job.salary_range, job.experience, job.education,
              job.skills_required, publication.reference if publication else None]
    return sha256(json.dumps(fields, ensure_ascii=False).encode()).hexdigest()


def listed(job, publication, owner):
    return bool(owner and publication and publication.submission_id == owner['approval']
                and job.status == 'active' and publication.content_version == version(job, publication))


def check_edit(job, publication, req):
    if (req.expected_version or publication or req.publish_as) and req.expected_version != version(job, publication):
        raise HTTPException(409, '岗位内容或展示状态已更新。请保留修改，重新打开岗位后再保存。')


def set_listing(session, enterprise, job, publication, approval):
    if not approval:
        if publication:
            session.delete(publication)
        return None
    current = current_verification(session, enterprise, lock=True)
    if not current or current.status != 'approved':
        raise HTTPException(403, '企业通过认证后才能向求职者展示岗位。可取消展示并保存。')
    if current.submission_id != approval:
        raise HTTPException(409, '发布主体已变化，请刷新并核对企业名称。')
    if not publication:
        publication = JobPublication(job_id=job.id)
        session.add(publication)
    publication.submission_id = approval
    publication.reference = uuid4().hex
    publication.published_at = datetime.now(timezone.utc).replace(tzinfo=None)
    publication.content_version = version(job, publication)
    return publication


def _visible(session):
    return (session.query(Job, JobPublication, Enterprise.company_name)
            .select_from(JobPublication)
            .join(Job, Job.id == JobPublication.job_id)
            .join(Enterprise, Enterprise.id == Job.enterprise_id)
            .join(EnterpriseVerification, EnterpriseVerification.enterprise_id == Enterprise.id)
            .filter(Job.status == 'active', EnterpriseVerification.status == 'approved',
                    exact_text(session, EnterpriseVerification.submission_id, JobPublication.submission_id),
                    current_company_matches(session)))


def find(session, reference):
    row = _visible(session).filter(JobPublication.reference == reference).first()
    if row and row[1].reference == reference and row[1].content_version == version(row[0], row[1]):
        return row
    return None


def search(session, page, keyword, province, city, district, sort, *, window=None, words=()):
    # The employer supplies only a city. Never infer an exact district.
    if district:
        return {'items': [], 'has_more': False}
    query = _visible(session)
    if window:
        query = query.filter(JobPublication.published_at.between(*window))
    if words:
        query = query.filter(technology_filter(session, words, Job.title, Enterprise.company_name, Job.skills_required))
    elif keyword:
        query = query.filter(or_(*(column.contains(keyword, autoescape=True)
                                   for column in (Job.title, Enterprise.company_name, Job.skills_required))))
    if province:
        names = GROUPS[province].split()
        query = query.filter(func.trim(Job.location).in_(names + [name + '市' for name in names]))
    if city:
        name = city.strip().removesuffix('市')
        query = query.filter(func.trim(Job.location).in_([name, name + '市']))
    size = 3
    # Seek from the small publication index. A full count would read every eligible
    # employer's posting on each keystroke, even when only the newest 3 are needed.
    query = query.prefix_with('STRAIGHT_JOIN', dialect='mysql')
    recent = (JobPublication.published_at.desc(), JobPublication.job_id.desc())
    offset = (page - 1) * size
    if sort == 'match':
        rows = (query.with_hint(JobPublication, 'FORCE INDEX (ix_job_publications_published_at)',
                                dialect_name='mysql')
                .order_by(*recent).offset(offset).limit(size + 1).all())
    else:
        # Sort keys before joining back to the long descriptions.
        pay = case((Job.salary_max >= Job.salary_min, Job.salary_min))
        order = (pay.is_(None), pay.desc() if sort == 'salary-desc' else pay.asc(), *recent)
        top = (query.with_entities(JobPublication.job_id).order_by(*order)
               .offset(offset).limit(size + 1).subquery())
        rows = (_visible(session).join(top, top.c.job_id == JobPublication.job_id)
                .order_by(*order).all())
    items = []
    for job, publication, company in rows[:size]:
        # An older writer cannot silently make its edits public during a rolling release.
        if publication.content_version != version(job, publication):
            continue
        items.append({'reference': publication.reference, 'company': company, 'title': job.title,
                      'location': job.location, 'salary': job.salary_range or '',
                      'skills': split_skills(job.skills_required), 'experience': job.experience or '',
                      'education': job.education or '', 'description': job.description,
                      'published_at': fmt(publication.published_at)})
    return {'items': items, 'has_more': len(rows) > size}
