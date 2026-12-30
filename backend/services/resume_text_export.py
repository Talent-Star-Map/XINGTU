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


# The editor persists import metadata and can hold fields not drawn on paper.
# Anonymous readers get only what the eleven paper modules can display.
_PROFILE = ('fullName jobTitle age gender politicalStatus ethnicity hometown maritalStatus '
            'yearsOfExperience educationLevel email phone wechat location website linkedin github '
            'avatar avatarShape').split()
_ITEM_FIELDS = {
    'work_experience': 'company position location startDate endDate current description technologies highlights',
    'education': 'institution degree field location startDate endDate gpa highlights',
    'skills': 'name skills',
    'projects': 'name url startDate endDate description technologies highlights',
    'certifications': 'name issuer date url',
    'languages': 'language proficiency',
    'github': 'name repoUrl stars language description',
    'qr_codes': 'label url',
    'custom': 'title subtitle date description',
}


def _paper_fields(row, keys):
    result = {}
    for key in keys:
        value = row.get(key)
        if key in ('skills', 'technologies', 'highlights'):
            if isinstance(value, list):
                result[key] = [s for s in value if isinstance(s, str)]
        elif key == 'avatar':
            if isinstance(value, str) and value.startswith(('data:image/jpeg;base64,', 'data:image/png;base64,',
                                                            'data:image/webp;base64,')):
                result[key] = value
        elif isinstance(value, (str, int, float)):
            result[key] = value
    return result


def shared_paper(data: dict) -> dict:
    """Use local display keys, never the owner's title, edit dates or stored identifiers."""
    result = []
    has_profile = False
    for section in presentation_sections(data['sections']):
        kind = section['section_type']
        content = section.get('content')
        if not isinstance(content, dict):
            continue
        if kind == 'personal_info':
            # Templates render just the first visible profile.
            if has_profile:
                continue
            has_profile = True
            shown = _paper_fields(content, _PROFILE)
        elif kind == 'summary':
            shown = _paper_fields(content, ('text',))
            if not shown.get('text'):
                continue
        elif kind in _ITEM_FIELDS:
            group = 'categories' if kind == 'skills' else 'items'
            rows = content.get(group)
            if not isinstance(rows, list):
                continue
            fields = _ITEM_FIELDS[kind].split()
            items = [_paper_fields(row, fields) for row in rows if isinstance(row, dict)]
            if not items or (kind == 'skills' and not any(row.get('skills') for row in items)):
                continue
            shown = {group: [dict(item, id=str(i)) for i, item in enumerate(items)]}
        else:
            continue
        index = len(result)
        result.append(dict(id=index, section_type=kind, title='' if kind == 'personal_info' else section['title'],
                           content=shown, sort_order=index, visible=1))
    return dict(title='在线简历', template_key=data['template_key'], language=data['language'], sections=result)
