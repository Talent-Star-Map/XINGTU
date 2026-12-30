"""岗位联系渠道。站内发送求职者的首条问候，外部岗位提供来源链接。

只有唯一同名且认证通过的企业可接收站内消息。联系记录不自动发布岗位。

@owner: 张boy（人岗匹配模块）
"""

from fastapi import APIRouter, Query, Depends
from pydantic import BaseModel, Field
from typing import NamedTuple, Optional

from services import direct_jobs
from urllib.parse import quote

from auth_guard import require_jobseeker
from database import get_session, CrawledJob, Job, Jobseeker, Enterprise, MatchRecord, Message
from services.enterprise_verification import current_verification
from services.posting_evidence import pay_label, recruitment_filter, source_link

router = APIRouter(prefix='/api/apply', tags=['apply'])

# 没有原始链接时明确标记为外部搜索。
_SOURCE_SEARCH = {
    'boss': 'https://www.zhipin.com/web/geek/job?query={kw}&city=100010000',
    '拉勾': 'https://www.lagou.com/wn/jobs?kd={kw}',
    '猎聘': 'https://www.liepin.com/zhaopin/?key={kw}',
    '智联': 'https://sou.zhaopin.com/?kw={kw}',
    '51job': 'https://we.51job.com/pc/search?keyword={kw}&jobArea=000000',
    '前程无忧': 'https://we.51job.com/pc/search?keyword={kw}&jobArea=000000',
}


def _jump_url(job: CrawledJob) -> str:
    """优先原始链接；缺失时按 source 渠道拼「公司+岗位」搜索链接，再兜底百度"""
    link = source_link(job.source_url)
    if link:
        return link
    kw = quote(f'{job.company_name or ""}{job.title or ""}')
    src = (job.source or '').lower()
    for key, tpl in _SOURCE_SEARCH.items():
        if key in src:
            return tpl.format(kw=kw)
    return f'https://www.baidu.com/s?wd={kw}招聘'


def _err(code: str, message: str, details=None):
    return {'success': False, 'error': {'code': code, 'message': message, 'details': details or {}}}


def _find_enterprise(session, company_name: str, *, lock: bool = False):
    """匹配唯一同名企业，认证必须与当前公司名称一致且审核通过。"""
    if not company_name or not company_name.strip():
        return None
    query = session.query(Enterprise).filter(Enterprise.company_name == company_name).order_by(Enterprise.id)
    if lock:
        query = query.with_for_update()
    matches = query.limit(2).all()
    if len(matches) != 1:
        return None
    enterprise = matches[0]
    record = current_verification(session, enterprise, lock=lock)
    return enterprise if record is not None and record.status == 'approved' else None


def _channel_payload(job: CrawledJob, ent: Optional[Enterprise]) -> dict:
    return {
        'job_id': job.id,
        'title': job.title or '',
        'company': job.company_name or '',
        'salary': pay_label(job.salary_min, job.salary_max),
        'location': f'{job.city or ""}{job.area or ""}'.strip(),
        'source': job.source or '',
        'source_url': source_link(job.source_url),
        'jump_url': _jump_url(job),
        'onboarded': ent is not None,
        'enterprise_id': ent.id if ent else None,
    }


class Target(NamedTuple):
    title: str
    location: str
    company_name: str


def _target(job: CrawledJob):
    return Target((job.title or '未命名岗位')[:200], f'{job.city or ""}{job.area or ""}'.strip()[:100],
                  job.company_name or '')


def _contact(session, job: Target, seeker_id: int, enterprise_id=None):
    """A ranking record alone is not evidence that the applicant sent a message."""
    title, location = job.title, job.location
    query = (session.query(MatchRecord.id)
             .join(Job, MatchRecord.job_id == Job.id)
             .join(Enterprise, Job.enterprise_id == Enterprise.id)
             .join(Message, Message.match_record_id == MatchRecord.id)
             .filter(Enterprise.company_name == job.company_name,
                     Job.title == title, Job.location == location,
                     MatchRecord.jobseeker_id == seeker_id,
                     Message.sender_type == 'jobseeker', Message.sender_id == seeker_id))
    if enterprise_id is not None:
        query = query.filter(Enterprise.id == enterprise_id)
    return query.order_by(Message.id.desc()).limit(1).scalar()


