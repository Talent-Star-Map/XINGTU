"""Bounded reuse of non-personal skill postings.

The index is used only to shortlist ids and estimate aggregate demand. Each
recommendation reads its job cards again before scoring, so revoked listings,
changed pay and edited evidence do not survive as cached recommendations.
"""
from collections import Counter
from dataclasses import dataclass, field
from functools import cache
from heapq import heappush, heapreplace
from itertools import chain
from typing import NamedTuple

from services.dimension_scores import calc_education_score, calc_experience_score, calc_salary_score
from services.match_contract import dimensions, location_score
from services.public_snapshot import PublicSnapshot

from services.skill_claims import evidence, family, forms, requirements
from services.posting_evidence import pay_label, recruitment_filter


class JobConditions(NamedTuple):
    experience: str
    education: str
    salary: str
    location: str
    has_link: bool
    day: int
    title: str = ''


@dataclass(frozen=True)
class SkillMarket:
    postings: dict[str, list[int]]
    popularity: dict[str, float]
    versioned: dict[int, frozenset[str]]
    sizes: dict[int, int]
    conditions: dict[int, JobConditions]
    total: int
    tagged: int
    # Owner-scoped caches key on this token without retaining old snapshots.
    generation: object = field(default_factory=object, repr=False, compare=False)

    def _hits(self, skills, allowed=None):
        # Count each distinct skill once, including a known alias of a job tag.
        # A pair of aliases in one profile must not receive two votes.
        groups = {}
        for name in skills:
            key = family(name)
            if key:
                groups.setdefault(key, self.postings.get(key, ()))
        hits = chain.from_iterable(groups.values())
        counts = Counter(hits if allowed is None else (i for i in hits if i in allowed))
        # Version-specific posts require at least one supported claim. Count
        # family-only interest as a tie-breaker, never a qualification.
        known = evidence(skills).keys()
        direct = {job_id: len(keys & known) for job_id, keys in self.versioned.items() if job_id in counts}
        return counts, direct

    def candidates(self, skills: list[str], limit: int = 50, *, allowed: set[int] | None = None) -> list[int]:
        counts, direct = self._hits(skills, allowed)
        eligible = (job_id for job_id in counts if direct.get(job_id, 1))
        return sorted(eligible, key=lambda i: (-direct.get(i, counts[i]), -counts[i], i))[:limit]

    def shortlist(self, profile: dict, limit: int = 50, *, allowed: set[int] | None = None) -> list[int]:
        """Use the same five dimensions before the card limit as after it."""
        if limit <= 0:
            return []
        if not self.conditions:
            return self.candidates(profile['skills'], limit, allowed=allowed)
        counts, direct = self._hits(profile['skills'], allowed)
        # A version mismatch cannot count as a supported skill.
        for job_id, hits in direct.items():
            counts[job_id] = hits
        if len(counts) <= limit:
            return [i for i, count in counts.items() if count]

        # Cache repeated field values only for this person's current request.
        experience = cache(lambda v: calc_experience_score(profile.get('experience_years'), v))
        education = cache(lambda v: calc_education_score(profile.get('education', ''), v))
        salary = cache(lambda v: calc_salary_score(profile.get('salary_min', 0), profile.get('salary_max', 0), v))
        location = cache(lambda v: location_score(v, profile.get('target_city', ''), profile.get('city', '')))

        @cache
        def composite(coverage, years, degree, pay, city):
            return dimensions(dict(skill=coverage, experience=years, education=degree,
                                   salary=pay, location=city))[1]

        def rank(i):
            fields = self.conditions[i]
            score = composite(round(100 * counts[i] / self.sizes[i]), experience(fields.experience),
                              education(fields.education), salary(fields.salary), location(fields.location))
            return score, counts[i], fields.has_link, fields.day, -i

        # Only the first limit and the first limit//2 multi-hit jobs can be shown.
        # Keep their existing tie-break order, without sorting every match.
        best, broad = [], []
        for i, count in counts.items():
            if not count:
                continue
            key = (rank(i), i)
            if len(best) < limit:
                heappush(best, key)
            elif key > best[0]:
                heapreplace(best, key)
            if count > 1 and limit >= 2:
                if len(broad) < limit // 2:
                    heappush(broad, key)
                elif key > broad[0]:
                    heapreplace(broad, key)

        ordered = [i for _, i in sorted(best, reverse=True)]
        multiple = [i for _, i in sorted(broad, reverse=True)]
        return list(dict.fromkeys(ordered[:limit - len(multiple)] + multiple + ordered))[:limit]


def build_market(rows, conditions: dict[int, JobConditions] | None = None) -> SkillMarket:
    postings = {}
    variants, versioned, sizes = {}, {}, {}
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
            sizes[job_id] = len(versioned.get(job_id, unique))
            tagged += 1
        for key in unique:
            postings.setdefault(key, []).append(job_id)
    frequency = {k: round(len(ids) / total, 3) for k, ids in postings.items()}
    return SkillMarket(postings, frequency, versioned, sizes, conditions or {}, total, tagged)


def _scan() -> SkillMarket:
    from database import CrawledJob, get_session
    conditions = {}
    # Reuse short, repeated strings only during this scan. Bound the dictionary
    # for imports where nominal fields contain distinct free text.
    pool = {}

    def shared(value):
        return pool.setdefault(value, value) if len(pool) < 8192 else value

    def projected(rows):
        for i, tags, exp, edu, low, high, city, area, link, day, title in rows:
            conditions[i] = JobConditions(
                shared(exp or ''), shared(edu or ''), shared(pay_label(low, high)),
                shared(((city or '') + (area or '')).strip()),
                bool(link), day.toordinal() if day else 0, title or '',
            )
            yield i, tags

    with get_session() as session:
        rows = session.query(
            CrawledJob.id, CrawledJob.skill_tags, CrawledJob.experience, CrawledJob.education,
            CrawledJob.salary_min, CrawledJob.salary_max, CrawledJob.city, CrawledJob.area,
            CrawledJob.source_url != '', CrawledJob.crawl_time, CrawledJob.title,
        ).filter(recruitment_filter()).yield_per(2048)
        # Complete the single pass before releasing the streaming cursor.
        return build_market(projected(rows), conditions)


_index = PublicSnapshot[SkillMarket](30)


def current_market() -> SkillMarket:
    return _index.get(_scan)


def learning_frequencies() -> dict[str, float]:
    return current_market().popularity
