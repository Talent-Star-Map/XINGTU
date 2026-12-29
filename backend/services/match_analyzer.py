"""
人岗匹配分析器 —— 两层分离

第一层 extract_profile_features(): 输出标准化候选人画像
第二层 compute_match_score():     纯评分函数（可复用于企业端批量匹配）
第三层 calc_miss_priority():      缺失技能优先级 + reason（建议 #4）

赛题硬指标：JD解析/简历提取/人岗匹配 ≥90%

@owner: 我和吴家（新岗位发现+求职端趋势+企业端市场洞察）
"""

from __future__ import annotations
import re, os, json, math
from typing import Callable, Optional

# ──────────────────────────────────────────────
# Shared fit contract; recommendations and enterprise priority remain separate.
from services.match_contract import SCORE_VERSION, WEIGHTS, dimensions, location_score, salary_range_k
# Match credits are bounded; provenance never multiplies any credit.
CREDIT_SYNONYM = 0.9
CREDIT_CONTAINMENT = 0.7
CREDIT_ADJACENT = 0.0
DIMENSION_FORMULA = {
    "skill":        "Σ(weight × level_credit) / Σ(jd_weights)；exact 1.0 / synonym 0.9 / containment 0.7；多源出现不加分",
    "location":     "同城90，同省72，远程/不限75，信息缺失55，异地25",
    "experience":   "区间内 85~100 梯度；「X年以上」≥X 饱和 90+；不足高斯衰减(sigma=lo/3)；超出缓衰减至 60",
    "education":    "达到岗位学历要求100；每差一级减25；用户未填写60，岗位无明确要求80",
    "salary":       "有重叠: 50+覆盖率×50；无重叠: 50×exp(-(gap/15K)²/2)",
}


EDU_ORDER = {"博士": 4, "硕士": 3, "本科": 2, "大专": 1, "高中": 0}

# v2：维度评分与解释层拆分到独立模块，此处 re-export 保持旧引用可用
from services.dimension_scores import (  # noqa: E402
    parse_years_mid, parse_jd_exp_range,
    calc_experience_score, calc_education_score, calc_salary_score,
    build_exp_comparison, build_salary_comparison,
)
from services.match_explain import (  # noqa: E402
    generate_summary, generate_recommendations,
)


def _parse_salary(salary_str: str) -> tuple[float, float]:
    """兼容别名（旧私有接口）：'25K-40K' → (25, 40)"""
    return salary_range_k(salary_str)


# 兼容别名：routers/match_api.py 等外部仍在引用旧私有名
_parse_experience = parse_years_mid

# ──────────────────────────────────────────────
# 第一层：画像提取
# ──────────────────────────────────────────────

def extract_profile_features(
    source: str | list[str],
    source_type: str = "auto",  # "resume_text" | "skill_list" | "auto"
) -> dict:
    """
    输入：str（简历文本）| list[str]（技能列表）
    输出标准化画像 dict
    """
    skills = []
    education = ""
    experience_years: Optional[float] = None
    salary_min, salary_max = 0, 0
    parse_confidence_avg = 0.7
    method = "rule_based"

    if source_type == "auto":
        source_type = "resume_text" if isinstance(source, str) else "skill_list"

    if source_type == "resume_text":
        # 走完整简历解析
        from services.resume_parser import rule_based_extract, deepseek_extract
        text = source
        llm = deepseek_extract(text)
        rule = rule_based_extract(text)
        merged = {**rule, **(llm or {})}
        skills = [s for s in merged.get("skills", []) if s and s.strip()]
        education = merged.get("education", "")
        experience_years = _parse_experience(merged.get("experience", ""))
        salary_min, salary_max = _parse_salary(merged.get("expected_salary", ""))
        method = "deepseek" if llm else "rule_based"
        parse_confidence_avg = 0.92 if llm else 0.70

    elif source_type == "skill_list":
        # 直接是技能列表（来自 profile.skills 字段）
        skills = [s.strip() for s in source if s and s.strip()]
        education = ""
        experience_years = None
        method = "profile_field"
        parse_confidence_avg = 0.60  # 手动填写的，置信度较低

    # 技能归一化（去重 + lower 处理保留原始大小写用于显示）
    skills = list(dict.fromkeys(skills))  # 保序去重

    return {
        "skills": skills,
        "education": education,
        "experience_years": experience_years,
        "salary_min": salary_min,
        "salary_max": salary_max,
        "raw_source": method,
        "parse_confidence_avg": parse_confidence_avg,
        "low_confidence_skills": [],  # 由调用方填充
    }