@router.get('/channel/{job_id}')
def get_apply_channel(job_id: int, me: dict = Depends(require_jobseeker)):
    """投递渠道判定 — 唯一同名且认证有效的企业走站内投递。"""
    session = get_session()
    try:
        job = session.query(CrawledJob).filter(CrawledJob.id == job_id, recruitment_filter()).first()
        if not job:
            return _err('JOB_NOT_FOUND', f'岗位不存在: id={job_id}')
        ent = _find_enterprise(session, job.company_name or '')
        data = _channel_payload(job, ent)
        record_id = _contact(session, _target(job), me['user_id'], ent.id) if ent else None
        data['applied'] = record_id is not None
        data['match_record_id'] = record_id
        if ent and not record_id:
            statuses = {status for status, in _related_jobs(session, _target(job), ent.id).with_entities(Job.status).distinct()}
            data['closed'] = 'closed' in statuses and 'active' not in statuses
        return {'success': True, 'data': data, 'message': 'ok'}
    except Exception:
        return _err('CHANNEL_ERROR', '暂时无法确认联系渠道，请重试')
    finally:
        session.close()


class ApplyReq(BaseModel):
    # 身份只认 token。客户端可绑定刚刚确认过的接收方。
    recipient_id: Optional[int] = Field(None, gt=0)
    message: str = Field('', max_length=2000, description='附言，默认为标准投递语')
    confirmed_title: Optional[str] = None
    confirmed_location: Optional[str] = None


def _related_jobs(session, job: Target, enterprise_id: int):
    title, location = job.title, job.location
    return session.query(Job).filter(
        Job.enterprise_id == enterprise_id, Job.title == title, Job.location == location,
        Job.status.in_(['closed', 'active', Job.INQUIRY]),
    )


def _conversation_job(session, job: Target, enterprise_id: int) -> Job:
    """Never use a private draft or create a new applicant by contacting a company."""
    rows = _related_jobs(session, job, enterprise_id).order_by(Job.id.desc()).all()
    if not any(row.status == 'active' for row in rows):
        closed = next((row for row in rows if row.status == 'closed'), None)
        if closed:
            return closed
    reference = next((row for row in rows if row.status == Job.INQUIRY), None)
    if reference is None:
        title, location = job.title, job.location
        reference = Job(enterprise_id=enterprise_id, title=title, location=location, status=Job.INQUIRY)
        session.add(reference)
        session.flush()
    return reference


class DirectGreeting(ApplyReq):
    recipient_id: int = Field(gt=0)
    confirmed_title: str
    confirmed_location: str
    message: str = Field(min_length=1, max_length=2000, pattern=r'\S')


@router.get('/direct/{reference}')
def direct_channel(reference: str, me: dict = Depends(require_jobseeker)):
    with get_session() as session:
        row = direct_jobs.find(session, reference)
        if not row:
            return _err('JOB_NOT_FOUND', '岗位已更新或撤回')
        job, _, company = row
        target = Target(job.title, job.location, company)
        record = _contact(session, target, me['user_id'], job.enterprise_id)
        return {'success': True, 'data': {
            'title': job.title, 'location': job.location, 'company': company,
            'enterprise_id': job.enterprise_id, 'onboarded': True,
            'applied': record is not None, 'match_record_id': record,
        }}


@router.post('/direct/{reference}')
def contact_direct(reference: str, req: DirectGreeting, me: dict = Depends(require_jobseeker)):
    with get_session() as session:
        # Take the same per-employer lock as publication, edits and revocation
        # before the first consistent read. Revalidate both recipient and reference.
        owner = (session.query(Enterprise.id).filter(Enterprise.id == req.recipient_id)
                 .with_for_update().scalar())
        if not owner:
            return _err('CHANNEL_CHANGED', '接收企业已变化，请重新确认')
        row = direct_jobs.find(session, reference)
        if not row:
            return _err('JOB_NOT_FOUND', '岗位已更新或撤回')
        job, _, company = row
        if req.confirmed_title != job.title or req.confirmed_location != job.location:
            return _err('POSTING_CHANGED', '岗位信息已更新，请重新确认')
        target = Target(job.title, job.location, company)
        return _first_message(session, target, me['user_id'], job.enterprise_id, req)


