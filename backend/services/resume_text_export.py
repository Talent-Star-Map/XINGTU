"""从投递版可见内容生成 TXT 和 Word 共用的字段。"""
import re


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


def public_url(value) -> str:
    url = str(value or '').strip()
    return url if re.fullmatch(r'https?://[^\s]+', url, re.I) else ''
