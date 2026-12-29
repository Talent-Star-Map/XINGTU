"""Shared, deterministic matching contract. Source evidence never adds points."""
import hashlib
import json
import math
import re

SCORE_VERSION = 'v4.0.0-shared'
WEIGHTS = {'skill': .40, 'experience': .20, 'education': .15, 'location': .15, 'salary': .10}


def bounded(value):
    value = float(value)
    return round(min(100, max(0, value))) if math.isfinite(value) else 0


def dimensions(scores):
    result = {k: {'score': bounded(scores[k]), 'weight': weight} for k, weight in WEIGHTS.items()}
    for item in result.values():
        item['weighted'] = round(item['score'] * item['weight'], 2)
    return result, bounded(sum(item['weighted'] for item in result.values()))


def salary_range_k(value):
    """Monthly ranges in K, preserving decimals and ignoring a trailing N薪."""
    text = re.sub(r'\s+', '', str(value or '')).casefold()
    text = re.split(r'[·・]|[×*x,，]?\d+薪', text, maxsplit=1)[0]
    if not text or any(t in text for t in ('年', '日', '天', '时', '面议', '保密', '起', '以上', '以下', '+')):
        return 0, 0
    text = text.removeprefix('月薪').removesuffix('/月').removesuffix('每月').strip('￥¥:：')
    text = re.sub(r'(?<=\d)[,，](?=\d{3}(?:\D|$))', '', text)
    parts = re.split(r'[-～~—–至到]', text)
    if len(parts) > 2:
        return 0, 0
    bounds = [re.fullmatch(r'(\d{1,9}(?:\.\d+)?)((?:万|千|k|w)元?|元)?', part) for part in parts]
    if not all(bounds):
        return 0, 0
    units = [(m[2] or '')[:1] for m in bounds]
    inferred = next(filter(None, units), '')
    def in_k(number, unit):
        factor = {'万': 10, 'w': 10, '千': 1, 'k': 1, '元': .001}
        return round(number * factor.get(unit or inferred, .001 if number >= 1000 else 1), 6)
    low, *rest = [in_k(float(m[1]), unit) for m, unit in zip(bounds, units)]
    high = rest[0] if rest else low
    return (low, high) if 0 < low <= high else (0, 0)


def complete_profile(profile, person):
    """The same fallback for diagnosis, recommendations and enterprise matching."""
    from services.dimension_scores import parse_years_mid
    output = dict(profile)
    def get(key):
        return person.get(key) if isinstance(person, dict) else getattr(person, key, None)
    if not output.get('education'):
        output['education'] = get('education') or ''
    if output.get('experience_years') is None:
        output['experience_years'] = parse_years_mid(get('experience') or '')
    if not output.get('salary_min') and not output.get('salary_max'):
        output['salary_min'], output['salary_max'] = salary_range_k(get('expected_salary'))
    for key in ('target_city', 'city'):
        if not output.get(key):
            output[key] = get(key) or ''
    return output


def location_score(location, target_city='', current_city=''):
    from services.china_regions import province_for_city, cities_in
    target = target_city or current_city
    if any(word in str(value).lower() for value in (location, target) for word in ('远程', 'remote', '不限', '全国', 'anywhere')):
        return 75
    if not location or not target:
        return 55
    def cities(value):
        known = cities_in(value)
        return known or {part.strip().removesuffix('市') for part in re.split(r'[,，、/|;；\s]+', str(value)) if part.strip()}
    left, right = cities(location), cities(target)
    if left & right:
        return 90
    a = {province_for_city(c) for c in left} - {None}
    b = {province_for_city(c) for c in right} - {None}
    return 72 if a & b else 25


def dimension_scorer(*, cache_size=0):
    """Score the same fields for one diagnosis or a batch of people and jobs.

    Only a batch opts into memoization, and its caches live for that request.
    """
    from functools import lru_cache
    from services.dimension_scores import calc_experience_score, calc_education_score, calc_salary_score

    memo = lru_cache(maxsize=cache_size) if cache_size else (lambda function: function)
    experience = memo(calc_experience_score)
    education = memo(calc_education_score)
    salary = memo(calc_salary_score)
    location = memo(location_score)

    @memo
    def combine(coverage, years, degree, pay, city):
        return dimensions({'skill': coverage, 'experience': years, 'education': degree,
                           'salary': pay, 'location': city})

    def score(profile, job, coverage):
        return combine(coverage,
                       experience(profile.get('experience_years'), job.get('experience', '')),
                       education(profile.get('education', ''), job.get('education', '')),
                       salary(profile.get('salary_min', 0), profile.get('salary_max', 0), job.get('salary', '')),
                       location(job.get('location', ''), profile.get('target_city', ''), profile.get('city', '')))

    return score


score_dimensions = dimension_scorer()


def cache_fingerprint(profile, job=None, **options):
    # Full normalized inputs + algorithm version; never just user/job IDs or skills.
    payload = {'version': SCORE_VERSION, 'profile': profile, 'job': job, 'options': options}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()
