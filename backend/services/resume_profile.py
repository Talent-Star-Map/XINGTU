"""
用户资料汇总 —— AI 生成简历的唯一事实来源

生成简历时使用个人资料，以及最近一份有内容的用户简历中的可见区块。
自动生成的版本不作为下一次生成的事实来源。个人图谱、面试等调用方可按需
合并学习路径中标记的技能；两个简历入口均不自动引入这些技能。

设计原则：
    - 只读，不改任何数据
    - 缺什么就返回空，不做任何推测（不猜城市、不猜毕业时间）
    - 输出的 filled / missing 给前端弹窗展示，让用户知道这次生成会用到什么
"""

import json
import re
from typing import Optional

from sqlalchemy import inspect, text

from database import Jobseeker, Resume, ResumeSection

# 技能分隔符：中英文逗号、顿号、分号、斜杠、竖线、换行
_SKILL_SPLIT = re.compile(r'[,，、;；/|｜\n\r\t]+')


def split_skills(raw) -> list[str]:
    """把「Python、Java, MySQL」这类字符串拆成技能列表（去重保序）"""
    if not raw:
        return []
    if isinstance(raw, (list, tuple)):
        items: list[str] = []
        for x in raw:
            items.extend(split_skills(x))
        return items
    out: list[str] = []
    for part in _SKILL_SPLIT.split(str(raw)):
        name = part.strip().strip('·-—*• ')
        if name and len(name) <= 40 and name not in out:
            out.append(name)
    return out


def parse_years(raw) -> Optional[int]:
    """从「3年」「三年工作经验」「应届生」这类文本里解析年限，解析不出返回 None"""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    # 工作年限区间和“在校实习”都不能推断为某个精确的全职年数。
    if re.search(r'[-~～至—–+]|以上|以下|不足|以内|超过|不到|多|半|个月|实习|在校|[.．]', s):
        return None
    m = re.fullmatch(r'(?:工作)?(\d{1,2})\s*(?:年(?:工作经验|经验)?)?', s)
    if m:
        return int(m.group(1)) if int(m.group(1)) <= 80 else None
    cn = {'一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5,
          '六': 6, '七': 7, '八': 8, '九': 9, '十': 10}
    m = re.fullmatch(r'([一二两三四五六七八九十])\s*年(?:工作经验|经验)?', s)
    if m:
        return cn.get(m.group(1))
    if s in ('应届生', '应届毕业生', '应届', '无工作经验'):
        return 0
    return None


# 早期「AI 生成简历」保存下来的标题样式
_AI_TITLE_HINT = re.compile(r'AI生成|AI 生成|AI润色|AI 润色|资料生成|小星定制', re.I)

# 学历词：用来把误写进「学校」字段的学历拆出来
_DEGREE_WORDS = ('博士', '硕士', '本科', '大专', '专科', '研究生')


def normalize_school_degree(school: str, degree: str) -> tuple[str, str]:
    """清洗「数据科学与大数据技术（本科）」这类把学历塞进学校的写法

    老解析器把专业和学历一起写进了 school，直接拼进简介会出现「…（本科）本科」。
    这里只做括号剥离与学历回填，不猜学校名（猜错比留空更糟）。
    """
    s = (school or '').strip()
    d = (degree or '').strip()
    if not s:
        return s, d
    for w in _DEGREE_WORDS:
        if f'（{w}）' in s or f'({w})' in s:
            s = s.replace(f'（{w}）', '').replace(f'({w})', '').strip()
            d = d or w
    return s, d


def _renumber(items: list[dict], prefix: str) -> list[dict]:
    """给条目重编 id（复制自已有简历时 id 会重复）"""
    out = []
    for i, item in enumerate(items or []):
        if not isinstance(item, dict):
            continue
        copy = dict(item)
        copy['id'] = f'{prefix}-{i + 1}'
        out.append(copy)
    return out


# Keep origin inside the existing JSON payload. It follows a copy or rename,
# and is stripped from the public content, downloads, and model context.
ORIGIN_KEY = '_xingtu_generated'


def public_content(content):
    if isinstance(content, dict) and ORIGIN_KEY in content:
        return {k: v for k, v in content.items() if k != ORIGIN_KEY}
    return content


def _section_map(session, resume_id: int) -> dict[str, dict]:
    """取某份简历的 区块类型 → content"""
    rows = (session.query(ResumeSection)
            .filter(ResumeSection.resume_id == resume_id, ResumeSection.visible == 1)
            .order_by(ResumeSection.sort_order).all())
    out: dict[str, dict] = {}
    for r in rows:
        if isinstance(r.content, dict):
            out.setdefault(r.section_type, public_content(r.content))
    return out


def _skills_from_sections(sections: dict[str, dict]) -> list[str]:
    out: list[str] = []
    cats = (sections.get('skills') or {}).get('categories') or []
    for cat in cats:
        for s in (cat or {}).get('skills') or []:
            name = str(s).strip()
            if name and name not in out:
                out.append(name)
    return out


