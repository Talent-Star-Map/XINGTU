"""Describe what the current documents support and what still needs checking."""


def _duration(years):
    months = round(years * 12)
    if abs(months / 12 - years) < .001:
        whole, remain = divmod(months, 12)
        parts = [f"{whole} 年"] if whole or not remain else []
        if remain:
            parts.append(f"{remain} 个月")
        return " ".join(parts)
    return f"{round(years, 2):g} 年"


def generate_summary(have, miss, comparison=None) -> str:
    total = len(have) + len(miss)
    if total:
        parts = [f"你的资料覆盖了 {len(have)}/{total} 项岗位技能"]
        if miss:
            priority = sorted(miss, key=_order)
            parts.append("优先核对" + "、".join(s["skill"] for s in priority[:2]))
    else:
        parts = ["该岗位没有可比对的技能标签"]

    comparison = comparison or {}
    exp = comparison.get('experience')
    if exp:
        years = exp['user_exp']
        gap = exp['diff']
        if gap < 0:
            parts.append(f"经验比岗位要求少 {_duration(-gap)}")
        elif gap > 0:
            parts.append(f"经验比岗位列出的年限多 {_duration(gap)}")
        else:
            parts.append(f"{_duration(years)}经验符合岗位年限要求")

    sal = comparison.get('salary')
    if sal:
        if sal['common'] is None:
            parts.append(f"期望与岗位月薪相差 {sal['distance']:g}K")
        else:
            low, high = sal['common']
            shared = f"{low:g}K" if low == high else f"{low:g}–{high:g}K"
            parts.append(f"双方月薪范围的交集为 {shared}")
    return "。".join(parts) + "。"


def _order(item):
    return {"high": 0, "medium": 1, "low": 2}.get(item.get("priority"), 2)


def generate_recommendations(miss: list[dict]) -> list[str]:
    suggestions = []
    for item in sorted(miss, key=_order)[:5]:
        skill = item["skill"]
        source = item.get("related_as")
        if item.get("check_version"):
            suggestions.append(f"岗位提到 {skill}，资料中写的是 {source}。请核对项目实际使用的版本。")
        elif source:
            suggestions.append(f"你有 {source} 的相关基础。请补充使用 {skill} 的具体经历，或先安排练习。")
        else:
            suggestions.append(f"如果用过 {skill}，请在对应项目中说明自己的工作和结果。")
    return suggestions
