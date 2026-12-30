"""
AI 简历生成/优化服务 — 调用 LLM 路由层（services/llm.py）

职责：
    1. build_resume_from_profile(profile, params, polish) — 基于用户已有资料构建 6 区块简历
    2. optimize_section(section) — 优化某个区块的措辞

设计要点（2026-10-22 改造）：
    - **不再凭空生成**：事实层（姓名/手机/邮箱/学校/学历/公司/职位/时间/项目）全部来自
      用户已填资料与已有简历，本地构建，模型碰不到这些字段
    - **润色由用户选择**：polish=False 直接用本地版本；polish=True 才交给模型改写措辞，
      并且结果要过 `resume_polish.guard_sections` 校验（数字、公司名、学校名都必须在已知范围内）
    - Mock 模式或 AI 总开关关闭时不调模型，避免把示例简历「张小明」当成生成结果
    - 复用 services/llm.py 的统一入口 complete(tier, system, messages, json_mode)
    - max_tokens 给足（8K 会截断 JSON，见 JadeAI issue#87）
    - 输出结构严格对齐前端 types/resume.ts 的区块结构

@owner: XINGTU 团队（AI 简历中心）
"""

import json
import re
from typing import Optional

from services.llm import complete, LLMTier
from services.resume_import import _group_skills
from services.resume_polish import guard_sections, polish_sections, is_global_enabled, is_mock_mode, mask_contacts

# ─── 6 大区块定义 ────────────────────────────────────────────────────────────
SECTION_TITLES = {
    'personal_info': '个人信息',
    'summary': '个人简介',
    'work_experience': '工作经历',
    'education': '教育背景',
    'skills': '技能特长',
    'projects': '项目经历',
}


def _optimize_system_prompt() -> str:
    return """你是一位简历优化专家。根据用户的要求，优化给定简历区块的内容。

绝对规则：
- 只能改措辞，不得新增事实：不虚构公司、学校、项目、时间、业绩数字
- 原文出现的数字必须原样保留，不能改大也不能新增
- 人名、联系方式、公司名、学校名、日期一律不动
- 使用强动词、量化已有成果（没有数字就不要硬造数字）
- CRITICAL: 直接返回优化后的区块 JSON（结构和输入一致），不要 markdown 代码块，不要说明文字"""


def _try_parse_json(text: str) -> Optional[dict]:
    """容错解析 LLM 输出的 JSON"""
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    m = re.search(r'```(?:json)?\s*([\s\S]*?)```', text)
    if m:
        try:
            return json.loads(m.group(1))
        except json.JSONDecodeError:
            pass
    m = re.search(r'\{[\s\S]*\}', text)
    if m:
        try:
            return json.loads(m.group(0))
        except json.JSONDecodeError:
            pass
    return None


def _template_summary(profile: dict, params: dict, job_title: str, skills: list[str]) -> str:
    """用已知事实拼一句简介（不调模型）

    只陈述资料里存在的内容：年限、目标岗位、技能、学校学历。没有的就不写。
    """
    basic = profile.get('basic') or {}
    years = params.get('years_of_experience')
    if years in (None, ''):
        years = basic.get('years')
    # The header and skills section already carry these fields. Avoid appending
    # a second objective and skill list to a user's own introduction.
    head = str(basic.get('bio') or '').strip()
    if head and not (isinstance(years, int) and 0 < years <= 80):
        return head
    bits: list[str] = []
    if job_title and not head:
        bits.append(f'求职意向：{job_title}')
    if isinstance(years, int) and 0 < years <= 80:
        bits.append(f'累计工作经验 {years} 年')
    if skills and not head:
        bits.append('技能：' + '、'.join(skills[:6]))
    # 学校优先取教育经历里的（比个人资料里的 school 干净），学历同理
    edu0 = (profile.get('education') or [{}])[0] if profile.get('education') else {}
    school = edu0.get('institution') or basic.get('school') or ''
    degree = edu0.get('degree') or basic.get('degree') or ''
    if school and school not in head:
        bits.append(f'{school}{degree}' if degree and degree not in school and degree not in head else school)
    elif not school and degree and degree not in head:
        bits.append(degree)
    if head and not bits:
        return head
    if head:
        head += '' if head.endswith(('。', '.', '！', '!', '？', '?')) else '。'
    return head + ('。'.join(bits) + '。' if bits else '')