def _mastered_skills(session, user_id: int) -> list[str]:
    """学习路径里标记为「已掌握」的技能；表不存在或查询失败时返回空"""
    try:
        rows = session.execute(
            text('SELECT skill_name FROM user_skills WHERE user_id = :uid AND mastered = 1'),
            {'uid': user_id},
        ).fetchall()
    except Exception:
        return []
    out: list[str] = []
    for (name,) in rows:
        name = str(name or '').strip()
        if name and name not in out:
            out.append(name)
    return out


def _project_items_from_raw(raw) -> list[dict]:
    """jobseekers.projects 是个文本字段，兼容 JSON 数组与普通字符串"""
    if not raw:
        return []
    data = raw
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return []
        try:
            data = json.loads(s)
        except Exception:
            return []
    if isinstance(data, dict):
        data = [data]
    if not isinstance(data, list):
        return []
    items: list[dict] = []
    for i, x in enumerate(data):
        if isinstance(x, str):
            name, desc = x.strip(), ''
        elif isinstance(x, dict):
            name = str(x.get('name') or x.get('title') or x.get('project') or '').strip()
            desc = str(x.get('description') or x.get('desc') or x.get('detail') or '').strip()
        else:
            continue
        if not name and not desc:
            continue
        data_item = x if isinstance(x, dict) else {}
        highlights = data_item.get('highlights') or []
        if isinstance(highlights, str):
            highlights = [highlights]
        highlights = [h.strip() for h in highlights if isinstance(h, str) and h.strip()] if isinstance(highlights, list) else []
        role = str(data_item.get('role') or '').strip()
        if role and role not in desc and not any(role in h for h in highlights):
            highlights.insert(0, '个人职责：' + role)
        url = str(data_item.get('url') or '').strip()
        items.append({
            'id': f'proj-{i + 1}',
            'name': name or desc[:30],
            'url': url if re.match(r'^https?://', url, re.I) else '',
            'startDate': str(data_item.get('startDate') or '').strip(),
            'endDate': str(data_item.get('endDate') or '').strip(),
            'description': desc if name or len(desc) > 30 else '',
            'technologies': split_skills(data_item.get('technologies') or []),
            'highlights': highlights,
        })
    return items


def _filled(value):
    if isinstance(value, list):
        return any(_filled(item) for item in value)
    if isinstance(value, dict):
        return any(_filled(item) for key, item in value.items()
                   if key not in ('id', 'photo', 'avatar', 'photoSize', 'photoShape', 'current', ORIGIN_KEY))
    return isinstance(value, str) and bool(value.strip())


def _original_sections(session, versions):
    # Read small batches so that empty drafts cannot hide the last source
    # and a long version history does not load all photos on every request.
    offset = 0
    while True:
        batch = versions.offset(offset).limit(8).all()
        if not batch:
            break
        sections = {r.id: {} for r in batch}
        generated = set()
        rows = session.query(ResumeSection).filter(ResumeSection.resume_id.in_(list(sections))).order_by(ResumeSection.sort_order)
        for r in rows:
            if not isinstance(r.content, dict):
                continue
            if r.content.get(ORIGIN_KEY):
                generated.add(r.resume_id)
            if r.visible and r.section_type in ('personal_info', 'summary', 'work_experience', 'education', 'skills', 'projects'):
                sections[r.resume_id].setdefault(r.section_type, public_content(r.content))
        for version in batch:
            if version.id not in generated and _filled(sections[version.id]):
                return version, sections[version.id]
        if len(batch) < 8:
            break
        offset += len(batch)
    return None, {}


