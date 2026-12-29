"""
幻觉防控质检模块 —— 五大防护层

1. 多源交叉验证 — 同一技能在 ≥2 来源出现才收录
2. 置信度评分   — 每个技能 0~1 分，<0.7 标记待确认
3. 原文溯源     — 每技能附带原文句子
4. 抄袭检测     — JD 相似度 >90% 标记降权
5. 通胀检测     — 同岗位技能数偏离均值 2σ 标记

赛题硬指标：JD解析准确率、简历提取准确率、人岗匹配准确率 ≥90%

@owner: 佳豪（幻觉防控）
"""

import re, json, os, math
from difflib import SequenceMatcher
from services.evidence_extraction import SkillTerms


# ─── 多源交叉验证 ───

def cross_validate(skills_per_source: list[tuple[str, list[str]]]) -> dict:
    """
    输入：[(来源名, [技能列表]), ...]
    输出：{ 技能: {verified: bool, sources: [来源], confidence: float, evidence: [原文], status: str} }
    """
    if not skills_per_source:
        return {}

    # 统计每个技能在哪些来源中出现
    skill_sources: dict[str, set[str]] = {}

    for source, skills in skills_per_source:
        for s in skills:
            key = s.strip()
            if key not in skill_sources:
                skill_sources[key] = set()
            skill_sources[key].add(source)
            # A source label and a skill list contain no verbatim JD quote.
            # Never synthesize a sentence and present it as observed evidence.

    result = {}
    total_sources = len({s for s, _ in skills_per_source})
    for skill, sources in skill_sources.items():
        source_count = len(sources)
        verified = source_count >= 2
        confidence = source_count / max(total_sources, 2)
        result[skill] = {
            'verified': verified,
            'source_count': source_count,
            'sources': sorted(sources),
            'confidence': round(confidence, 2),
            'evidence': [],
            'evidence_status': 'no_verbatim_source_text',
            'status': 'verified' if verified else 'unconfirmed',
        }
    return result


# ─── 置信度评分 ───

def score_skills(extracted: list[str], source_text: str, method: str = 'rule_based') -> list[dict]:
    """
    为每个提取的技能打分（证据驱动，对齐幻觉防控设计）
    规则：有原文证据是"已验证"的硬前提；无证据的提取最多 0.3，永远标记待确认并带幻觉风险。
    method: 'rule_based' | 'llm'
    """
    results = []
    evidence = SkillTerms(extracted).find(source_text, resume=True)
    for skill in extracted:
        s = skill.strip()
        matched = s in evidence

        if matched:
            # 有原文证据：基础 0.7，附加因子封顶 1.0
            score = 0.7
            if method == 'llm':
                score += 0.15
            if ' ' in s or len(s) > 6:
                score += 0.1
            if is_common_skill(s):
                score += 0.05
        else:
            # 无原文证据：幻觉风险，封顶 0.3，永不"已验证"
            score = 0.3 if method == 'llm' else 0.1

        score = min(score, 1.0)
        results.append({
            'skill': s,
            'confidence': round(score, 2),
            'status': 'verified' if (matched and score >= 0.7) else 'unconfirmed',
            'matched_in_text': matched,
            'hallucination_risk': not matched,
        })
    return results


# ─── 原文溯源 ───

def trace_skills(skills: list[str], source_text: str) -> list[dict]:
    """为每个技能找到原文中的句子"""
    evidence = SkillTerms(skills).find(source_text, resume=True)
    traces = []
    for skill in skills:
        matched = evidence.get(skill.strip(), [])
        traces.append({
            'skill': skill,
            'evidence': matched[:2] if matched else ['(原文未找到明确提及)'],
            'found': len(matched) > 0,
        })
    return traces


# ─── 抄袭检测 ───