def prioritize_projects(projects: list[dict], job_title: str, skills=()) -> list[str]:
    """Rank projects stably by the target's terms and return the first project's matches."""
    words = re.findall(r'[a-zA-Z][a-zA-Z0-9+#.]*(?:-[a-zA-Z0-9+#.]+)*', job_title)
    for direction in ('前端', '后端', '数据分析', '数据开发', '运维', '算法', '测试', '产品', '设计',
                      '运营', '安全', '大模型', '自然语言', '视觉', '嵌入式', '移动端', '小程序'):
        if direction in job_title:
            words.append(direction)
    terms = {}
    for term in [*(skills or ()), *words]:
        if isinstance(term, str) and 0 < len(term.strip()) <= 48:
            terms.setdefault(term.strip().casefold(), term.strip())
    if not terms or not projects:
        return []

    def matches(item):
        # Do not count a technical term from a URL, date or an internal ID.
        plain = ' '.join(str(item.get(k) or '') for k in (
            'name', 'description', 'technologies', 'highlights')).casefold()
        return [label for term, label in terms.items()
                if (re.search(r'(?<![a-z0-9+#])' + re.escape(term) + r'(?![a-z0-9+#])', plain)
                    if term.isascii() else term in plain)]

    projects.sort(key=lambda item: len(matches(item)), reverse=True)
    return matches(projects[0])


def _local_sections(profile: dict, params: dict) -> dict:
    """本地构建 6 区块 —— 只搬运资料，不生成事实"""
    basic = profile.get('basic') or {}
    job_title = (params.get('job_title') or basic.get('targetPosition') or '').strip()

    skills: list[str] = []
    for s in list(params.get('skills') or []) + list(profile.get('skills') or []):
        name = str(s).strip()
        if name and name not in skills:
            skills.append(name)

    work = []
    for i, item in enumerate(profile.get('work') or []):
        work.append({
            'id': str(i + 1),
            'company': item.get('company', ''),
            'position': item.get('position', ''),
            'location': item.get('location', ''),
            'startDate': item.get('startDate') or '',
            'endDate': item.get('endDate') or None,
            'current': bool(item.get('current')),
            'description': item.get('description', ''),
            'technologies': item.get('technologies') or [],
            'highlights': item.get('highlights') or [],
        })

    education = []
    for i, item in enumerate(profile.get('education') or []):
        education.append({
            'id': str(i + 1),
            'institution': item.get('institution', ''),
            'degree': item.get('degree', ''),
            'field': item.get('field', ''),
            'location': item.get('location', ''),
            'startDate': item.get('startDate') or '',
            'endDate': item.get('endDate') or '',
            'gpa': item.get('gpa', ''),
            'highlights': item.get('highlights') or [],
        })

    projects = []
    for i, item in enumerate(profile.get('projects') or []):
        projects.append({
            'id': str(i + 1),
            'name': item.get('name', ''),
            'url': item.get('url', ''),
            'startDate': item.get('startDate') or '',
            'endDate': item.get('endDate') or '',
            'description': item.get('description', ''),
            'technologies': item.get('technologies') or [],
            'highlights': item.get('highlights') or [],
        })

    if params.get('prioritize_projects'):
        # Only confirmed skills may affect ordering. Never merge a posting's labels into personal facts.
        highlighted = {s.strip().casefold() for s in params.get('priority_skills', ()) if len(s) <= 48}
        prioritize_projects(projects, job_title, [skill for skill in skills if skill.casefold() in highlighted])

    return {
        'personal_info': {
            'fullName': basic.get('fullName', ''),
            'jobTitle': job_title,
            'email': basic.get('email', ''),
            'phone': basic.get('phone', ''),
            'location': basic.get('city', ''),
            **{key: basic.get(key) or '' for key in ('website', 'github', 'linkedin')},
        },
        'summary': {'text': _template_summary(profile, params, job_title, skills)},
        'work_experience': {'items': work},
        'education': {'items': education},
        'skills': {'categories': _group_skills(skills) if skills else []},
        'projects': {'items': projects},
    }


