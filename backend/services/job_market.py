"""Bounded reuse of non-personal skill postings.

The index is used only to shortlist ids and estimate aggregate demand. Each
recommendation reads its job cards again before scoring, so revoked listings,
changed pay and edited evidence do not survive as cached recommendations.
"""
from collections import Counter
from dataclasses import dataclass
from itertools import chain
from services.public_snapshot import PublicSnapshot

from services.skill_claims import evidence, family, forms, requirements
from services.posting_evidence import recruitment_filter


@dataclass(frozen=True)
class SkillMarket:
    postings: dict[str, list[int]]
    popularity: dict[str, float]
    versioned: dict[int, frozenset[str]]
    total: int
    tagged: int

    def candidates(self, skills: list[str], limit: int = 50) -> list[int]:
        # Count each distinct skill once, including a known alias of a job tag.
        # A pair of aliases in one profile must not receive two votes.
        groups = {}
        for name in skills:
            key = family(name)
            if key:
                groups.setdefault(key, self.postings.get(key, ()))
        counts = Counter(chain.from_iterable(groups.values()))
        # Version-specific posts require at least one supported claim. Count
        # family-only interest as a tie-breaker, never a qualification.
        known = evidence(skills).keys()
        direct = {job_id: len(keys & known) for job_id, keys in self.versioned.items() if job_id in counts}
        eligible = (job_id for job_id in counts if direct.get(job_id, 1))
        return sorted(eligible, key=lambda i: (-direct.get(i, counts[i]), -counts[i], i))[:limit]


def build_market(rows) -> SkillMarket:
    postings = {}
    variants, versioned = {}, {}
    total = tagged = 0
    for job_id, tags in rows:
        total += 1
        unique = set()
        needs_version = False
        for tag in tags if isinstance(tags, list) else ():
            if not isinstance(tag, str):
                continue
            if tag not in variants:
                variants[tag] = forms(tag)
            keys = variants[tag]
            if keys:
                unique.add(keys[-1])
                needs_version |= len(keys) > 1
        if needs_version:
            versioned[job_id] = frozenset(requirements(tags))
        if unique:
            tagged += 1
        for key in unique:
            postings.setdefault(key, []).append(job_id)
    frequency = {k: round(len(ids) / total, 3) for k, ids in postings.items()}
    return SkillMarket(postings, frequency, versioned, total, tagged)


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
