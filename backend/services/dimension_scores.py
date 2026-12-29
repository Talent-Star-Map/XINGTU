"""Experience, education and monthly salary comparisons for shared matching."""

from __future__ import annotations
import re
import math
from typing import Optional

# 经验/薪资衰减参数（集中定义，调参不改公式）
_EXP_FLOOR = 20.0        # 经验不足的保底分
_EXP_EDGE = 85.0         # 区间边缘分
_EXP_OVER_BOTTOM = 60.0  # 超出区间上限的衰减底分
_SALARY_GAP_SIGMA = 15.0  # 薪资不重叠时的高斯衰减宽度（K）
_SALARY_NEUTRAL = 70.0   # 信息缺失时的中性分

_CN_NUM = {'零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5,
           '六': 6, '七': 7, '八': 8, '九': 9, '十': 10}


def _normalize_range_text(s: str) -> str:
    """中文数字 → 阿拉伯数字；统一区间分隔符为 '-'"""
    def digits(match):
        word = match[0]
        if '十' in word:
            tens, _, ones = word.partition('十')
            return str(10 * _CN_NUM.get(tens, 1) + _CN_NUM.get(ones, 0))
        return ''.join(str(_CN_NUM[ch]) for ch in word)
    s = re.sub('[零一二两三四五六七八九十]+', digits, s)
    return re.sub(r'[～~—–]|至(?!少)|到', '-', s)


def parse_years_mid(exp_str: str) -> Optional[float]:
    """求职者年限提取：'3-5年'→4.0（取中点），'5年+'→5.0，无数字→None"""
    if not exp_str:
        return None
    s = _normalize_range_text(str(exp_str))
    if any(term in s for term in ('应届', '在校', '无经验', '无工作经验')):
        return 0.0
    if s in ('半年', '半年经验'):
        return .5
    values = _years(s)
    if not values or values[0] > values[-1]:
        return None
    return sum(values) / len(values)


def _years(s: str) -> list[float]:
    if '不限' in s or '无要求' in s or '不要求' in s or re.match(r'^\s*[-−]', s):
        return []
    if '-' in s and '年' in s and '月' in s:
        left, _, right = s.partition('-')
        if '-' in right or not re.search('[年月]', left) or not re.search('[年月]', right):
            return []
        a, b = _years(left), _years(right)
        return a + b if len(a) == len(b) == 1 else []
    values = [float(n) for n in re.findall(r'\d+(?:\.\d+)?', s)]
    if '年半' in s and len(values) == 1:
        values[0] += .5
    if len(values) > 2:
        return []
    if '月' in s:
        if '年' in s:
            values = [values[0] + values[1] / 12] if len(values) == 2 else []
        else:
            values = [n / 12 for n in values]
    return values if all(0 <= n <= 80 for n in values) else []


def parse_jd_exp_range(jd_exp: str) -> tuple[Optional[float], Optional[float]]:
    """An unsuffixed single year count is a target, never an upper limit."""
    s = _normalize_range_text(str(jd_exp or ''))
    if '不限' in s or '无要求' in s:
        return None, None
    if '应届' in s or '在校' in s:
        return 0.0, 1.0
    nums = _years(s)
    if not nums:
        return None, None
    if len(nums) == 2:
        return (nums[0], nums[1]) if nums[0] <= nums[1] else (None, None)
    if any(t in s for t in ('+', '以上', '至少', '起', '不少于', '不低于')):
        return nums[0], None
    if any(t in s for t in ('以下', '以内', '最多', '不超过', '不足')):
        return 0.0, nums[0]
    return nums[0], nums[0]


def calc_experience_score(profile_years: Optional[float], jd_exp: str) -> float:
    """
    经验匹配 v2（区间梯度 + 高斯衰减 + 超出饱和）

    - 用户未填经验           → 50（中性）
    - JD 不限经验            → 80（对任何人都适用，不算减分项）
    - 应届岗且用户在区间内    → 100
    - 区间 [lo,hi] 内        → 中心 100，边缘 85（梯度）
    - 「X年以上」且 ≥X       → 90~100（超出不惩罚，饱和）
    - 低于下限               → 85 高斯衰减到 20（sigma=lo/3）
    - 高于区间上限           → 85 缓衰减到 60（经验多不是硬伤）
    """
    if profile_years is None:
        return 50.0
    lo, hi = parse_jd_exp_range(jd_exp)
    if lo is None:
        return 80.0 if any(t in str(jd_exp) for t in ('不限', '无要求', '不要求')) else 50.0

    if hi is None:  # "X年以上"
        if profile_years >= lo:
            excess = min((profile_years - lo) / max(lo, 1.0), 1.0)
            return 90.0 + excess * 10.0
        sigma = max(lo / 3.0, 0.5)
        d = lo - profile_years
        return _EXP_FLOOR + math.exp(-(d * d) / (2 * sigma * sigma)) * (_EXP_EDGE - _EXP_FLOOR)

    # 应届/实习岗：区间内直接满分
    if lo == 0 and hi <= 1.5:
        if profile_years <= hi:
            return 100.0
    # 低于下限：高斯衰减（能力不足是硬伤，衰减快）
    if profile_years < lo:
        sigma = max(lo / 3.0, 0.5)
        d = lo - profile_years
        return _EXP_FLOOR + math.exp(-(d * d) / (2 * sigma * sigma)) * (_EXP_EDGE - _EXP_FLOOR)
    # 区间内：中心 100 → 边缘 85
    if profile_years <= hi:
        if hi <= lo:
            return 100.0
        mid = (lo + hi) / 2
        half = (hi - lo) / 2
        offset = abs(profile_years - mid) / half
        return 100.0 - offset * (100.0 - _EXP_EDGE)
    # 高于上限：缓衰减到 60（overqualified 不是大问题）
    sigma = max((hi - lo) / 2.0, 1.0) if hi > lo else 2.0
    d = profile_years - hi
    return _EXP_OVER_BOTTOM + math.exp(-(d * d) / (2 * sigma * sigma)) * (_EXP_EDGE - _EXP_OVER_BOTTOM)


