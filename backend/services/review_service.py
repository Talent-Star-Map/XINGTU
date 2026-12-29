"""
review_service.py — 管理员人工审核业务层(2026-09-05)

封装 MySQL review_tasks 表 + Neo4j 节点 is_approved 写入。
被 routers/review.py 调用,也供 ETL 脚本(backend/scripts/build_kg.py /
sync_kg_incremental.py)在生成新节点后调 submit_for_review 提交审核。

设计:
- 任务记录存 MySQL(可分页、可追溯、有 reviewer 字段)
- 节点属性写 Neo4j(:Job / :ChangeEvent 的 is_approved)
- approve / modify_and_approve 同时改 MySQL + Neo4j
- submit_for_review 只写 MySQL(NEO4J 写入是后续审核的副作用)
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import func

from database import get_neo4j_driver, get_neo4j_database, get_session, ReviewTask

logger = logging.getLogger(__name__)


def submit_for_review(
    task_type: str,
    target_kind: str,
    target_id: str,
    content: Dict[str, Any],
) -> int:
    """生成 review_tasks 记录。返回 task_id。

    - task_type: 'new_job' | 'skill_change'
    - target_kind: 'Job' | 'ChangeEvent'
    - target_id: Neo4j 节点 id(字符串)
    - content: AI 生成的内容快照(岗位 dict 或 change_event dict)
    """
    if task_type not in ('new_job', 'skill_change'):
        raise ValueError(f'unsupported task_type: {task_type}')
    session = get_session()
    try:
        row = ReviewTask(
            task_type=task_type,
            target_id=str(target_id),
            target_kind=target_kind,
            content_snapshot=content,
            status='pending',
        )
        session.add(row)
        session.commit()
        session.refresh(row)
        return int(row.id)
    except Exception as e:
        session.rollback()
        logger.exception('submit_for_review failed: target_id=%s', target_id)
        raise
    finally:
        session.close()


# ────────────────────────────────────────────────────────────
# 列表 / 详情 / 统计
# ────────────────────────────────────────────────────────────

def list_tasks(
    task_type: Optional[str] = None,
    status: Optional[str] = None,
    page: int = 1,
    page_size: int = 20,
) -> Dict[str, Any]:
    """分页查询任务列表。status 多个用逗号分隔(可选)。"""
    session = get_session()
    try:
        q = session.query(ReviewTask)
        if task_type:
            q = q.filter(ReviewTask.task_type == task_type)
        if status:
            statuses = [s.strip() for s in status.split(',') if s.strip()]
            if len(statuses) == 1:
                q = q.filter(ReviewTask.status == statuses[0])
            elif statuses:
                q = q.filter(ReviewTask.status.in_(statuses))
        total = q.count()
        rows = (q.order_by(ReviewTask.id.desc())
                  .offset(max(0, (page - 1) * page_size))
                  .limit(page_size)
                  .all())
        return {
            'total': total,
            'page': page,
            'page_size': page_size,
            'items': [_task_to_dict(r) for r in rows],
        }
    finally:
        session.close()


def get_task(task_id: int) -> Optional[Dict[str, Any]]:
    session = get_session()
    try:
        row = session.query(ReviewTask).filter(ReviewTask.id == task_id).first()
        return _task_to_dict(row) if row else None
    finally:
        session.close()


def get_stats() -> Dict[str, Any]:
    """统计面板用。"""
    session = get_session()
    try:
        counts = {(kind, status): count for kind, status, count in session.query(
            ReviewTask.task_type, ReviewTask.status, func.count()
        ).group_by(ReviewTask.task_type, ReviewTask.status)}
        return {
            'pending_new_jobs': counts.get(('new_job', 'pending'), 0),
            'pending_skill_changes': counts.get(('skill_change', 'pending'), 0),
            'pending_total': sum(n for (_, st), n in counts.items() if st == 'pending'),
            'approved_total': sum(n for (_, st), n in counts.items() if st in ('approved', 'modified')),
            'rejected_total': sum(n for (_, st), n in counts.items() if st == 'rejected'),
        }
    finally:
        session.close()


# ────────────────────────────────────────────────────────────
# 审核动作
# ────────────────────────────────────────────────────────────

class ReviewError(Exception):
    """审核失败的统一业务异常(供 router 转 4xx)。"""
    def __init__(self, code: str, message: str, status_code: int = 400):
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


def _load_pending(session, task_id: int) -> ReviewTask:
    row = session.query(ReviewTask).filter(ReviewTask.id == task_id).with_for_update().first()
    if not row:
        raise ReviewError('NOT_FOUND', '审核任务不存在，请刷新列表。', 404)
    if row.status != 'pending':
        raise ReviewError('CONFLICT', '这条任务已经处理，请刷新列表查看结果。', 409)
    return row


JOB_FIELDS = ('title', 'company_name', 'city', 'job_description',
              'salary_min', 'salary_max', 'education', 'experience')
EVENT_FIELDS = ('type', 'magnitude', 'before', 'after', 'source')


def _edits(task: ReviewTask, modified: Dict[str, Any]) -> dict:
    if task.task_type != 'new_job':
        raise ReviewError('BAD_CONTENT', '变更记录保留原始差异，只能通过或驳回。')
    if not isinstance(modified, dict):
        raise ReviewError('BAD_CONTENT', '请检查岗位内容。')
    original = task.content_snapshot
    changes = {}
    for key, value in modified.items():
        if value == original.get(key) and type(value) is type(original.get(key)):
            continue  # Older clients send the entire snapshot, including read-only fields.
        if key not in JOB_FIELDS:
            raise ReviewError('BAD_CONTENT', '岗位来源等原始信息不能修改。')
        if key in ('salary_min', 'salary_max'):
            if type(value) is not int or not 0 <= value <= 2147483647:
                raise ReviewError('BAD_SALARY', '请填写有效的整数薪资。')
        elif not isinstance(value, str) or not value.strip() or len(value) > (50000 if key == 'job_description' else 255):
            raise ReviewError('BAD_CONTENT', '修改的内容不能为空或超出长度限制。')
        else:
            value = value.strip()
        if value != original.get(key):
            changes[key] = value
    if not changes:
        raise ReviewError('NO_CHANGES', '岗位信息没有变化，可直接通过。')
    merged = {**original, **changes}
    low, high = merged.get('salary_min'), merged.get('salary_max')
    if low and high and low > high and ('salary_min' in changes or 'salary_max' in changes):
        raise ReviewError('BAD_SALARY', '薪资下限不能高于上限。')
    return changes


def _apply_approval_to_neo4j(task: ReviewTask, changes: dict) -> None:
    """Lock the target before comparing evidence. Never replay a snapshot over a newer import."""
    snap = task.content_snapshot
    if (task.task_type, task.target_kind) == ('new_job', 'Job'):
        ids = [task.target_id]
        if task.target_id.isascii() and task.target_id.isdigit() and int(task.target_id) < 2**63:
            ids.append(int(task.target_id))  # ETL loads jobs.id as an integer.
        match = 'MATCH (n:Job) WHERE n.id IN $ids'
        args = {'ids': ids}
        fields = (*JOB_FIELDS, 'source')
        if snap.get('sync_source') != 'incremental':
            fields += ('source_url',)
    elif (task.task_type, task.target_kind) == ('skill_change', 'ChangeEvent'):
        match = ('MATCH (j:Job)-[:HAS_CHANGE]->(n:ChangeEvent {change_id: $ref}) '
                 'WHERE j.id = $job AND ($date IS NULL OR n.date = datetime($date))')
        args = {'ref': task.target_id, 'job': snap.get('job_id_ref'), 'date': snap.get('date')}
        fields = EVENT_FIELDS
    else:
        raise ReviewError('BAD_TASK_TYPE', '任务类型与图谱记录不一致。', 409)
    expected = {k: snap[k] for k in fields if k in snap}
    if not expected.get('title' if task.task_type == 'new_job' else 'type'):
        raise ReviewError('INCOMPLETE', '原始记录不完整，请刷新后核实。', 409)
    with get_neo4j_driver().session(database=get_neo4j_database()) as graph, graph.begin_transaction(timeout=5) as tx:
        result = tx.run(match + ' SET n.is_approved = n.is_approved '
                        'RETURN elementId(n) AS ref, properties(n) AS props LIMIT 2', args).data()
        if len(result) != 1:
            raise ReviewError('TARGET_MISSING', '图谱中找不到唯一对应记录，请核对数据后再审。', 409)
        props = result[0]['props']
        current = {k: props.get(k) for k in expected.keys() | changes.keys()}
        if props.get('is_approved') is True:
            # A retry after an interrupted SQL commit can finish the identical decision.
            if current != {**expected, **changes}:
                raise ReviewError('CONFLICT', '图谱已有其他审核结果，请刷新核实。', 409)
        else:
            if any(current[k] != expected.get(k) for k in current):
                raise ReviewError('STALE', '图谱内容已经更新，请按新记录审核。', 409)
            edits = dict(changes, is_approved=True)
            if 'title' in changes:
                edits['title_normalized'] = changes['title'].strip().lower()
            saved = tx.run('MATCH (n) WHERE elementId(n) = $ref SET n += $edits RETURN n.is_approved AS ok',
                           ref=result[0]['ref'], edits=edits).single()
            if not saved or saved['ok'] is not True:
                raise ReviewError('TARGET_MISSING', '未写入图谱，请刷新核实。', 409)
        tx.commit()


def _decide(task_id: int, status: str, reviewer_id: int, comment: str, modified=None):
    session = get_session()
    try:
        row = _load_pending(session, task_id)
        changes = _edits(row, modified) if status == 'modified' else {}
        if changes:
            row.modified_content = {**row.content_snapshot, **changes}
        row.status = status
        row.reviewer_id = reviewer_id
        row.review_comment = comment.strip()
        row.reviewed_at = datetime.utcnow()
        session.flush()
        if status != 'rejected':
            _apply_approval_to_neo4j(row, changes)
        result = _task_to_dict(row)
        session.commit()
        return result
    except ReviewError:
        session.rollback()
        raise
    except Exception as e:
        session.rollback()
        logger.error('Review task %s interrupted (%s)', task_id, type(e).__name__)
        raise ReviewError('INTERNAL', '未能确认审核结果，请刷新核对后再重试。', 503) from e
    finally:
        session.close()


def approve(task_id: int, reviewer_id: int, comment: str = '') -> Dict[str, Any]:
    return _decide(task_id, 'approved', reviewer_id, comment)


def reject(task_id: int, reviewer_id: int, comment: str = '') -> Dict[str, Any]:
    if not comment.strip():
        raise ReviewError('COMMENT_REQUIRED', '请填写驳回理由。')
    return _decide(task_id, 'rejected', reviewer_id, comment)


def modify_and_approve(task_id: int, modified_content: Dict[str, Any],
                       reviewer_id: int, comment: str = '') -> Dict[str, Any]:
    return _decide(task_id, 'modified', reviewer_id, comment, modified_content)


def _task_to_dict(r: ReviewTask) -> Dict[str, Any]:
    return {
        'id': r.id,
        'task_type': r.task_type,
        'target_id': r.target_id,
        'target_kind': r.target_kind,
        'content_snapshot': r.content_snapshot,
        'modified_content': r.modified_content,
        'status': r.status,
        'reviewer_id': r.reviewer_id,
        'review_comment': r.review_comment or '',
        'created_at': r.created_at.strftime('%Y-%m-%d %H:%M:%S') if r.created_at else '',
        'reviewed_at': r.reviewed_at.strftime('%Y-%m-%d %H:%M:%S') if r.reviewed_at else None,
    }