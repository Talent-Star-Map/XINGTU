"""Owner-scoped inbox projections shared by jobseekers and employers."""
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.orm import load_only

from database import Enterprise, Job, Jobseeker, MatchRecord, Message
from services.match_engine import match_one
from time_util import fmt


def _scope(session, role, owner):
    # Badges and lists must count only conversations a user can actually open.
    q = (session.query(MatchRecord.id)
         .join(Job, Job.id == MatchRecord.job_id)
         .join(Jobseeker, Jobseeker.id == MatchRecord.jobseeker_id)
         .join(Enterprise, Enterprise.id == Job.enterprise_id)
         .filter(MatchRecord.status == 'communicating'))
    if role == 'enterprise':
        return q.filter(Job.enterprise_id == owner), 'jobseeker'
    if role == 'jobseeker':
        return q.filter(MatchRecord.jobseeker_id == owner), 'enterprise'
    raise ValueError('Unknown inbox role')


def unread_count(session, role, owner):
    ids, sender = _scope(session, role, owner)
    return (session.query(func.count(Message.id))
            .filter(Message.match_record_id.in_(ids), Message.sender_type == sender,
                    Message.is_read == 0).scalar()) or 0


def inbox(session, role, owner, page, size):
    ids, sender = _scope(session, role, owner)
    incoming = (Message.sender_type == sender) & (Message.is_read == 0)
    # Page by the latest message, including older conversations with no preview.
    activity = (session.query(
        Message.match_record_id,
        func.max(Message.id).label('latest'),
        func.sum(case((incoming, 1), else_=0)).label('unread'))
        .filter(Message.match_record_id.in_(ids))
        .group_by(Message.match_record_id).subquery())
    at = func.coalesce(Message.created_at, MatchRecord.updated_at)
    q = (session.query(MatchRecord.id, MatchRecord.status, Job, Jobseeker, Enterprise.company_name,
                       at, func.substr(Message.content, 1, 80), activity.c.unread)
         .select_from(MatchRecord)
         .join(Job, Job.id == MatchRecord.job_id)
         .join(Jobseeker, Jobseeker.id == MatchRecord.jobseeker_id)
         .join(Enterprise, Enterprise.id == Job.enterprise_id)
         .outerjoin(activity, activity.c.match_record_id == MatchRecord.id)
         .outerjoin(Message, Message.id == activity.c.latest)
         .options(load_only(Job.status, Job.title, Job.salary_min, Job.salary_max, Job.salary_range,
                            Job.experience, Job.education, Job.location, Job.skills_required),
                  load_only(Jobseeker.real_name, Jobseeker.username, Jobseeker.skills, Jobseeker.education,
                            Jobseeker.experience, Jobseeker.expected_salary, Jobseeker.city, Jobseeker.target_city))
         .filter(MatchRecord.id.in_(ids))
         .order_by(at.desc(), MatchRecord.id.desc())
         .offset((page - 1) * size).limit(size))
    items = []
    for record, status, job, seeker, company, timestamp, preview, unread in q:
        item = {
            'match_record_id': record, 'job_title': job.title,
            'match_score': None if job.status == Job.INQUIRY else match_one(job, seeker)['match_score'],
            'last_message': preview or '', 'last_time': fmt(timestamp), 'unread_count': int(unread or 0),
        }
        if role == 'enterprise':
            name = seeker.real_name or seeker.username or '匿名'
            item.update(candidate_name=name, candidate_av=name[0], status=status)
        else:
            item.update(company=company or '', company_av=(company or '企')[0])
        items.append(item)
    return {'conversations': items, 'total': ids.count(), 'unread_total': unread_count(session, role, owner),
            'page': page, 'size': size}


def history(session, record, page, size, *, latest=False, before=None, after=None):
    """Old clients page forward. Interactive chat opens the tail and pages back by id."""
    messages = session.query(Message).filter(Message.match_record_id == record)
    total = messages.count() if after is None else None
    newer = False
    if after is not None:
        rows = messages.filter(Message.id > after).order_by(Message.id).limit(size + 1).all()
        newer = len(rows) > size
        rows = rows[:size]
        older = False
    elif latest or before is not None:
        if before is not None:
            messages = messages.filter(Message.id < before)
        rows = messages.order_by(Message.id.desc()).limit(size + 1).all()
        older = len(rows) > size
        rows = reversed(rows[:size])
    else:
        rows = (messages.order_by(Message.created_at, Message.id)
                .offset((page - 1) * size).limit(size).all())
        older = page > 1
    return {'messages': [{
        'id': m.id, 'sender_type': m.sender_type, 'sender_id': m.sender_id,
        'content': m.content, 'is_read': m.is_read,
        'created_at': fmt(m.created_at, '%Y-%m-%d %H:%M:%S'),
    } for m in rows], 'total': total, 'page': page, 'size': size, 'has_older': older, 'has_newer': newer}


class ReadWindow(BaseModel):
    ids: list[int] = Field(..., min_length=1, max_length=200)


def mark_incoming(session, record, sender, window):
    messages = session.query(Message).filter(
        Message.match_record_id == record, Message.sender_type == sender, Message.is_read == 0)
    if window is not None:
        messages = messages.filter(Message.id.in_(window.ids))
    messages.update({'is_read': 1}, synchronize_session=False)
    session.commit()
