"""从投递版可见内容生成 TXT 和 Word 共用的字段。"""
import re
from urllib.parse import urlsplit


def public_url(value) -> str:
    """Return only complete HTTP addresses without embedded credentials."""
    url = value.strip() if isinstance(value, str) else ''
    if not re.fullmatch(r'https?://[^\s\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+', url, re.I):
        return ''
    try:
        parsed = urlsplit(url)
        if not parsed.hostname or parsed.username is not None or re.search(r'[<>^|%]', parsed.netloc):
            return ''
        _ = parsed.port  # Reject malformed or out-of-range ports.
    except ValueError:
        return ''
    return url


def _profile_link(value) -> str:
    # Handles and unqualified domains stay as text. Never infer a destination.
    text = value.strip() if isinstance(value, str) else ''
    handle = text.removeprefix('@')
    if handle and not handle.startswith('/') and not re.search(r'[:@\\\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', handle):
        return text
    return public_url(text)


def heading(sections: list[dict]) -> tuple[str, list[str]]:
    # The saved version title is for the owner's file list, not the applicant's name.
    info = next((s.get('content') or {} for s in sections
                 if s.get('section_type') == 'personal_info' and s.get('visible', 1)), {})
    lines = []
    for keys in (('jobTitle',), ('email', 'phone', 'wechat', 'location'),
                 ('website', 'github', 'linkedin')):
        values = (_profile_link(info[k]) if k in ('website', 'github', 'linkedin') else str(info[k]).strip()
                  for k in keys if info.get(k))
        text = '  ·  '.join(filter(None, values))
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
        if not isinstance(row, dict) or not (url := public_url(row.get('url'))):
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
        kind = section['section_type']
        content = section.get('content')
        if kind == 'qr_codes':
            items = list(_portfolio_items(section.get('content')))
            if not items:
                continue
            section = {**section, 'content': {'items': items}}
        elif isinstance(content, dict) and kind == 'personal_info':
            profile = dict(content)
            profile.pop('customLinks', None)  # No corresponding field in the editor or templates.
            for key in ('website', 'linkedin', 'github'):
                if key in profile:
                    profile[key] = _profile_link(profile[key])
            section = {**section, 'content': profile}
        elif kind in ('projects', 'certifications', 'github') and isinstance(content, dict):
            key = 'repoUrl' if kind == 'github' else 'url'
            rows = content.get('items')
            if isinstance(rows, list):
                items = [{**row, key: public_url(row[key])} if key in row else row
                         for row in rows if isinstance(row, dict)]
                section = {**section, 'content': {**content, 'items': items}}
        result.append(section)
    return result
