"""
AI 润色 —— 只改措辞，不改事实

为什么单独一个文件：
    润色是把本地构建好的简历交给模型改写表达。模型很容易顺手"补全"公司名、
    学校名或业绩数字，所以润色结果落地前必须过一遍 `guard_sections()`，
    把事实层（姓名/联系方式/公司/职位/学校/时间）强制锁回本地版本。

三道闸：
    1. 事实字段一律以本地为准，AI 返回的同名字段直接丢弃
    2. 条目描述里出现的数字必须来自原文（原文没有数字就不许出现数字）
    3. 不允许出现资料里没有的公司/学校名

任一字段不合规就单独回退到本地版本；整体失败返回 None，由调用方发未润色版本，
不会因为润色失败而让用户点一次生成就报错。
"""

import json
import logging
import re
import time
from typing import Optional

from services.llm import complete, LLMTier, is_mock_mode, is_global_enabled

_log = logging.getLogger(__name__)

# 数字：40%、3 年、800ms、1.5 倍
_NUM_RE = re.compile(r'\d+(?:\.\d+)?%?')
# 机构名：公司/集团/大学/学院/研究院结尾
_ORG_RE = re.compile(
    r'[\u4e00-\u9fa5A-Za-z]{2,20}(?:有限责任公司|有限公司|集团|公司|大学|学院|研究院|实验室)'
)
# 大厂/名校常被写成裸名（「在腾讯负责…」），没有后缀也要拦
_BARE_ORG_RE = re.compile(
    r'腾讯|阿里|百度|字节|美团|京东|拼多多|小米|华为|网易|滴滴|快手|蚂蚁|携程|新浪|搜狐|'
    r'中兴|联想|海尔|万科|平安|招商|中石油|中石化|清华|北大|复旦|交大|浙大|南大|武大|中科大'
)
_CN_RUN = re.compile(r'[\u4e00-\u9fa5]{2,}')


def _numbers(*texts) -> set[str]:
    out: set[str] = set()
    for t in texts:
        for n in _NUM_RE.findall(str(t or '')):
            out.add(n)
    return out


def _orgs(*texts) -> set[str]:
    out: set[str] = set()
    for t in texts:
        out.update(_ORG_RE.findall(str(t or '')))
    return out


def _bare_org_ok(text: str, known_orgs: set[str]) -> bool:
    """裸名机构（腾讯/清华）也必须出现在资料里"""
    for name in _BARE_ORG_RE.findall(text or ''):
        if not any(name in k for k in known_orgs):
            return False
    return True


def numbers_in(*texts) -> set[str]:
    """提取文本里的数字（公开给 optimize 做校验）"""
    return _numbers(*texts)


def orgs_in(*texts) -> set[str]:
    """提取文本里的机构名（公开给 optimize 做校验）"""
    return _orgs(*texts)


def _bigrams(text: str) -> set[str]:
    out: set[str] = set()
    for run in _CN_RUN.findall(text or ''):
        for i in range(len(run) - 1):
            out.add(run[i:i + 2])
    return out


def _overlap_ok(ai_text: str, source_text: str, threshold: float = 0.3) -> bool:
    """简介必须是从资料改写来的，不能整段新编

    用中文二元组（bigram）覆盖率判断：AI 简介里的词组有多少能在
    「本地简介 + 用户资料全文」里找到。整段新编的内容（「在腾讯负责核心交易系统」）
    覆盖率会接近 0；正常改写（换同义词、调顺序）覆盖率通常在 0.3 以上。
    """
    ai = _bigrams(ai_text)
    if not ai:
        return True          # 纯英文简介不做中文重叠判断
    hit = len(ai & _bigrams(source_text))
    return hit / len(ai) >= threshold


# 数字及单位、英文技术名和责任程度都不能凭空改变。此处只作保守过滤，
# 文本相似不能证明事实为真，用户仍要在编辑器里确认所述经历。
_AMOUNT = re.compile(
    r'\d+(?:[.,]\d+)*\s*(?:%|％|毫秒|分钟|小时|秒|个月|年|月|天|倍|'
    r'[千万亿]?(?:人次|次|人|名|条|个|份|项|组|行|笔|家|台|套|页|元)|[千万亿]|ms|s|GB|MB|kB|k)?', re.I)
_LATIN = re.compile(r'[A-Za-z][A-Za-z0-9.+#-]*')
_CLAIM = re.compile(r'主导|独立|牵头|带领|精通|擅长|熟练|熟悉|核心成员|负责|获奖|第一名|应届|上线|生产环境|\bleader\b|\bexpert\b|\bled\b', re.I)