def detect_plagiarism(jds: list[dict], threshold: float = 0.9) -> list[dict]:
    """Flag similar, non-empty descriptions for inspection. Similarity cannot establish authorship."""
    pairs = []
    texts = [(j.get('description') or '').strip() for j in jds]
    for j, right in enumerate(texts):
        if not right:
            continue
        matcher = SequenceMatcher(None, '', right)
        for i in range(j):
            left = texts[i]
            if not left:
                continue
            if left == right:
                sim = 1.0
            else:
                matcher.set_seq1(left)
                if matcher.real_quick_ratio() < threshold or matcher.quick_ratio() < threshold:
                    continue
                sim = matcher.ratio()
            if sim >= threshold:
                pairs.append({
                    'jd_a': jds[i].get('id'), 'jd_b': jds[j].get('id'),
                    'title_a': jds[i].get('title'), 'title_b': jds[j].get('title'),
                    'company_a': jds[i].get('company'), 'company_b': jds[j].get('company'),
                    'similarity': round(sim, 3),
                    'flagged': True,
                })
    return pairs


# ─── 通胀检测 ───

def detect_inflation(jobs: list[dict], sigma: float = 2.0) -> list[dict]:
    """
    检测技能要求虚高的岗位
    jobs: [{'id': ..., 'title': ..., 'skills': [...]}, ...]
    返回异常岗位列表
    """
    # 按岗位名称分组
    from collections import defaultdict
    groups = defaultdict(list)
    for j in jobs:
        title = j.get('title', '')
        # 简单聚类：取前几个字
        key = title[:4] if len(title) >= 4 else title
        groups[key].append(j)

    flagged = []
    for key, group in groups.items():
        if len(group) < 3:
            continue
        counts = [len(j.get('skills', [])) for j in group]
        mean = sum(counts) / len(counts)
        if mean == 0:
            continue
        std = math.sqrt(sum((c - mean) ** 2 for c in counts) / len(counts))
        for j in group:
            skill_count = len(j.get('skills', []))
            z = (skill_count - mean) / std if std > 0 else 0
            if z > sigma:
                flagged.append({
                    'jd_id': j.get('id'),
                    'title': j.get('title'),
                    'company': j.get('company'),
                    'skill_count': skill_count,
                    'group_mean': round(mean, 1),
                    'z_score': round(z, 2),
                    'flagged': True,
                    'reason': f'技能数 {skill_count} 超出同岗位均值 {mean:.1f} + {sigma}σ',
                })
    return flagged


# ─── 辅助 ───

COMMON_SKILLS = set()
_COMMON_LOADED = False

def _load_common():
    """从岗位数据加载常见技能（懒加载：导入期不查库，避免拖慢启动）"""
    global _COMMON_LOADED
    if _COMMON_LOADED:
        return
    _COMMON_LOADED = True
    try:
        from routers.jobs import load_all_jobs
        for j in load_all_jobs():
            for s in j.get('skills', []):
                COMMON_SKILLS.add(s.lower())
    except Exception:
        pass

def is_common_skill(skill: str) -> bool:
    _load_common()
    return skill.lower() in COMMON_SKILLS


# ─── 综合质检报告 ───

def full_quality_report(jobs: list[dict], skills_per_source: list[tuple[str, list[str]]]) -> dict:
    """生成完整质检报告"""
    cross = cross_validate(skills_per_source)
    plagiarism = detect_plagiarism(jobs)
    inflation = detect_inflation(jobs)

    total_skills = len(cross)
    verified_count = sum(1 for v in cross.values() if v['verified'])
    unconfirmed_count = sum(1 for v in cross.values() if v['status'] == 'unconfirmed')
    avg_confidence = sum(v['confidence'] for v in cross.values()) / max(total_skills, 1)

    return {
        'cross_validation': {
            'total_skills': total_skills,
            'verified': verified_count,
            'unconfirmed': unconfirmed_count,
            'high_confidence': sum(1 for v in cross.values() if v['confidence'] >= 0.7),
            'avg_confidence': round(avg_confidence, 2),
            'details': cross,
        },
        'plagiarism': {
            'total_pairs': len(plagiarism),
            'pairs': plagiarism,
        },
        'inflation': {
            'total_flagged': len(inflation),
            'jobs': inflation,
        },
        'accuracy_estimate': {
            'jd_parse': None,
            'resume_extract': None,
            'match_accuracy': None,
            'method': '待运行实测',
            'note': '技能提取及技能匹配指标来自单独运行的标注集测试。',
        },
    }
