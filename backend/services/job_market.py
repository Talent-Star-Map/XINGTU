"""Bounded reuse of non-personal skill postings.

The index is used only to shortlist ids and estimate aggregate demand. Each
recommendation reads its job cards again before scoring, so revoked listings,
changed pay and edited evidence do not survive as cached recommendations.
"""
from collections import Counter
from dataclasses import dataclass
from itertools import chain
from services.public_snapshot import PublicSnapshot

from services.skill_synonyms import canonical_name, normalize_preprocess, normalize_skill
from services.posting_evidence import recruitment_filter


@dataclass(frozen=True)
class SkillMarket:
    postings: dict[str, list[int]]
    popularity: dict[str, float]
    total: int
    tagged: int

    def candidates(self, skills: list[str], limit: int = 50) -> list[int]:
        # Count each distinct skill once, including a known alias of a job tag.
        # A pair of aliases in one profile must not receive two votes.
        groups = {}
        for name in skills:
            key = normalize_preprocess(name)
            if key:
                groups.setdefault(canonical_name(name), set()).update(self.postings.get(key, ()))
        counts = Counter(chain.from_iterable(groups.values()))
        # A deterministic tie break preserves the original order of the pool.
        return sorted(counts, key=lambda job_id: (-counts[job_id], job_id))[:limit]


def build_market(rows) -> SkillMarket:
    postings = {}
    variants = {}
    total = tagged = 0
    for job_id, tags in rows:
        total += 1
        unique = set()
        for tag in tags if isinstance(tags, list) else ():
            if not isinstance(tag, str):
                continue
            if tag not in variants:
                variants[tag] = tuple(normalize_skill(tag))
            unique.update(variants[tag])
        if unique:
            tagged += 1
        for key in unique:
            postings.setdefault(key, []).append(job_id)
    frequency = {k: round(len(ids) / total, 3) for k, ids in postings.items()}
    return SkillMarket(postings, frequency, total, tagged)


def _scan() -> SkillMarket:
    from database import CrawledJob, get_session
    with get_session() as session:
        rows = session.query(CrawledJob.id, CrawledJob.skill_tags).filter(recruitment_filter()).all()
    return build_market(rows)


_index = PublicSnapshot[SkillMarket](30)


def current_market() -> SkillMarket:
    return _index.get(_scan)


def learning_frequencies() -> dict[str, float]:
    return current_market().popularity
