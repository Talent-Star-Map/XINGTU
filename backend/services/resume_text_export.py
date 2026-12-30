"""从投递版可见内容生成 TXT 和 Word 共用的字段。"""
import re
from urllib.parse import urlsplit


def heading(sections: list[dict]) -> tuple[str, list[str]]:
    # The saved version title is for the owner's file list, not the applicant's name.
    info = next((s.get('content') or {} for s in sections
                 if s.get('section_type') == 'personal_info' and s.get('visible', 1)), {})
    lines = []
    for keys in (('jobTitle',), ('email', 'phone', 'wechat', 'location'),
                 ('website', 'github', 'linkedin')):
        text = '  ·  '.join(str(info[k]).strip() for k in keys if info.get(k))
        if text:
            lines.append(text)
    return str(info.get('fullName') or '个人简历'), lines


def date_range(item: dict, *, employment=False) -> str:
    start, end = item.get('startDate'), item.get('endDate')
    if not end and employment and item.get('current') in (True, 1):
        end = '至今'
    return ' – '.join(str(t) for t in (start, end) if t)


def _portfolio_items(content):
    items = content.get('items') if isinstance(content, dict) else None
    for row in items if isinstance(items, list) else ():
        if not isinstance(row, dict) or not isinstance(row.get('url'), str):
            continue
        url = row['url'].strip()
        if not re.fullmatch(r'https?://[^\s\\\x00-\x1f\x7f]+', url, re.I):
            continue
        try:
            parsed = urlsplit(url)
            if not parsed.hostname or parsed.username is not None:
                continue
            _ = parsed.port  # Reject malformed or out-of-range ports.
        except ValueError:
            continue
        label = row.get('label')
        yield {'id': row.get('id'), 'label': label.strip() if isinstance(label, str) else '', 'url': url}


def portfolio_links(content: dict):
    """Keep a readable copy of portfolio URLs in editable and plain-text exports."""
    for row in _portfolio_items(content):
        yield row['label'], row['url']


def presentation_sections(sections: list[dict]) -> list[dict]:
    """Apply visibility to the payload too. Do not mutate the owner's draft."""
    result = []
    for section in sections:
        if not section.get('visible', 1):
            continue
        if section['section_type'] == 'qr_codes':
            items = list(_portfolio_items(section.get('content')))
            if not items:
                continue
            section = {**section, 'content': {'items': items}}
        result.append(section)
    return result


def public_url(value) -> str:
    url = str(value or '').strip()
    return url if re.fullmatch(r'https?://[^\s]+', url, re.I) else ''
