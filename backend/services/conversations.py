"""Owner-scoped inbox projections shared by jobseekers and employers."""
from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import LargeBinary, case, cast, func
from sqlalchemy.orm import load_only

from database import Enterprise, EnterpriseVerification, Job, Jobseeker, MatchRecord, Message
from services.enterprise_verification import current_company_matches
from services.match_engine import match_one
from services.candidate_pool import candidate_name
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


def _verified_company(session):
    # An editable profile name must not relabel a conversation before review.
    return case(((EnterpriseVerification.status == 'approved') & current_company_matches(session),
                 Enterprise.company_name), else_=None)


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
    q = (session.query(MatchRecord.id, MatchRecord.status, Job, Jobseeker, _verified_company(session),
                       at, func.substr(Message.content, 1, 80), activity.c.unread)
         .select_from(MatchRecord)
         .join(Job, Job.id == MatchRecord.job_id)
         .join(Jobseeker, Jobseeker.id == MatchRecord.jobseeker_id)
         .join(Enterprise, Enterprise.id == Job.enterprise_id)
         .outerjoin(EnterpriseVerification, EnterpriseVerification.enterprise_id == Enterprise.id)
         .outerjoin(activity, activity.c.match_record_id == MatchRecord.id)
         .outerjoin(Message, Message.id == activity.c.latest)
         .options(load_only(Job.status, Job.title, Job.salary_min, Job.salary_max, Job.salary_range,
                            Job.experience, Job.education, Job.location, Job.skills_required),
                  load_only(Jobseeker.skills, Jobseeker.education,
                            Jobseeker.experience, Jobseeker.expected_salary, Jobseeker.city, Jobseeker.target_city))
         .filter(MatchRecord.id.in_(ids))
         .order_by(at.desc(), MatchRecord.id.desc())
         .offset((page - 1) * size).limit(size))
    items = []
    for record, status, job, seeker, company, timestamp, preview, unread in q:
        item = {
            'match_record_id': record, 'job_title': job.title, 'can_send': bool(company),
            'match_score': None if not company or job.status == Job.INQUIRY else match_one(job, seeker)['match_score'],
            'last_message': preview or '', 'last_time': fmt(timestamp), 'unread_count': int(unread or 0),
        }
        if role == 'enterprise':
            name = candidate_name(record)
            item.update(candidate_name=name, candidate_av=name[0], status=status)
        else:
            item.update(company=company or '', company_av=(company or '企')[0])
        items.append(item)
    return {'conversations': items, 'total': ids.count(), 'unread_total': unread_count(session, role, owner),
            'page': page, 'size': size}


def history(session, role, owner, record, page, size, *, latest=False, before=None, after=None):
    """Old clients page forward. Interactive chat opens the tail and pages back by id."""
    thread = (session.query(_verified_company(session)).select_from(MatchRecord)
              .outerjoin(Job, Job.id == MatchRecord.job_id)
              .outerjoin(Enterprise, Enterprise.id == Job.enterprise_id)
              .outerjoin(EnterpriseVerification, EnterpriseVerification.enterprise_id == Enterprise.id)
              .filter(MatchRecord.id == record))
    if role == 'jobseeker':
        thread = thread.filter(MatchRecord.jobseeker_id == owner)
    elif role == 'enterprise':
        thread = thread.filter(Job.enterprise_id == owner)
    else:
        raise ValueError('Unknown inbox role')
    row = thread.first()
    if not row:
        raise HTTPException(404, '会话不存在或无权访问')
    company = row[0]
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
    return {'can_send': bool(company), 'company': company or '', 'messages': [{
        'id': m.id, 'sender_type': m.sender_type, 'sender_id': m.sender_id,
        'content': m.content, 'is_read': m.is_read,
        'created_at': fmt(m.created_at, '%Y-%m-%d %H:%M:%S'),
    } for m in rows], 'total': total, 'page': page, 'size': size, 'has_older': older, 'has_newer': newer}


class SendMessageReq(BaseModel):
    match_record_id: int
    content: str = Field(..., min_length=1, max_length=2000)
    expected_company: str | None = Field(None, min_length=1, max_length=200)
    after_id: int | None = Field(None, ge=0, le=2_147_483_647)


def begin_delivery(session, request):
    # Limit the isolation change to this checkout. Ownership checks can precede
    # the employer lock. Once acquired, a plain read must see the last sender's
    # commit without placing next-key locks on unrelated conversations.
    if request.after_id is not None and session.get_bind().dialect.name == 'mysql':
        session.connection(execution_options={'isolation_level': 'READ COMMITTED'})


def deliver(session, request, role, owner):
    """Call after checking ownership and locking the approved employer.

    Replaying an interrupted send can acknowledge a matching message *after*
    the original view. An intentional repeat after seeing it is a new message.
    Clients without a cursor keep the previous append-only behavior.
    """
    message = None
    if request.after_id is not None:
        # Binary comparison keeps case, diacritics and trailing spaces significant.
        message = (session.query(Message)
                   .filter(Message.match_record_id == request.match_record_id,
                           Message.id > request.after_id,
                           Message.sender_type == role, Message.sender_id == owner,
                           cast(Message.content, LargeBinary) == request.content.encode('utf-8'))
                   .order_by(Message.id.desc()).first())
    if message is None:
        message = Message(match_record_id=request.match_record_id, sender_type=role,
                          sender_id=owner, content=request.content, is_read=0)
        session.add(message)
        session.flush()
    data = {'id': message.id, 'sender_type': message.sender_type, 'content': message.content,
            'created_at': fmt(message.created_at, '%Y-%m-%d %H:%M:%S')}
    session.commit()
    return {'success': True, 'data': data, 'message': '消息已发送'}


class ReadWindow(BaseModel):
    ids: list[int] = Field(..., min_length=1, max_length=200)


def mark_incoming(session, record, sender, window):
    messages = session.query(Message).filter(
        Message.match_record_id == record, Message.sender_type == sender, Message.is_read == 0)
    if window is not None:
        messages = messages.filter(Message.id.in_(window.ids))
    messages.update({'is_read': 1}, synchronize_session=False)
    session.commit()