_BOUNDARIES = (
    r'队友|同学|搭档|他人|同事|teammate',
    r'团队|小组|共同|协作|一起|合作|team',
    r'参与|协助|配合|参与者|assisted|contributed',
    r'测试环境|测试中|压测|本地测试|模拟环境|实验环境|test environment',
    r'未参与|没有参与|不涉及|未负责|没有负责|仅负责|只负责',
)
# A rewrite cannot turn coursework into employment or simulated results into
# real operations. Preserve these qualifiers even if the number is unchanged.
_SCOPE = tuple(re.compile(pattern, re.I) for pattern in (
    r'课程(?:项目|设计|作业|实训|实验|实践|练习)|课设|coursework',
    r'实习|internship',
    r'任职于|任职期间|工作经验|工作经历|实习期间|实习经历|实习经验',
    r'模拟|仿真|合成(?:数据|记录|样本)|虚构|synthetic|simulated',
    r'真实|实际业务|生产(?:环境|数据)|线上(?:环境|业务|数据)',
    r'本地|local testing',
))
_CHANGE_UP = re.compile(r'提升|上升|提高|增加|增长|升至|升到|increased', re.I)
_CHANGE_DOWN = re.compile(r'减少|下降|缩短|降低|降至|降到|节省|reduced|decreased', re.I)


def _amounts(text: str) -> list[str]:
    return [re.sub(r'\s', '', x).lower() for x in _AMOUNT.findall(text)]


def mask_contacts(text: str) -> str:
    """Mask common mail addresses and mainland mobile numbers in free text sent for rewriting."""
    text = re.sub(r'(?<![a-zA-Z0-9_.%+-])[a-zA-Z0-9_.%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}', '[邮箱已隐藏]', text)
    return re.sub(r'(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)', '[电话已隐藏]', text)


# When a sentence assigns tasks to different people, preserving keywords
# alone cannot establish who did what. Keep those clauses verbatim.
def _protected_clauses(text: str) -> list[str]:
    return [re.sub(r'\s+', '', part) for part in re.split(r'[，,。；;！!?\n]', text)
            if re.search(r'队友|同学|搭档|他人|同事|teammate|未(?!来)|没有|不负责|不涉及|尚无|并非|并未|未曾|仅负责|只负责|尚待|拟上线|计划上线|\b(?:never|not)\b', part, re.I)]


def faithful_edit(candidate: str, original: str, evidence: str = '') -> bool:
    """原句有数值时保留顺序和单位，项目之间不得借用指标或技术。"""
    if not isinstance(candidate, str) or not candidate.strip() or not isinstance(original, str):
        return False
    if mask_contacts(original) != original or mask_contacts(candidate) != candidate:
        return False
    if _protected_clauses(original) != _protected_clauses(candidate):
        return False
    source = (original or '') + ' ' + evidence
    if not source.strip() or _amounts(candidate) != _amounts(original or ''):
        return False
    if any(bool(rule.search(original)) != bool(rule.search(candidate)) for rule in _SCOPE):
        return False
    if any(word.lower() not in source.lower() for word in _CLAIM.findall(candidate)):
        return False
    if any(re.search(pattern, original, re.I) and not re.search(pattern, candidate, re.I)
           for pattern in _BOUNDARIES):
        return False
    if _amounts(original) and any(bool(pattern.search(original)) != bool(pattern.search(candidate))
                                  for pattern in (_CHANGE_UP, _CHANGE_DOWN)):
        return False
    def tokens(value):
        return {x.strip('.-').lower() for x in _LATIN.findall(value)}
    if not tokens(original or '') <= tokens(candidate) <= tokens(source):
        return False
    if not _bare_org_ok(candidate, {source}) or any(org not in source for org in _orgs(candidate)):
        return False
    if not _bigrams(candidate) and not _LATIN.search(candidate):
        return False
    return _overlap_ok(candidate, source, threshold=0.42)


def guard_sections(local: dict, ai: dict, profile: dict) -> dict:
    """只覆盖有原文支持的可编辑字段。按条目逐项回退，保留未改写的所有亮点。"""
    result = json.loads(json.dumps(local))
    if not isinstance(ai, dict):
        return result
    summary = ai.get('summary')
    if isinstance(summary, dict):
        summary = summary.get('text')
    original = (local.get('summary') or {}).get('text') or ''
    if isinstance(original, str) and original and isinstance(summary, str) and faithful_edit(summary, original):
        # 总工龄不能改成目标岗位年限，求职意向不能变成实际任职。
        facts = [part for part in original.split('。') if part.startswith(('求职意向：', '累计工作经验 '))]
        if all(part in summary for part in facts):
            result['summary']['text'] = summary.strip()

    for section_key, list_key in (('work_experience', 'work'), ('projects', 'projects')):
        ai_items = ai.get(list_key) or []
        if not isinstance(ai_items, list):
            continue
        local_items = result.get(section_key, {}).get('items') or []
        for idx, item in enumerate(local_items, 1):
            matches = [x for x in ai_items if isinstance(x, dict) and str(x.get('index')) == str(idx)]
            if len(matches) != 1 or not isinstance(item, dict):
                continue
            suggestion = matches[0]
            desc = suggestion.get('description')
            original = item.get('description') or ''
            highlights = item.get('highlights') or []
            if not isinstance(highlights, list):
                continue
            if isinstance(desc, str) and isinstance(original, str) and original and faithful_edit(desc, original):
                item['description'] = desc.strip()
            proposed = suggestion.get('highlights')
            if isinstance(proposed, list):
                for i, (before, after) in enumerate(zip(highlights, proposed)):
                    if isinstance(before, str) and faithful_edit(after, before):
                        highlights[i] = after.strip()
    return result


