"""Read current source-backed recruitment records. Never use an old body to validate a save."""
from collections import defaultdict
from datetime import timezone

from database import CrawledJob, SessionLocal
from services.evidence_graph import industry_scope
from services.public_snapshot import PublicSnapshot


# Only ids are shared. A refresh of the selector cannot replace a human draft.
_directory = PublicSnapshot[dict[str, tuple[int, ...]]](15)
_FIELDS = ('id', 'title', 'source', 'source_url', 'company_name', 'job_description', 'skill_tags', 'crawl_time')


def _eligible(session, *columns):
    return session.query(*columns).filter(
        CrawledJob.data_type == 1, CrawledJob.source_url.isnot(None),
        CrawledJob.crawl_time.isnot(None), CrawledJob.job_description.isnot(None),
        CrawledJob.job_description != '',
    )


def _role_directory():
    by_role = defaultdict(list)
    with SessionLocal() as session:
        rows = _eligible(session, CrawledJob.id, CrawledJob.title, CrawledJob.source_url)
        for item_id, title, link in rows.order_by(CrawledJob.crawl_time.desc(), CrawledJob.id.desc()):
            scope = industry_scope({'title': title, 'source_url': link})
            if scope['status'] == 'included':
                by_role[scope['role']].append(item_id)
    return {key: tuple(ids) for key, ids in by_role.items()}


def role_directory():
    return _directory.get(_role_directory)


def load_current_evidence(ids=None):
    """An empty id list must never fall back to loading the whole collection."""
    if ids is not None and not ids:
        return []
    observations = []
    with SessionLocal() as session:
        rows = _eligible(session, *(getattr(CrawledJob, field) for field in _FIELDS))
        if ids is not None:
            rows = rows.filter(CrawledJob.id.in_(ids)).order_by(CrawledJob.crawl_time.desc(), CrawledJob.id.desc())
        for row in rows:
            data = dict(row._mapping)
            scope = industry_scope(data)
            if scope['status'] != 'included' or not row.job_description.strip():
                continue
            captured = row.crawl_time.replace(tzinfo=timezone.utc).isoformat()
            observations.append({**data, 'job_id_ref': row.id, 'source_job_id': row.id,
                'snapshot_id': f'sql:{row.id}:{captured}', 'captured_at': captured,
                'skills_required': row.skill_tags, 'evidence_scope': 'current_sql_observation',
                'scope': scope})
    return observations
