"""Fail-closed evidence guard. The semantic supervisor cannot override these checks."""
import copy
import json
import re
from services.resume_polish import numbers_in, orgs_in, _bare_org_ok, faithful_edit, mask_contacts


def leaves(value, prefix=''):
    if isinstance(value, dict):
        for key, item in value.items():
            yield from leaves(item, f'{prefix}.{key}' if prefix else str(key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from leaves(item, f'{prefix}.{index}')
    elif isinstance(value, str) and value:
        yield prefix, value


def validated_facts(proposed, message):
    result = []
    for fact in proposed[:12] if isinstance(proposed, list) else []:
        if not isinstance(fact, dict):
            continue
        quote, value = fact.get('quote'), fact.get('value')
        if (fact.get('kind') not in ('skill','preference','project','work','education') or
            not isinstance(quote,str) or not quote.strip() or quote not in message or
            not isinstance(value,str) or not value.strip() or value not in quote):
            continue
        # Even direct quotations are candidates until the user confirms attribution.
        result.append({**fact, 'key': str(fact.get('key') or value)[:100]})
    return result


_EDITABLE = re.compile(r'(?:summary\.text|(?:projects|work_experience)\.items\.\d+\.(?:description|highlights\.\d+))')


def editable_lines(draft):
    """Use the displayed order after ranking, never the original database IDs."""
    return {path: value for path, value in leaves(draft)
            if _EDITABLE.fullmatch(path) and len(value) <= 1600 and value.strip()}


_TEAM = re.compile(r'队友|同事|搭档|同学|共同|协作|一起|合作|团队')
_METRIC = re.compile(r'\d+(?:\.\d+)?(?:%|％|ms|秒|毫秒|分钟|小时|倍|人|次|条|个|s|kb|mb|gb)?', re.I)


def collaborative_projects(projects, evidence):
    """Protect the source wording even when the model asks no questions."""
    originals = [str(e.get('text') or '') for e in evidence
                 if e.get('type') in ('user_entered', 'user_resume', 'user_confirmed')
                 and not e.get('requires_confirmation')]
    result = set()
    for index, project in enumerate(projects):
        lines = [project.get('description'), *(project.get('highlights') or [])]
        if any(isinstance(line, str) and _TEAM.search(line) and
               any(line in source for source in originals) for line in lines):
            result.add(index)
    return result


def _team_evidence(name, line, evidence):
    # Units, sequence and attribution must all agree before adding team credit.
    def metrics(value):
        return _METRIC.findall(re.sub(r'\s+', '', value).casefold())

    for entry in evidence:
        if (entry.get('type') != 'user_confirmed' or entry.get('requires_confirmation')
                or not entry.get('value_hash') or not name or entry.get('project_context') != name):
            continue
        try:
            note = json.loads(entry['text'])['value']
        except (KeyError, TypeError, ValueError):
            continue
        if (isinstance(note, str) and re.search(r'团队成果|团队业绩|共同成果|团队共同完成', note)
                and not re.search(r'不|并非|否认|[?？]|独立|个人成果|冲突|说错|尚未|没确认', note)
                and metrics(line) == metrics(note)):
            return entry
    return None


def scope_team_results(draft, provenance, evidence):
    """Label a project metric without attributing it to the applicant."""
    projects = draft.get('projects', {}).get('items', [])
    trusted = {e['id'] for e in evidence if e.get('type') in ('user_entered', 'user_resume')
               and not e.get('requires_confirmation')}
    for i in collaborative_projects(projects, evidence):
        project = projects[i]
        for j, line in enumerate(project.get('highlights') or []):
            path = f'projects.items.{i}.highlights.{j}'
            source = provenance.get(path, {})
            if (not isinstance(line, str) or source.get('original') != line
                    or not trusted.intersection(source.get('source_ids', []))
                    or not numbers_in(line) or len(line) > 1595
                    or not re.search(r'降至|降到|降低|减少|缩短|提升|提高|增长|增至|达到|从.+到', line)
                    or _TEAM.search(line) or re.search(
                        r'独立|主导|带领|我|本人|个人|负责|单独|牵头|协助|参与|项目(?:指标|成果|结果)|预计|目标|计划', line)):
                continue
            support = _team_evidence(project.get('name'), line, evidence)
            label = '团队成果' if support else '项目指标'
            project['highlights'][j] = f'{label}：{line}'
            source['scope'] = label
            if support:
                if support['id'] not in source['source_ids']:
                    source['source_ids'].append(support['id'])
                source['source_hashes'][support['id']] = support['value_hash']


def preserve_quoted_teamwork(questions, projects, evidence):
    """Keep a clearly attributed team project verbatim instead of asking who did more.

    An exact description in a trusted source must identify one project. Keep every
    ambiguous or conflicting question for the user. The supervisor still reviews
    the full draft and its attribution.
    """
    locked, unresolved = set(), []
    for item in questions:
        question = item['question']
        if re.search(r'冲突|矛盾|不一致|不符|有误|错误|存疑|不同版本|真实性|未经确认|来源不明|并非本人|无法确认', question):
            unresolved.append(item)
            continue
        matched = []
        for i, project in enumerate(projects):
            original = str(project.get('description') or '').strip()
            quote = original.rstrip('。.!！')
            if (len(quote) < 10 or quote not in question or
                    not re.search(r'队友|同事|搭档|同学|共同|协作|一起|合作', quote)):
                continue
            remainder = question.replace(quote, '')
            if (not re.search(r'分工|职责|独立完成|团队共同|个人贡献|本人负责|队友完成|仅负责|协作完成', remainder) or
                    re.search(r'日期|哪年|时间段|起止|年份|真实数值|正确数字|数据来源|是否准确|何时|什么时候', remainder)):
                continue
            if not any(e.get('type') in ('user_entered', 'user_resume') and not e.get('requires_confirmation')
                       and original in str(e.get('text') or '') for e in evidence):
                continue
            matched.append(i)
        if len(matched) != 1:
            unresolved.append(item)
            continue
        locked.add(matched[0])
    return locked, unresolved


def anchored_proposal(draft, proposal, *, locked=()):
    """A stale address or quote leaves the source intact. Never guess another item."""
    lines = editable_lines(draft)
    frozen = tuple(f'projects.items.{index}.' for index in locked)
    rewrites = proposal.get('rewrites') if isinstance(proposal, dict) else None
    if not isinstance(rewrites, list):
        return {'rewrites': []}, True
    kept, seen = [], set()
    skipped = len(rewrites) > 40
    for rewrite in rewrites[:40]:
        path = rewrite.get('path') if isinstance(rewrite, dict) else None
        if not isinstance(path, str) or path not in lines or path in seen or rewrite.get('quote') != lines[path]:
            skipped = True
            continue
        if path.startswith(frozen):
            skipped = True
            continue
        seen.add(path)
        if rewrite.get('text') != lines[path]:
            kept.append(rewrite)
    return {'rewrites': kept}, skipped


def _source_map(lines, evidence):
    provenance = {}
    source_texts = []
    for e in evidence:
        raw = str(e.get('text', ''))
        try:
            exact = {leaf for _, leaf in leaves(json.loads(raw))}
        except (ValueError, TypeError):
            exact = set()
        source_texts.append((e, raw, exact))
    for path, value in lines:
        matched = [e for e, raw, exact in source_texts if value in raw or value in exact]
        provenance[path] = {'source_ids': [e['id'] for e in matched], 'original': value,
                            'source_hashes':{e['id']:e['value_hash'] for e in matched if e.get('value_hash')}}
    return provenance


def editable_sources(lines, evidence):
    # Give the writer only the exact, confirmed sentence and its eligible references.
    trusted = [e for e in evidence if not e.get('requires_confirmation') and e.get('type') != 'github']
    matched = _source_map(lines.items(), trusted)
    return {path: source['source_ids'] for path, source in matched.items()
            if source['source_ids'] and mask_contacts(lines[path]) == lines[path]}


def apply_rewrites(base, proposal, evidence):
    result = copy.deepcopy(base)
    registry = {e['id']: e for e in evidence}
    provenance = _source_map(leaves(base), evidence)
    issues = []
    rewrites = proposal.get('rewrites') if isinstance(proposal, dict) else None
    if not isinstance(rewrites, list):
        return result, provenance, ['改写格式不正确']
    for rewrite in rewrites[:40]:
        if not isinstance(rewrite,dict):
            issues.append('改写格式不正确'); continue
        path, value, refs = rewrite.get('path',''), rewrite.get('text'), rewrite.get('source_ids',[])
        # Identity/dates/skills/numeric metrics cannot be changed by a model.
        if not isinstance(path, str) or not _EDITABLE.fullmatch(path):
            issues.append('改写触及受保护字段'); continue
        if (not isinstance(value, str) or len(value) > 1600 or not isinstance(refs, list)
                or not refs or any(not isinstance(r, str) or r not in registry for r in refs)):
            issues.append('改写缺少有效来源'); continue
        sources = [registry[r] for r in refs]
        if any(e.get('requires_confirmation') or e.get('type')=='github' for e in sources):
            issues.append('项目或解析内容仍需用户确认'); continue
        source_text = '\n'.join(str(e.get('text','')) for e in sources)
        if not numbers_in(value).issubset(numbers_in(source_text)) or not orgs_in(value).issubset(orgs_in(source_text)) or not _bare_org_ok(value,orgs_in(source_text)):
            issues.append('改写新增了无依据的数字或机构'); continue
        try:
            keys=path.split('.'); target=result
            for key in keys[:-1]: target=target[int(key)] if isinstance(target,list) else target[key]
            key=int(keys[-1]) if isinstance(target,list) else keys[-1]
            original=target[key]
            if (not isinstance(original, str) or not original.strip() or
                    path not in provenance or not set(refs).issubset(provenance[path]['source_ids'])):
                issues.append('改写没有引用对应的原始经历'); continue
            # Existing metrics must not change role, units or disappear.
            if numbers_in(value) != numbers_in(original):
                issues.append('改写改变了原始数字'); continue
            if value != original and not faithful_edit(value, original):
                issues.append('改写缺少原文依据，或改变了技术、单位或个人职责'); continue
            if value == original:
                continue
            target[key]=value
            provenance[path]={'source_ids':refs,'original':original,'rewritten':True,
                              'source_hashes':{e['id']:e['value_hash'] for e in sources if e.get('value_hash')}}
        except (KeyError,IndexError,TypeError,ValueError):
            issues.append('改写字段不存在')
    return result, provenance, issues


def review_packet(draft, evidence, provenance, job):
    """Send claims and their original sources, excluding contacts and editor labels."""
    sanitized = copy.deepcopy(draft)
    sanitized.pop('personal_info', None)
    for section in sanitized.values():
        if not isinstance(section, dict):
            continue
        for item in section.get('items') or []:
            if isinstance(item, dict):
                item.pop('id', None)
    for group in (sanitized.get('skills') or {}).get('categories') or []:
        if isinstance(group, dict):
            group.pop('id', None)
            group.pop('name', None)
    visible = {path for path, _ in leaves(sanitized)}
    sanitized_evidence=[]
    for e in evidence:
        text=str(e.get('text',''))
        text = mask_contacts(text)
        sanitized_evidence.append({**e,'text':text})
    return {'draft':sanitized,'evidence':sanitized_evidence,'provenance':{k:v for k,v in provenance.items() if k in visible},'target_job':job}