def _prompt(language: str) -> str:
    lang = 'English' if language == 'en' else '简体中文'
    return f"""你是简历润色编辑，用{lang}改写给定的简历内容。

绝对规则：
1. 只能改写措辞与句式，不得新增任何事实：不虚构公司、学校、项目、时间、业绩数字
2. 原文里的数字（百分比、毫秒、金额、人数、年份）必须原样保留，不能改大也不能新增
3. 不允许出现原文没有的公司名、学校名、项目名
4. 空白经历保持空白。亮点逐条对应，保留队友分工、职责程度、环境和技术名，不要把求职目标写成履历
   保留“求职意向：”以及“累计工作经验”对应的原句，不要把技能列表改为熟练程度
5. 结合目标岗位，把原文中与岗位最相关的动作和结果放在句首，不提高技能水平，不写空话
6. 用简短的简历用语，删去“我是”“我现在”“这是一个”等口语开头。简介直接写专业背景和求职方向
   项目描述写明用什么方法做了什么，保留课程项目、模拟数据、本地测试等限定
7. 直接输出 JSON，不要 markdown 代码块，不要解释文字

输出结构：
{{
  "summary": "一段 2-3 句的个人简介（没有素材就留空字符串）",
  "work": [{{"index": 1, "description": "", "highlights": ["", ""]}}],
  "projects": [{{"index": 1, "description": "", "highlights": ["", ""]}}]
}}
index 对应输入里条目的序号（从 1 开始），不要新增或删除条目。"""


def polish_sections(sections: dict, profile: dict, params: dict) -> Optional[dict]:
    """调用模型润色；返回 {'sections': dict, 'provider': str} 或 None

    None 的含义是「这次不润色」：Mock 模式、AI 总开关关闭、模型不可用、输出解析失败，
    调用方应把本地构建的版本原样返回。
    """
    try:
        if is_mock_mode() or not is_global_enabled():
            return None
    except Exception:
        return None

    work_items = (sections.get('work_experience') or {}).get('items') or []
    project_items = (sections.get('projects') or {}).get('items') or []
    if not work_items and not project_items and not (sections.get('summary') or {}).get('text'):
        return None   # 没有任何可改写的文本，不用调模型

    payload = {
        'target_job': params.get('job_title', ''),
        'years_of_experience': params.get('years_of_experience'),
        'industry': params.get('industry', ''),
        'known_skills': (profile.get('skills') or [])[:30],
        'summary': (sections.get('summary') or {}).get('text', ''),
        'work': [
            {
                'index': i + 1,
                'company': item.get('company', ''),
                'position': item.get('position', ''),
                'description': item.get('description', ''),
                'highlights': item.get('highlights') or [],
            }
            for i, item in enumerate(work_items)
        ],
        'projects': [
            {
                'index': i + 1,
                'name': item.get('name', ''),
                'description': item.get('description', ''),
                'highlights': item.get('highlights') or [],
            }
            for i, item in enumerate(project_items)
        ],
    }

    start = time.monotonic()
    try:
        res = complete(
            LLMTier.STRONG,
            _prompt(params.get('language', 'zh')),
            [{'role': 'user', 'content': mask_contacts(json.dumps(payload, ensure_ascii=False))}],
            json_mode=True,
            max_tokens=8192,
        )
    except Exception as exc:
        _log.info('Resume polish elapsed_ms=%d result=%s', (time.monotonic()-start)*1000, type(exc).__name__)
        return None

    elapsed_ms = (time.monotonic()-start)*1000
    ai = res.get('raw')
    if not isinstance(ai, dict):
        ai = None
        text = res.get('text') or ''
        for pattern in (r'```(?:json)?\s*([\s\S]*?)```', r'\{[\s\S]*\}'):
            m = re.search(pattern, text)
            if not m:
                continue
            try:
                ai = json.loads(m.group(1) if m.groups() else m.group(0))
                break
            except Exception:
                continue
    if not isinstance(ai, dict):
        _log.info('Resume polish elapsed_ms=%d result=invalid_format', elapsed_ms)
        return None

    try:
        merged = guard_sections(sections, ai, profile)
    except Exception:
        _log.info('Resume polish elapsed_ms=%d result=guard_error', elapsed_ms)
        # 校验过程出任何意外都退回未润色版本，不能让用户点一次生成拿到 500
        return None

    if merged == sections:
        _log.info('Resume polish elapsed_ms=%d result=no_accepted_edit', elapsed_ms)
        return None
    _log.info('Resume polish elapsed_ms=%d result=edited', elapsed_ms)
    return {
        'sections': merged,
        'provider': res.get('provider', 'llm'),
    }
