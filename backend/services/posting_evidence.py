"""Separate job observations, inferred roles and unverified pay units."""
from urllib.parse import urlsplit


def recruitment_filter():
    """Legacy postings may not have a source. AI suggestions are trend data."""
    from sqlalchemy import or_
    from database import CrawledJob
    return (CrawledJob.data_type == 1) & or_(CrawledJob.source.is_(None), CrawledJob.source != 'ai_discovered')


def source_link(value):
    raw = str(value or '').strip()
    try:
        parts = urlsplit(raw)
        if parts.scheme in ('http', 'https') and parts.hostname and not parts.username and not parts.password:
            return raw
    except ValueError:
        pass
    return ''


def comparable_pay(low, high):
    # The historical import has no unit field. Small values such as 150–200
    # could be daily rates. Do not scale or compare them as monthly salaries.
    return low is not None and high is not None and 1000 <= low <= high


def pay_label(low, high):
    if comparable_pay(low, high):
        return f'{low / 1000:g}K-{high / 1000:g}K'
    return '薪资待核实' if low or high else '薪资未标明'