def _first_message(session, job: Target, seeker_id: int, enterprise_id: int, req: ApplyReq):
    if req.recipient_id and req.recipient_id != enterprise_id:
        return _err('CHANNEL_CHANGED', '接收企业已变化，请重新确认')
    seeker = session.query(Jobseeker.id).filter(Jobseeker.id == seeker_id).with_for_update(read=True).first()
    if not seeker:
        return _err('SEEKER_NOT_FOUND', '求职者账号不存在')

    # Both entry points serialize first messages and job writes on the employer.
    # Locking these scans would block unrelated employers in MySQL.
    contacted = _contact(session, job, seeker_id, enterprise_id)
    if contacted:
        return {'success': True, 'data': {'match_record_id': contacted, 'job_title': job.title,
                'company': job.company_name, 'existing': True}, 'message': '已联系过该企业，可在消息中继续沟通'}
    ent_job = _conversation_job(session, job, enterprise_id)
    if ent_job.status == 'closed':
        return _err('CLOSED', '企业已关闭这个岗位')

    mr = (session.query(MatchRecord)
          .filter(MatchRecord.job_id == ent_job.id, MatchRecord.jobseeker_id == seeker_id).first())
    if not mr:
        mr = MatchRecord(job_id=ent_job.id, jobseeker_id=seeker_id, status='communicating')
        session.add(mr)
        session.flush()

    if mr.status not in ('pending', 'communicating'):
        return _err('CLOSED', '当前沟通已结束')
    content = req.message.strip() or f'您好，我对贵司「{ent_job.title}」岗位很感兴趣，想了解招聘要求和应聘流程。'
    msg = Message(match_record_id=mr.id, sender_type='jobseeker',
                  sender_id=seeker_id, content=content, is_read=0)
    session.add(msg)
    if mr.status == 'pending':
        mr.status = 'communicating'
    record_id, title = mr.id, ent_job.title
    session.commit()

    return {
        'success': True,
        'data': {
            'match_record_id': record_id,
            'job_title': title,
            'company': job.company_name or '',
        },
        'message': '消息已发送，可在「消息」中继续沟通',
    }


@router.post('/{job_id}')
def apply_job(job_id: int, req: ApplyReq, me: dict = Depends(require_jobseeker)):
    """站内投递 — 仅认证有效的企业可接收，写入期间锁定企业。"""
    seeker_id = me['user_id']
    session = get_session()
    try:
        job = session.query(CrawledJob).filter(CrawledJob.id == job_id, recruitment_filter()).with_for_update().first()
        if not job:
            return _err('JOB_NOT_FOUND', '岗位已下线')

        location = f'{job.city or ""}{job.area or ""}'.strip()
        if ((req.confirmed_title is not None and req.confirmed_title != (job.title or '')) or
                (req.confirmed_location is not None and req.confirmed_location != location)):
            return _err('POSTING_CHANGED', '岗位信息已更新，请重新确认')
        ent = _find_enterprise(session, job.company_name or '', lock=True)
        if not ent:
            return _err('NOT_ONBOARDED', '该岗位未匹配到唯一且认证有效的企业，请前往原招聘网站投递',
                        {'source': job.source or '', 'source_url': source_link(job.source_url), 'jump_url': _jump_url(job)})

        return _first_message(session, _target(job), seeker_id, ent.id, req)
    except Exception:
        session.rollback()
        return _err('APPLY_ERROR', '发送未成功，请稍后重试')
    finally:
        session.close()


@router.get('/status')
def apply_status(job_id: int = Query(...), me: dict = Depends(require_jobseeker)):
    """查询本人是否已就同名同地岗位发起沟通。"""
    jobseeker_id = me['user_id']
    session = get_session()
    try:
        job = session.query(CrawledJob).filter(CrawledJob.id == job_id, recruitment_filter()).first()
        if not job:
            return {'success': True, 'data': {'applied': False}, 'message': 'ok'}
        applied = bool(_contact(session, _target(job), jobseeker_id))
        return {'success': True, 'data': {'applied': applied}, 'message': 'ok'}
    finally:
        session.close()
