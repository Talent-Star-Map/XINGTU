"""Deterministic verification of LLM-proposed skill evidence spans.

The model proposes a claim and quote; only verbatim source spans can enter the
evidence store. This does not establish that a requirement is mandatory or
that an unseen skill is a validated new concept.
"""
import re


# Longest match wins at a position. An independent SQL mention elsewhere
# still counts when the same posting also contains MySQL.
_VERSIONED = frozenset('python java vue react angular html css c++ php swift'.split())
_CONTACT = re.compile(r'(?:https?://|www\.)[^\s，。；、]+|(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+', re.I | re.ASCII)
_CLAUSE = re.compile(r'[^。！？;\n；]+')
_STATEMENT = re.compile(
    r'(?P<exclude>不熟悉|不懂|不会(?:使用)?|不负责|'
    r'(?:待学|待掌握|期望|目标|待提升)技能[ \t]*[：:]|'
    r'(?:尚未|未|不|没有?|从未)(?:熟练)?(?:使用|用过|接触|掌握|学过|参与)(?:的?技能[ \t]*[：:])?|'
    r'(?:希望|期望|计划|准备|打算|即将|想)(?:熟练)?(?:学习?|掌握|使用|从事|应聘)(?:的?技能[ \t]*[：:])?|'
    r'(?:队友|同组同学|其他成员|团队成员|其他同学|组员|同事)(?:主要|熟练)?(?:负责|实现|使用|开发|掌握)|'
    r'(?:意向岗位|求职目标|求职意向|目标岗位|期望岗位|应聘岗位|应聘|求职)[ \t]*[：:]|'
    r"\b(?:no experience (?:with|in)|plan to learn|(?:never|not|haven't|hasn't) (?:used|using|proficient in)|"
    r'(?:my |our )?(?:teammates?|colleagues?) (?:uses?|used|implemented|managed|built))\b)|'
    r'(?:本人|我)(?:主要|独立)?(?:负责|使用|用|实现|完成|开发|掌握)|'
    r'熟练掌握|熟练使用|技能[ \t]*[：:]|[。；;！？\n|｜]|\.(?=\s)|'
    r'[，,][ \t]*(?:掌握|熟悉|擅长|(?:实际)?已?使用|精通|负责)',
    re.I,
)


# Broad words such as "security" only count as standalone entries in a
# declared skills list. Limit a standalone heading to the very next line.
_DECLARATION = re.compile(
    r'(?:技能|技术栈|\bskills?)[ \t]*(?:[:：][ \t]*(?:\r?\n)?|\r?\n)|'
    r'熟练(?:掌握|使用)|掌握|熟悉|擅长|精通|\bproficient in\b', re.I)
_LIST = re.compile(r'[^。！？；;\n|｜]+')
_ITEM = re.compile(r'[^,，、]+')


def _listed_skills(clean, vocabulary):
    """Return one spelling of each recognized item, as written in the list."""
    names = {}
    consumed = 0
    for marker in _DECLARATION.finditer(clean):
        if marker.start() < consumed:
            continue
        line = _LIST.match(clean, marker.end())
        if not line:
            continue
        consumed = line.end()
        for item in _ITEM.finditer(clean, line.start(), line.end()):
            raw = item[0].strip().removesuffix('.')
            # A comma can introduce another verb. Keep known compounds (IDS/IPS)
            # intact before treating a slash as a separator.
            if prefix := _DECLARATION.match(raw):
                raw = raw[prefix.end():].strip()
            parts = (raw,) if raw.lower() in vocabulary else raw.split('/')
            for name in map(str.strip, parts):
                if name.lower() in vocabulary:
                    names.setdefault(name.lower(), name)
    return names.values()


def _mask(match):
    return ' ' * len(match[0])


def header_target(text, name=None):
    """Recognize a role between a standalone name and contact details."""
    header = []
    for line in re.finditer(r'[^\r\n]+', text):
        if line[0].strip():
            header.append(line)
        if len(header) == 3:
            break
    if len(header) == 3:
        first, role, contact = header
        candidate = first[0].strip()
        looks_like_name = re.fullmatch(r"[\u4e00-\u9fa5]{2,4}|[A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){1,2}", candidate)
        if ((candidate == name if name else looks_like_name)
                and len(role[0].strip()) <= 48 and re.search(r'@|1[3-9]\d{9}', contact[0])
                and re.search(r'实习生|工程师|经理|分析师|设计师|开发|运营|助理|专员|测试|架构师', role[0])
                and not re.search(r'[：:，。@]', role[0])):
            return role
    return None