def collect_profile(session, user_id: int, *, for_generation: bool = False, include_learning: bool = True) -> dict:
    """汇总用户已有资料（账号资料 + 最近更新的一份简历）"""
    seeker = session.query(Jobseeker).filter(Jobseeker.id == user_id).first()

    versions = session.query(Resume).filter(Resume.user_id == user_id)
    if for_generation:
        # 目标版本即使改过标题也不作为新事实。早期部署可能还没有助手绑定表。
        if inspect(session.connection()).has_table('resume_target_bindings'):
            from services.career_schema import bindings
            from sqlalchemy import select
            versions = versions.filter(~Resume.id.in_(
                select(bindings.c.resume_id).where(bindings.c.owner == f'jobseeker:{user_id}')))
        for hint in ('AI生成', 'AI 生成', 'AI润色', 'AI 润色', '资料生成', '小星定制'):
            versions = versions.filter((Resume.title.is_(None)) | (~Resume.title.contains(hint)))
    versions = versions.order_by(Resume.updated_at.desc(), Resume.id.desc())
    if for_generation:
        latest, sections = _original_sections(session, versions)
    else:
        latest = versions.first()
        sections = _section_map(session, latest.id) if latest else {}

    school_raw = (seeker.school or '').strip() if seeker else ''
    degree_raw = (seeker.education or '').strip() if seeker else ''
    school_clean, degree_clean = normalize_school_degree(school_raw, degree_raw)
    basic = {
        'fullName': (seeker.real_name or '').strip() if seeker else '',
        'phone': (seeker.phone or '').strip() if seeker else '',
        'email': (seeker.email or '').strip() if seeker else '',
        'city': ((seeker.city or '') or (seeker.target_city or '')).strip() if seeker else '',
        'school': school_clean,
        'degree': degree_clean,
        'targetPosition': (seeker.target_position or '').strip() if seeker else '',
        'expectedSalary': (seeker.expected_salary or '').strip() if seeker else '',
        'bio': (seeker.bio or '').strip() if seeker else '',
        'years': parse_years(seeker.experience) if seeker else None,
    }

    if for_generation:
        # 原简历里已填写、账号尚未补充的基础信息不应在重新制作时丢失。
        personal = sections.get('personal_info') or {}
        for key in ('fullName', 'email', 'phone'):
            basic[key] = basic[key] or str(personal.get(key) or '').strip()
        basic['city'] = (seeker.city or '').strip() if seeker else ''
        basic['city'] = basic['city'] or str(personal.get('location') or '').strip()
        basic['bio'] = basic['bio'] or str((sections.get('summary') or {}).get('text') or '').strip()
        for key in ('website', 'github', 'linkedin'):
            basic[key] = str(personal.get(key) or '').strip()
    # 技能按资料来源去重，学习记录由调用方决定是否合并。
    profile_skills = split_skills(seeker.skills) if seeker else []
    resume_skills = _skills_from_sections(sections)
    learned = _mastered_skills(session, user_id) if include_learning else []
    skills: list[str] = []
    for group in (profile_skills, resume_skills, learned):
        for s in group:
            if s not in skills:
                skills.append(s)

    work = _renumber((sections.get('work_experience') or {}).get('items') or [], 'work')
    education = _renumber((sections.get('education') or {}).get('items') or [], 'edu')
    projects = _renumber((sections.get('projects') or {}).get('items') or [], 'proj')
    if not projects and seeker:
        projects = _project_items_from_raw(seeker.projects)

    # 个人资料里只有学校/学历、没有教育条目时，补一条（时间留空，不猜）
    if not education and (basic['school'] or basic['degree']):
        education = [{
            'id': 'edu-1',
            'institution': basic['school'],
            'degree': basic['degree'],
            'field': '',
            'location': '',
            'startDate': '',
            'endDate': '',
            'gpa': '',
            'highlights': [],
        }]

    filled: list[str] = []
    missing: list[str] = []
    checks = [
        ('姓名', basic['fullName']),
        ('手机号', basic['phone']),
        ('邮箱', basic['email']),
        ('所在城市', basic['city']),
        ('学校', basic['school'] or (education[0].get('institution') if education else '')),
        ('学历', basic['degree'] or (education[0].get('degree') if education else '')),
        ('目标岗位', basic['targetPosition']),
        ('技能', skills),
        ('工作经历', work),
        ('教育经历', education),
        ('项目经历', projects),
    ]
    for label, value in checks:
        (filled if value else missing).append(label)

    return {
        'basic': basic,
        'skills': skills,
        'work': work,
        'education': education,
        'projects': projects,
        'filled': filled,
        'missing': missing,
        'has_any': bool(filled),
        'source_resume': {
            'id': latest.id if latest else None,
            'title': latest.title if latest else '',
            # 标题里带这些字样说明内容是模型写过的，前端要提醒用户核对再使用
            'ai_generated': bool(latest and _AI_TITLE_HINT.search(latest.title or '')),
        },
        'skill_sources': {
            'profile': len(profile_skills),
            'resume': len(resume_skills),
            'learned': len(learned),
        },
    }


def profile_preview(profile: dict) -> dict:
    """给前端弹窗看的精简版（不含经历明细，避免几百行 JSON 传过去）"""
    basic = profile['basic']
    edu0 = (profile.get('education') or [{}])[0] if profile.get('education') else {}
    return {
        'fullName': basic['fullName'],
        'phone': basic['phone'],
        'email': basic['email'],
        'city': basic['city'],
        # 教育经历里的学校更可信：个人资料的 school 字段历史上有把专业写进去的
        'school': edu0.get('institution') or basic['school'],
        'degree': edu0.get('degree') or basic['degree'],
        'targetPosition': basic['targetPosition'],
        'years': basic['years'],
        'skills': profile['skills'],
        'skillCount': len(profile['skills']),
        'workCount': len(profile['work']),
        'educationCount': len(profile['education']),
        'projectCount': len(profile['projects']),
        'projectNames': [p.get('name') for p in profile['projects'] if p.get('name')][:4],
        'hasBio': bool(basic.get('bio')),
        'hasMaterial': bool(profile['projects'] or profile['work'] or profile['skills']
                            or profile['education'] or basic.get('bio')),
        'filled': profile['filled'],
        'missing': profile['missing'],
        'hasAny': profile['has_any'],
        'sourceResume': {
            'id': (profile.get('source_resume') or {}).get('id'),
            'title': (profile.get('source_resume') or {}).get('title', ''),
            'aiGenerated': bool((profile.get('source_resume') or {}).get('ai_generated')),
        },
    }