# ──────────────────────────────────────────────
# 第二层：纯评分计算（建议 #3 核心）
# ──────────────────────────────────────────────

def compute_match_score(
    profile: dict,
    job: dict,
    quality_context: Optional[dict] = None,
    skill_popularity: Optional[dict] = None,
    all_jobs: Optional[list[dict]] = None,
    *,
    frequency_loader: Optional[Callable[[], dict[str, float]]] = None,
) -> dict:
    """
    默认只使用传入数据。交互诊断可提供延迟加载的技能热度，全部命中时无需读取。

    profile: extract_profile_features 的输出
    job:     jobs.py 中单个 JD dict（含 skills/experience/education/salary）
    quality_context: quality_checker.cross_validate 的全部技能验证状态
    skill_popularity: 预计算的技能频率 {技能名: 出现比例}，避免重复遍历
    all_jobs: 岗位池，注入后不回源数据库（离线评测/批量匹配用）
    """
    if quality_context is None:
        quality_context = {}

    jd_skills = list(dict.fromkeys(s.strip() for s in job.get("skills", []) if isinstance(s, str) and s.strip()))

    # ── 技能匹配 ──
    have, miss, extra = [], [], []
    jd_total_weight = 0.0
    weighted_score = 0.0

    profile_set_lower = {s.strip().lower() for s in profile["skills"] if s.strip()}
    jd_set_lower = {s.strip().lower() for s in jd_skills if s.strip()}

    from services.skill_synonyms import (
        is_synonym, best_match_in_profile,
        has_adjacent_skill, containment_match, normalize_preprocess, learning_name,
    )

    for idx, jd_skill in enumerate(jd_skills):
        s_lower = jd_skill.strip().lower()
        if not s_lower:
            continue
        # 核心度权重：JD 技能列表前 1/3 为核心技能（+0.2）
        is_core = 0.2 if idx < max(len(jd_skills) // 3, 1) else 0.0
        weight = 1.0 + is_core
        jd_total_weight += weight

        # 查找 profile 中的匹配技能（四级分档）
        matched_skill = best_match_in_profile(jd_skill, profile["skills"])
        q_info = quality_context.get(jd_skill, {})
        verified = q_info.get("verified", False)
        # Source corroboration describes provenance only.

        if matched_skill:
            # L1 直接匹配 → 1.0 / L2 同义词匹配 → 0.9（如 "Python3"↔"Python"）
            exact = normalize_preprocess(jd_skill) == normalize_preprocess(matched_skill)
            credit = 1.0 if exact else CREDIT_SYNONYM
            weighted_score += weight * credit

            have.append({
                "skill": jd_skill,
                "matched_as": matched_skill,
                "confidence": q_info.get("confidence", 0.75),
                "verified": verified,
                "is_core": is_core > 0,
                "match_level": "exact" if exact else "synonym",
                "matched_in_text": True,
            })
        else:
            # L3 子串包含（如 JD "ReactJS" ⊃ 用户 "React"）→ 0.7 部分得分
            contain_skill = containment_match(jd_skill, profile["skills"])
            if contain_skill:
                weighted_score += weight * CREDIT_CONTAINMENT
                have.append({
                    "skill": jd_skill,
                    "matched_as": contain_skill,
                    "confidence": 0.6,
                    "verified": verified,
                    "is_core": is_core > 0,
                    "match_level": "containment",
                    "matched_in_text": True,
                })
            else:
                if skill_popularity is None:
                    if frequency_loader is not None:
                        skill_popularity = frequency_loader()
                    elif all_jobs:
                        from services.job_market import build_market
                        skill_popularity = build_market((i, j.get("skills")) for i, j in enumerate(all_jobs)).popularity
                    else:
                        skill_popularity = {}
                priority, reason = calc_miss_priority(jd_skill, job, profile["skills"], quality_context, skill_popularity)
                adjacent = has_adjacent_skill(jd_skill, profile["skills"])
                if adjacent:
                    # L4 邻接技能只提示可迁移基础，不能当作已经掌握。
                    # 仍列入 miss 诚实展示缺口，建议文案会标注「有邻接基础」
                    weighted_score += weight * CREDIT_ADJACENT
                miss.append({
                    "skill": jd_skill,
                    "learning_name": learning_name(jd_skill),
                    "priority": priority,
                    "reason": reason,
                    "is_core": is_core > 0,
                    "adjacent": adjacent,
                })

    # 加分项：用户有但 JD 不需要的技能
    for ps in profile["skills"]:
        ps_lower = ps.strip().lower()
        if not ps_lower:
            continue
        if ps_lower not in jd_set_lower and not any(is_synonym(ps_lower, jds) for jds in jd_set_lower):
            extra.append(ps)

    skill_score = weighted_score / max(jd_total_weight, 1) * 100

    # ── 经验匹配 ──
    exp_score = calc_experience_score(profile.get("experience_years"), job.get("experience", ""))

    # ── 学历匹配 ──
    edu_score = calc_education_score(profile.get("education", ""), job.get("education", ""))

    # ── 薪资匹配 ──
    salary_score = calc_salary_score(
        profile.get("salary_min", 0), profile.get("salary_max", 0),
        job.get("salary", ""),
    )

    # ── 综合加权 ──
    dims, overall = dimensions({'skill': skill_score, 'experience': exp_score,
                                'education': edu_score, 'salary': salary_score,
                                'location': location_score(job.get('location', ''), profile.get('target_city', ''), profile.get('city', ''))})

    # ── 等级 ──
    grade = "S" if overall >= 90 else "A" if overall >= 80 else "B" if overall >= 70 else "C" if overall >= 60 else "D"

    # ── 改进建议 ──
    recommendations = generate_recommendations(have, miss, job, quality_context, all_jobs, skill_popularity)

    # ── 具体比较文本 ──
    comparison = {
        'experience': build_exp_comparison(profile.get("experience_years"), job.get("experience", "")),
        'salary': build_salary_comparison(profile.get("salary_min", 0), profile.get("salary_max", 0), job.get("salary", "")),
    }

    # ── 自然语言总结 ──
    summary = generate_summary(have, miss, job, overall, grade, comparison)

    # ── learning_path 入参 ──
    learning_path_input = {
        "target_job_title": job.get("title", ""),
        "missing_skills": [s["skill"] for s in miss],
    }

    return {
        "score_version": SCORE_VERSION,
        "dimension_formula": DIMENSION_FORMULA,
        "overall": overall,
        "grade": grade,
        "dims": dims,
        "score_kind": "person_job_fit",
        "missing_information": [key for key, missing in {
            'experience': profile.get('experience_years') is None,
            'education': not profile.get('education'),
            'salary': not profile.get('salary_min') and not profile.get('salary_max'),
            'location': not (profile.get('target_city') or profile.get('city')),
        }.items() if missing],
        "skills": {"have": have, "miss": miss, "extra": extra},
        "summary": summary,
        "recommendations": recommendations,
        "learning_path_input": learning_path_input,
        "raw_inputs_snapshot": {
            "profile_skill_count": len(profile["skills"]),
            "matched_count": len(have),
            "miss_count": len(miss),
            "job_skill_count": len(jd_skills),
            "source": profile.get("raw_source", "unknown"),
            "profile_confidence_avg": profile.get("parse_confidence_avg", 0),
        },
    }


# ──────────────────────────────────────────────
# 第三层：缺失技能优先级（建议 #4）
# ──────────────────────────────────────────────

def calc_miss_priority(
    jd_skill: str,
    job: dict,
    profile_skills: list[str],
    quality_context: dict,
    skill_popularity: Optional[dict] = None,
) -> tuple[str, str]:
    """
    priority = f(岗位核心度, JD出现频次, 与已有技能邻近度, 学习成本)
    返回：("high"|"medium"|"low", reason_str)
    skill_popularity: 预计算的技能频率字典，避免重复遍历全部岗位
    """
    from services.skill_synonyms import has_adjacent_skill, normalize_preprocess

    jd_skills = list(dict.fromkeys(s.strip() for s in job.get("skills", []) if isinstance(s, str) and s.strip()))
    idx = next((i for i, s in enumerate(jd_skills) if s == jd_skill), len(jd_skills))
    is_core = idx < max(len(jd_skills) // 3, 1)

    freq = (skill_popularity or {}).get(normalize_preprocess(jd_skill), 0.0)
    adjacent = has_adjacent_skill(jd_skill, profile_skills)

    score = 0
    reasons = []

    if is_core:
        score += 3
        reasons.append("核心技能")

    if freq > 0.5:
        score += 2
        reasons.append("高频需求")
    elif freq >= 0.15:
        score += 1
        reasons.append("常见技能")

    if adjacent:
        score += 1
        reasons.append("邻接技能已掌握")

    # 核心技能 + 任何出现率 → high
    if is_core:
        score = max(score, 4)

    # 高频技能（出现率>50%）最低 medium
    if freq > 0.5 and score < 2:
        score = 2

    priority = "high" if score >= 4 else "medium" if score >= 2 else "low"
    reason_str = "、".join(reasons) if reasons else "基础技能"

    return priority, reason_str