def _claims_only(text):
    """Preserve offsets, including when a negative applies to a whole comma-separated list."""
    role = header_target(text)
    if role:
        text = text[:role.start()] + _mask(role) + text[role.end():]

    parts = []
    keep, skip = 0, None
    for marker in _STATEMENT.finditer(text):
        if marker['exclude']:
            if skip is None:
                skip = marker.start()
        elif skip is not None:
            parts.extend((text[keep:skip], ' ' * (marker.start() - skip)))
            keep, skip = marker.start(), None
    if skip is not None:
        parts.extend((text[keep:skip], ' ' * (len(text) - skip)))
    else:
        parts.append(text[keep:])
    return ''.join(parts)


class SkillTerms:
    """Match literal terms in one pass, retaining short quotes from the original input."""

    def __init__(self, names):
        self.names = {}
        for raw in names:
            if isinstance(raw, str) and 0 < len(raw.strip()) <= 128:
                self.names.setdefault(raw.strip().lower(), raw.strip())
        latin, branches = [], []
        for key in sorted(self.names, key=len, reverse=True):
            word = re.escape(key)
            if key in _VERSIONED:
                word += r'(?:\d+(?:\.\d+)*)?'
            if key in {'js', 'ts'}:
                word = r'(?<!\.)' + word
            if key == 'c':
                word += r'(?![+#])'
            if key[0].isascii():
                latin.append(word)
            else:
                branches.append(word)
        if latin:
            branches.append(r'(?<![a-z0-9])(?:' + '|'.join(latin) + r')(?![a-z0-9])')
        self.pattern = re.compile('|'.join(branches), re.I | re.ASCII) if branches else None

    def find(self, text: str, *, resume=False, declared=None):
        found = {}
        if self.pattern is None:
            return found
        clean = _CONTACT.sub(_mask, _claims_only(text) if resume else text)
        if resume and declared:
            # Reuse the masked text so contacts, goals and other people's
            # responsibilities cannot reappear via a second extraction path.
            for name in _listed_skills(clean, declared):
                found[name] = [name]
        for clause in _CLAUSE.finditer(clean):
            for hit in self.pattern.finditer(clean, clause.start(), clause.end()):
                key = hit[0].lower()
                # Distinguish prose ('go to') from a language name.
                if (key == 'go' and hit[0] == 'go' and not clean.startswith(('语言', '开发', '工程师'), hit.end())
                        and not re.search(r'(?:技能|语言|使用|熟悉|掌握)[：:\s]*$', clean[max(0, hit.start()-12):hit.start()])):
                    continue
                if key in ('r', 'c') and hit[0].islower():
                    continue
                if key not in self.names:
                    key = re.sub(r'\d+(?:\.\d+)*$', '', key)
                name = self.names[key]
                examples = found.setdefault(name, [])
                if len(examples) < 2:
                    start = max(clause.start(), hit.start() - 165)
                    end = min(clause.end(), hit.end() + 165)
                    quote = text[start:end].strip()
                    if quote and quote not in examples:
                        examples.append(quote)
        return found


def verify_skill_quote(text: str, skill: str, quote: str, aliases=()):
    """Check the boundaries in the full document, including outside the quote."""
    if not isinstance(text, str) or not isinstance(skill, str) or not isinstance(quote, str):
        return None
    quote = quote.strip()
    if not skill.strip() or not quote or len(quote) > 500:
        return None
    terms = SkillTerms([skill, *aliases])
    if terms.pattern is None or not terms.find(quote):
        return None
    clean = _CONTACT.sub(_mask, text)
    for occurrence in re.finditer(re.escape(quote), text):
        start, end = occurrence.span()
        for match in terms.pattern.finditer(clean, start, min(len(clean), end + 1)):
            if match.end() <= end and terms.find(match[0]):
                return {'quote': quote, 'start': start, 'end': end}
    return None
