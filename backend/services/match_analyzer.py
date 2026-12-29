"""Shared, deterministic diagnosis for job discovery, learning and recruiting."""

from __future__ import annotations
from typing import Callable, Optional

# ──────────────────────────────────────────────
# Shared fit contract; recommendations and enterprise priority remain separate.
from services.match_contract import SCORE_VERSION, WEIGHTS, dimensions, location_score, salary_range_k
from services.skill_claims import evidence, family, forms, related, requirements, split_labels
from services.skill_synonyms import learning_name

DIMENSION_FORMULA = {
    "skill":        "资料中有对应记录的技能数 ÷ 岗位去重技能数。别名只计一次，相关技能不加分。",
    "location":     "同城90，同省72，远程/不限75，信息缺失55，异地25",
    "experience":   "区间内按年限计 85–100 分。年限缺失计 50 分，岗位明确不限时计 80 分。",
    "education":    "达到要求计 100 分，每差一级减 25 分。资料缺失计 60 分，岗位明确不限时计 80 分。",
    "salary":       "比较月薪范围，交集占较宽区间的比例越大得分越高。单一金额落在区间内计 100 分，无法比较计 70 分。",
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
        # Text passed for matching stays in the local rule path. AI extraction
        # is an explicit option of the resume import flow.
        from services.resume_parser import rule_based_extract
        merged = rule_based_extract(source)
        skills = [s for s in merged.get("skills", []) if s and s.strip()]
        education = merged.get("education", "")
        experience_years = _parse_experience(merged.get("experience", ""))
        salary_min, salary_max = _parse_salary(merged.get("expected_salary", ""))
        method = "rule_based"
        parse_confidence_avg = 0.70

    elif source_type == "skill_list":
        # 直接是技能列表（来自 profile.skills 字段）
        skills = [part for s in source if isinstance(s, str) for part in split_labels(s)]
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

    jd_skills = requirements(job.get("skills") or [])
    known = evidence(profile["skills"])
    have, miss = [], []
    used = set()

    for key, label in jd_skills.items():
        matched = known.get(key)
        if matched:
            used.add(family(matched))
            info = quality_context.get(matched, quality_context.get(label, {}))
            have.append({
                "skill": label, "matched_as": matched,
                "confidence": info.get("confidence", 0.75), "verified": info.get("verified", False),
                "is_core": False,
                "match_level": "exact" if label.casefold() == matched.casefold() else "synonym",
                "matched_in_text": info.get("matched_in_text"),
            })
            continue

        if skill_popularity is None:
            if frequency_loader is not None:
                skill_popularity = frequency_loader()
            elif all_jobs:
                from services.job_market import build_market
                skill_popularity = build_market((i, j.get("skills")) for i, j in enumerate(all_jobs)).popularity
            else:
                skill_popularity = {}
        foundation, relation = related(label, known)
        if foundation:
            used.add(family(foundation))
        priority, reason = calc_miss_priority(label, skill_popularity, relation)
        miss.append({
            "skill": label, "learning_name": label if len(forms(label)) > 1 else learning_name(label),
            "priority": priority, "reason": reason, "is_core": False,
            "adjacent": bool(foundation), "related_as": foundation,
            "check_version": relation == "核对版本",
        })

    # Raw tag order is a collection detail, not evidence of a mandatory skill.
    extra = [s for s in requirements(profile["skills"]).values() if family(s) not in used]
    skill_score = 100 * len(have) / max(len(jd_skills), 1)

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
    recommendations = generate_recommendations(miss)

    # ── 具体比较文本 ──
    comparison = {
        'experience': build_exp_comparison(profile.get("experience_years"), job.get("experience", "")),
        'salary': build_salary_comparison(profile.get("salary_min", 0), profile.get("salary_max", 0), job.get("salary", "")),
    }

    # ── 自然语言总结 ──
    summary = generate_summary(have, miss, comparison)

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
        "unavailable_job_information": [key for key, missing in {
            'experience': not job.get('experience'),
            'education': not job.get('education'),
            'salary': not comparison['salary'] and bool(profile.get('salary_min') or profile.get('salary_max')),
            'location': not job.get('location'),
        }.items() if missing],
        "skills": {"have": have, "miss": miss, "extra": extra},
        "summary": summary,
        "comparison": comparison,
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

def calc_miss_priority(label: str, popularity: dict[str, float], relation: str) -> tuple[str, str]:
    """Learning order describes the sample and user's starting point only."""
    frequency = popularity.get(family(label), 0)
    if relation == '核对版本':
        return "medium", "需核对版本"
    if frequency > 0.5:
        return "high", "超过半数招聘样本提到这项技能"
    if frequency >= 0.15:
        return "medium", "至少 15% 的招聘样本提到这项技能"
    if relation:
        return "medium", relation
    return "low", "资料中暂未找到这项技能"