def calc_education_score(profile_edu: str, jd_edu: str) -> float:
    """学历匹配：达标=100，差一级-25；用户未知=60，JD 无要求=80"""
    def _level(s: str) -> int:
        s = str(s or "").strip()
        if not s:
            return -1
        if "博士" in s:
            return 4
        if "硕士" in s or "研究生" in s:
            return 3
        if "本科" in s or "学士" in s:
            return 2
        if "大专" in s or "专科" in s:
            return 1
        return 0 if any(x in s for x in ("高中", "中专", "中技", "初中", "小学")) else -1

    user_level = _level(profile_edu)
    req_level = _level(jd_edu)
    if user_level < 0:
        return 60.0
    if req_level < 0:
        return 80.0 if any(x in str(jd_edu) for x in ("不限", "无要求", "不要求")) else 60.0
    if user_level >= req_level:
        return 100.0
    return max(0.0, 100.0 - (req_level - user_level) * 25)


def calc_salary_score(user_min: float, user_max: float, jd_salary: str) -> float:
    """
    薪资匹配 v2（覆盖率 + 高斯衰减，全程连续）

    - 信息缺失/面议            → 70（中性）
    - 有重叠                   → 50 + 覆盖率×50（覆盖率=重叠区/较大区间，完全覆盖=100）
    - 无重叠                   → 50×exp(-(gap/15K)²/2)：差 15K→30 分，30K→11 分，平滑归零
    - 支持「万」单位（"2万-3万"→20-30K），旧版按 K 直读会失真 10 倍
    """
    comparison = _salary_overlap(user_min, user_max, jd_salary)
    if comparison is None:
        return _SALARY_NEUTRAL
    _, _, _, _, overlap, ratio = comparison
    if overlap >= 0:
        return 50.0 + ratio * 50.0
    # 无重叠：高斯衰减，overlap→0⁻ 时与 50 分连续衔接
    gap = -overlap
    sigma = _SALARY_GAP_SIGMA
    return 50.0 * math.exp(-(gap * gap) / (2 * sigma * sigma))


# ─── 比较文本构建（供 summary / 前端具体比较展示用）─────────────────

def build_exp_comparison(user_years: Optional[float], jd_exp: str) -> Optional[dict]:
    """构建经验比较信息"""
    lo, hi = parse_jd_exp_range(jd_exp)
    if lo is None or user_years is None:
        return None
    if user_years < lo:
        diff = user_years - lo
    elif hi is not None and user_years > hi:
        diff = user_years - hi
    else:
        diff = 0
    return {'user_exp': user_years, 'jd_exp': jd_exp, 'diff': round(diff, 3)}


def _salary_overlap(user_min, user_max, jd_salary):
    from services.match_contract import salary_range_k
    jd_lo, jd_hi = salary_range_k(jd_salary)
    low, high = user_min or user_max, user_max or user_min
    if not jd_hi or not low or high < low or low < 0:
        return None
    overlap = min(high, jd_hi) - max(low, jd_lo)
    # A stated amount within the other interval is covered in full.
    # Two intervals which only touch have a single common endpoint.
    if jd_lo == jd_hi or low == high:
        ratio = 1.0 if overlap >= 0 else 0.0
    else:
        ratio = max(0, overlap) / max(jd_hi - jd_lo, high - low)
    return low, high, jd_lo, jd_hi, overlap, ratio


def build_salary_comparison(user_min: float, user_max: float, jd_salary: str) -> Optional[dict]:
    comparison = _salary_overlap(user_min, user_max, jd_salary)
    if comparison is None:
        return None
    low, high, jd_lo, jd_hi, overlap, ratio = comparison
    return {'overlap': round(ratio, 3),
            'user_range': f'{low:g}K-{high:g}K' if low != high else f'{low:g}K',
            'jd_range': jd_salary, 'distance': round(max(0, -overlap), 3),
            'common': [max(low, jd_lo), min(high, jd_hi)] if overlap >= 0 else None}