def build_resume_from_profile(profile: dict, params: dict, polish: bool = True) -> dict:
    """按用户已有资料生成简历

    profile: services/resume_profile.collect_profile() 的返回值
    params:  job_title / years_of_experience / skills / industry / language
    polish:  是否让模型润色措辞（用户自主选择）

    返回 {success, data: {resume, source, polished, profile_meta, warnings}, error}
    """
    sections = _local_sections(profile, params)
    polished = False
    source = 'profile'

    warnings: list[str] = []
    if not (profile.get('has_any') or sections['skills']['categories'] or (profile.get('basic') or {}).get('bio')):
        warnings.append('你的账号还没有填写任何资料，已生成空白框架，请先补个人信息')
    elif profile.get('missing'):
        personal = sections['personal_info']
        if not (personal.get('email') or personal.get('phone')):
            warnings.append('投递前请留一个联系方式，手机号或邮箱任选其一。')
    if not (sections['work_experience']['items'] or sections['projects']['items']):
        warnings.append('没有工作或项目经历，这部分留空了，请在编辑器里补充')

    if polish:
        result = polish_sections(sections, profile, params)
        if result and result.get('sections') and result['sections'] != sections:
            sections = result['sections']
            polished = True
            source = 'profile+ai'
        else:
            # 模型没配、Mock 模式、输出不合规都会走到这里：如实告诉用户，别假装润色过
            warnings.append('AI 润色这次没有生效（模型未启用或返回内容不合规），已使用资料原文')

    return {
        'success': True,
        'data': {
            'resume': sections,
            'source': source,
            'polished': polished,
            'profile_meta': {
                'filled': profile.get('filled') or [],
                'missing': profile.get('missing') or [],
                'has_any': bool(profile.get('has_any')),
                'skill_count': len(profile.get('skills') or []),
                'work_count': len(profile.get('work') or []),
                'source_resume_id': (profile.get('source_resume') or {}).get('id'),
            },
            'warnings': warnings,
        },
        'error': None,
    }


def optimize_section(section_type: str, content: dict, instruction: str = '优化措辞', language: str = 'zh') -> dict:
    """优化简历某个区块的内容（编辑器里用户主动点的那次）

    section_type: personal_info/summary/work_experience/education/skills/projects
    content:      该区块当前内容（dict）
    instruction:  用户想怎么改
    返回: {success, data: {content: 优化后dict, source}, error}
    """
    if section_type not in ('summary', 'work_experience', 'projects'):
        return {'success': False, 'error': '姓名、技能和教育信息请直接在原文中修改。'}
    if not (content.get('text') or any(isinstance(x, dict) and (x.get('description') or x.get('highlights'))
                                      for x in content.get('items') or [])):
        return {'success': False, 'error': '先写下自己做过的事，再让 AI 帮你优化措辞。'}
    prompt = f"""请优化以下「{SECTION_TITLES.get(section_type, section_type)}」区块。用户要求：{instruction}

原始内容（JSON）:
{json.dumps(content, ensure_ascii=False)}

返回优化后的区块 JSON（结构和输入一致，直接输出 JSON，不要 markdown 代码块）。"""

    try:
        if is_mock_mode() or not is_global_enabled():
            return {'success': False, 'error': 'AI 润色暂时不可用，原文已保留。'}
        result = complete(
            LLMTier.STRONG,
            _optimize_system_prompt(),
            [{'role': 'user', 'content': mask_contacts(prompt)}],
            json_mode=True,
            max_tokens=8192,
        )
        data = result.get('raw')
        if not data:
            data = _try_parse_json(result.get('text', ''))
        if not isinstance(data, dict):
            return {'success': False, 'error': '这次没有收到有效建议，原文已保留。'}
        if section_type == 'summary':
            proposal = {'summary': data}
        else:
            key = 'work' if section_type == 'work_experience' else 'projects'
            original = content.get('items') or []
            changed = data.get('items') or []
            if len(original) != len(changed):
                return {'success': False, 'error': '经历数量发生变化，已保留原文。'}
            proposal = {key: [dict(new, index=i + 1) for i, (old, new) in enumerate(zip(original, changed))
                              if isinstance(new, dict) and new.get('id', old.get('id')) == old.get('id')]}
        safe = guard_sections({section_type: content}, proposal, {})[section_type]
        if safe == content:
            return {'success': False, 'error': '没有可直接采用的改写，原文已保留。可补充个人职责或成果后再试。'}
        return {'success': True, 'data': {'content': safe, 'source': result.get('provider', 'llm')}, 'error': None}
    except Exception:
        return {'success': False, 'error': 'AI 润色暂时不可用，原文已保留，请稍后再试。'}
