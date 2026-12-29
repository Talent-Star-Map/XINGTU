"""求职者端消息接口 — 与企业端 HR 的双向沟通

身份一律来自 token：`jobseeker_id` 不再接受前端传入，
会话归属校验用 `match_record.jobseeker_id == token.user_id`。

- GET  /api/jobseeker/conversations           对话列表（含未读数）
- GET  /api/jobseeker/messages/{record_id}    消息历史
- POST /api/jobseeker/messages                发送消息（sender_type=jobseeker）
- POST /api/jobseeker/messages/read           标记 HR 消息已读
- GET  /api/jobseeker/unread-total            未读徽标

@owner: 张boy（人岗匹配模块）
"""

from fastapi import APIRouter, Query, Depends, HTTPException
from pydantic import BaseModel, Field

from auth_guard import require_jobseeker
from database import get_session, Job, MatchRecord, Message
from services.conversations import ReadWindow, history, inbox, mark_incoming, unread_count
from services.enterprise_verification import require_approved_enterprise
# 库里存的是 UTC，返回前统一转北京时间，否则消息时间差 8 小时
from time_util import fmt

router = APIRouter(prefix='/api/jobseeker', tags=['jobseeker-msg'])


def _err(code: str, message: str):
    return {'success': False, 'error': {'code': code, 'message': message, 'details': {}}}


def _own_record(session, match_record_id: int, jobseeker_id: int) -> MatchRecord:
    """取会话并校验归属

    不属于自己的会话按“不存在”回 404——回 403 等于承认这条 match_record
    真实存在，只是不归你，自增 ID 可被逐个试探枚举。
    """
    mr = session.query(MatchRecord).filter(MatchRecord.id == match_record_id).first()
    if not mr or mr.jobseeker_id != jobseeker_id:
        raise HTTPException(404, f'会话不存在: id={match_record_id}')
    return mr


@router.get('/conversations')
def get_conversations(
    me: dict = Depends(require_jobseeker),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
):
    """求职者的对话列表 — 一条 match_record 一个会话，展示岗位/企业名与最后消息"""
    jobseeker_id = me['user_id']
    session = get_session()
    try:
        data = inbox(session, 'jobseeker', jobseeker_id, page, size)
        return {'success': True, 'data': data, 'message': 'ok'}
    except Exception:
        return _err('CONVERSATIONS_ERROR', '暂时无法获取会话，请重试')
    finally:
        session.close()


@router.get('/messages/{match_record_id}')
def get_messages(match_record_id: int, me: dict = Depends(require_jobseeker),
                 page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200),
                 latest: bool = False, before: int | None = Query(None, ge=1),
                 after: int | None = Query(None, ge=0)):
    """会话消息历史（时间正序），仅限本人会话"""
    session = get_session()
    try:
        _own_record(session, match_record_id, me['user_id'])
        data = history(session, match_record_id, page, size, latest=latest, before=before, after=after)
        return {'success': True, 'data': data, 'message': 'ok'}
    except HTTPException:
        raise
    except Exception as e:
        return _err('GET_MESSAGES_ERROR', '获取消息失败，请稍后重试')
    finally:
        session.close()


class SeekerSendReq(BaseModel):
    match_record_id: int = Field(...)
    content: str = Field(..., min_length=1, max_length=2000)


@router.post('/messages')
def send_message(req: SeekerSendReq, me: dict = Depends(require_jobseeker)):
    """求职者发消息 — 发送者身份取自 token，不接受前端传 user id"""
    session = get_session()
    try:
        mr = _own_record(session, req.match_record_id, me['user_id'])
        job = session.get(Job, mr.job_id)
        if job is None:
            raise HTTPException(404, '会话岗位不存在')
        require_approved_enterprise(session, job.enterprise_id)
        if not req.content.strip():
            raise HTTPException(422, '请先输入消息')
        msg = Message(match_record_id=req.match_record_id, sender_type='jobseeker',
                      sender_id=me['user_id'], content=req.content, is_read=0)
        session.add(msg)
        if mr.status == 'pending':
            mr.status = 'communicating'
        session.commit()
        session.refresh(msg)
        return {'success': True, 'data': {'id': msg.id, 'sender_type': msg.sender_type,
                                          'content': msg.content,
                                          'created_at': fmt(msg.created_at, '%Y-%m-%d %H:%M:%S')},
                'message': '消息已发送'}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('SEND_MESSAGE_ERROR', '发送消息失败，请稍后重试')
    finally:
        session.close()


@router.post('/messages/read')
def mark_read(match_record_id: int = Query(...), me: dict = Depends(require_jobseeker),
                       window: ReadWindow | None = None):
    """打开聊天框时把 HR 发来的消息标为已读（仅本人会话）"""
    session = get_session()
    try:
        _own_record(session, match_record_id, me['user_id'])
        mark_incoming(session, match_record_id, 'enterprise', window)
        return {'success': True, 'data': {'match_record_id': match_record_id}, 'message': '已读'}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        return _err('MARK_READ_ERROR', '标记已读失败，请稍后重试')
    finally:
        session.close()


@router.get('/unread-total')
def unread_total(me: dict = Depends(require_jobseeker)):
    """导航栏未读徽标 — 只统计 token 对应用户收到的未读 HR 消息"""
    with get_session() as session:
        count = unread_count(session, 'jobseeker', me['user_id'])
        return {'success': True, 'data': {'unread_total': count}, 'message': 'ok'}
