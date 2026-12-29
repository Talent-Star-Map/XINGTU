"""Authenticated private RAG + separately scoped graph context; no generated resume feedback."""
import json
import re
import hashlib
from pathlib import Path
from services.career_store import CareerStore


def _record_project_note(projects, evidence, key, value):
    """Keep clarifications as evidence for an existing project, not new entries."""
    def fold(text):
        return re.sub(r'\s+', '', str(text or '')).casefold()

    title = fold(key)
    names = [p.get('name') for p in projects if p.get('name')]
    matches = [name for name in names if fold(name) == title]
    if not matches:
        # Historical chat memories also used keys like "项目名-测试环境响应时间".
        # A distinct deliverable such as "项目名-移动端" is a separate project.
        matches = [name for name in names if re.fullmatch(
            re.escape(fold(name)) + r'[-—_:：·/](?:测试环境|项目|个人|团队|本人)?'
            r'(?:职责|分工|贡献|成果|指标|工作内容|响应时间|性能指标|性能优化|技术栈|耗时|优化效果)', title)]
    if not matches:
        projects.append({'name': key, 'description': value, 'highlights': [], 'technologies': []})
        return
    # Homonyms with different dates/roles are not interchangeable.
    if len(matches) == 1:
        evidence['project_context'] = matches[0]


def load_profile(user_id, store=None, stage_materials=False):
    from database import get_session, Jobseeker
    from services.resume_profile import collect_profile, _section_map, split_skills, _project_items_from_raw
    store = store or CareerStore()
    session = get_session()
    try:
        user = session.query(Jobseeker).filter(Jobseeker.id == user_id).first()
        if not user:
            raise ValueError('求职者资料不存在')
        # Both entry points use the same visible, non-target source. A learning
        # checkmark is not a confirmed career fact for an assistant application.
        profile = collect_profile(session, user_id, for_generation=True, include_learning=False)
        profile['target_city'] = user.target_city or ''
        source_id = profile['source_resume']['id']
        sections = _section_map(session, source_id) if source_id else {}
        # Keep contact and identity fields in the local draft. Model evidence
        # only needs the account's professional background.
        account = {key: profile['basic'].get(key) for key in ('school', 'degree', 'targetPosition', 'years')}
        account['bio'] = user.bio or ''
        sections = {k: sections[k] for k in ('summary', 'work_experience', 'projects', 'education', 'skills')
                    if k in sections}
        evidence = [{'id': 'account', 'type': 'user_entered', 'text': json.dumps({
            'basic': account, 'projects': _project_items_from_raw(user.projects),
            'skills': split_skills(user.skills)}, ensure_ascii=False)}]
        if source_id:
            evidence.append({'id': f'resume:{source_id}', 'type': 'user_resume', 'text': json.dumps(sections, ensure_ascii=False)})
    finally:
        session.close()
    # Personal-center uploaded resume is a different source than ResumeCenter.
    # Load only authenticated-owned cached parsed fields, with an actual live attachment.
    from routers.auth import UPLOAD_DIR
    folder = Path(UPLOAD_DIR) / 'resumes'
    caches = sorted(folder.glob(f'{user_id}_*.json'), key=lambda p: p.stat().st_mtime, reverse=True)[:3]
    for path in caches:
        if path.is_symlink() or not path.with_suffix('').is_file():
            continue
        try:
            raw = json.loads(path.read_text(encoding='utf-8'))
        except (ValueError, OSError):
            continue
        excerpt = str(raw.get('raw_text_preview') or '')[:12000]
        if excerpt:
            evidence.append({'id': 'attachment:' + path.name, 'type': 'parsed_resume',
                             'text': excerpt, 'partial': True, 'requires_confirmation': True})
            if stage_materials:
                from services.resume_import import build_sections
                digest=hashlib.sha256(path.read_bytes()).hexdigest()
                source={'type':'resume','attachment':path.name,'digest':digest}
                for section in build_sections(raw):
                    kind=section['section_type']
                    if kind=='skills':
                        for category in section['content'].get('categories',[]):
                            for skill in category.get('skills',[]):
                                if isinstance(skill,str) and skill.lower() in excerpt.lower():
                                    store.upsert_fact(f'jobseeker:{user_id}','skill',skill,skill,source,{'text':excerpt,'attachment':path.name},False)
                    elif kind in ('projects','work_experience','education'):
                        for item in section['content'].get('items',[])[:8]:
                            label=item.get('name') or item.get('company') or item.get('institution')
                            if label and label in excerpt:
                                category={'projects':'project','work_experience':'work','education':'education'}[kind]
                                store.upsert_fact(f'jobseeker:{user_id}',category,str(label)[:200],item,source,{'text':excerpt,'attachment':path.name},False)
    facts = store.list_facts(f'jobseeker:{user_id}')
    project_notes = []
    for fact in facts:
        if fact['status'] == 'active' and fact['confirmed']:
            source=fact.get('source') or {}
            if source.get('attachment'):
                name=source['attachment']
                cached=folder / name
                if (Path(name).name!=name or not name.startswith(f'{user_id}_') or cached.is_symlink()
                        or not cached.is_file() or not cached.with_suffix('').is_file()
                        or hashlib.sha256(cached.read_bytes()).hexdigest()!=source.get('digest')):
                    store.invalidate_source(f'jobseeker:{user_id}',source)
                    continue
            evidence.append({'id': 'fact:' + fact['id'], 'type': 'user_confirmed',
                             'value_hash':hashlib.sha256(json.dumps(fact['value'],ensure_ascii=False,sort_keys=True).encode()).hexdigest(),
                             'text': json.dumps({'name':fact['fact_key'],'value':fact['value']}, ensure_ascii=False)})
            if fact['kind'] == 'skill' and isinstance(fact['value'], str) and fact['value'] not in profile['skills']:
                profile['skills'].append(fact['value'])
            if fact['kind']=='preference' and '城市' in fact['fact_key'] and isinstance(fact['value'],str):
                profile['target_city']=fact['value']
            if fact['kind'] in ('project', 'work', 'education') and isinstance(fact['value'], dict):
                dest = {'project': 'projects', 'work': 'work', 'education': 'education'}[fact['kind']]
                profile[dest].append(fact['value'])
            elif fact['kind'] == 'project' and isinstance(fact['value'], str):
                project_notes.append((evidence[-1], fact['fact_key'], fact['value']))
            elif fact['kind'] in ('work','education') and isinstance(fact['value'],str):
                # A free text statement cannot establish organization or time fields.
                # Retain as user-confirmed context; ask for structured details before writing.
                pass
    # Resolve against all structured projects, regardless of their update order.
    for entry, key, value in sorted(project_notes, key=lambda item: len(item[1])):
        _record_project_note(profile['projects'], entry, key, value)
    profile['has_any'] = bool(profile['skills'] or profile['projects'] or profile['work'] or profile['basic'].get('fullName'))
    return {'profile': profile, 'evidence': evidence, 'facts': facts}


def job_snapshot(row, *, full=True):
    from routers.jobs import _format_job
    from services.posting_evidence import source_link
    result = _format_job(row, include_description=full)
    result.update(job_key=f'market:{row.id}', source_url=source_link(row.source_url),
                  status='unknown', status_label='库内收录，当前招聘状态未核实',
                  evidence_scope='single_job',
                  evidence_id=f'market:{row.id}:{row.crawl_time.isoformat() if row.crawl_time else "unknown"}')
    return result


def get_target(job_key):
    from database import get_session, CrawledJob
    from services.posting_evidence import recruitment_filter
    if not re.fullmatch(r'market:[1-9]\d*', str(job_key)):
        raise ValueError('请选择一条实际招聘岗位，职业类别不能直接作为定制简历目标')
    session = get_session()
    try:
        row = session.query(CrawledJob).filter(CrawledJob.id == int(job_key.split(':')[1]), recruitment_filter()).first()
        if not row:
            raise ValueError('该岗位已不存在，请重新选择')
        return job_snapshot(row)
    finally:
        session.close()


def job_query_parts(query, profile):
    """Use a separate city token for this search only. Don't split names like 北京大学."""
    from services.china_regions import LOOKUP
    city = str(profile.get('target_city') or '').strip().removesuffix('市')
    query = query.strip()
    places = {m.group().removesuffix('市') for m in re.finditer(r'[\u4e00-\u9fff]+', query)
              if m.group().removesuffix('市') in LOOKUP}
    if len(places) == 1:
        city = places.pop()
        query = re.sub(r'(?<![\u4e00-\u9fff])' + re.escape(city) + r'市?(?![\u4e00-\u9fff])', ' ', query).strip()
    return query, city if len(city) <= 20 else ''


def _job_terms(query):
    """Match full technology names in titles and normalized families in skill tags."""
    from services.skill_claims import forms
    terms = {}
    for word in re.findall(r'(?:\.NET|[A-Za-z][A-Za-z0-9+#._-]*(?:\s+v?\d+(?:\.\d+)*)?|[\u4e00-\u9fff]{2,40})', query, re.I)[:8]:
        term = ' '.join(word.strip('-').casefold().split())
        if not term or len(term) > 64:
            continue
        key = forms(term)[0]
        variants = '|'.join(re.escape(v).replace(r'\ ', r'\s*') for v in dict.fromkeys((term, key)))
        pattern = r'(?<![a-z0-9])(?:' + variants + r')(?![a-z0-9+#])' if term.isascii() else variants
        terms[key] = re.compile(pattern, re.I)
    return terms


def _search_cards(terms, features, city):
    from database import get_session, CrawledJob
    from routers.jobs import _SUMMARY, _like_escape
    from services.job_market import current_market
    from services.skill_claims import family
    from services.posting_evidence import recruitment_filter

    # Only the public index is shared. The query and this shortlist stay in this call.
    market = current_market()
    if terms:
        matches = None
        for key, pattern in terms.items():
            group = family(key)
            ids = set(market.postings.get(group, ()))
            if key != group:
                # Narrow to compatible versions before the database card limit.
                ids = {i for i in ids if any(tag == key or tag.startswith(key + '.')
                                             for tag in market.versioned.get(i, ()))}
            ids.update(i for i, fields in market.conditions.items() if pattern.search(fields.title))
            matches = ids if matches is None else matches & ids
            if not matches:
                return []

        def order(i):
            fields = market.conditions[i]
            return sum(bool(p.search(fields.title)) for p in terms.values()), fields.day, -i

        candidates = sorted(matches, key=order, reverse=True)
    elif city:
        candidates = market.candidates(features['skills'], limit=market.total)
    else:
        candidates = market.shortlist(features)

    if city:
        candidates = [i for i in candidates if city in market.conditions[i].location]
    if not candidates:
        return []
    with get_session() as session:
        selection = session.query(CrawledJob).filter(recruitment_filter(), CrawledJob.id.in_(candidates[:100]))
        if city:
            selection = selection.filter(CrawledJob.city.like('%' + _like_escape(city) + '%', escape='\\'))
        rows = selection.options(_SUMMARY).order_by(CrawledJob.crawl_time.desc(), CrawledJob.id).all()
        return [job_snapshot(row, full=False) for row in rows]


def retrieve_jobs(query, context, limit=5):
    """Rank title and skill matches. Fetch the full JD only on an explicit selection."""
    from services.match_analyzer import extract_profile_features, compute_match_score
    from services.skill_claims import evidence
    profile = context.get('profile', {})
    query, city = job_query_parts(query, profile)
    groups = _job_terms(query)
    if not groups and (query.strip() or not profile.get('skills')):
        return []
    features = extract_profile_features(profile.get('skills', []), 'skill_list')
    basic = profile.get('basic', {})
    features.update(education=basic.get('degree', ''), experience_years=basic.get('years'), target_city=city)
    result = _search_cards(groups, features, city)
    scored = []
    for job in result:
        fresh_tags = evidence(job['skills'])
        if any(key not in fresh_tags and not pattern.search(job['title']) for key, pattern in groups.items()):
            continue
        analysis = compute_match_score(features, job, {}, {})
        matched = [s['skill'] for s in analysis['skills']['have']]
        # A tag can change between an index refresh and the actual card read.
        if not matched and not groups:
            continue
        job['matched_skills'] = matched
        job['recommendation_basis'] = '已填技能交集：' + '、'.join(matched) if matched else '符合本次检索方向，能力是否匹配还需核对'
        job['fit_score'] = analysis['overall']
        job['score_version'] = analysis.get('score_version')
        job['missing_information'] = analysis.get('missing_information', [])
        job['skill_gaps'] = [item['skill'] for item in analysis['skills']['miss']][:5]
        scored.append(job)

    def rank(job):
        hits = sum(bool(pattern.search(job['title'])) for pattern in groups.values())
        return hits, job['fit_score']

    return sorted(scored, key=rank, reverse=True)[:limit]


def retrieve_graph(query):
    from services import kg_service, job_graph_explorer
    if not getattr(kg_service, '__mocked__', False):
        current = job_graph_explorer.current_dataset()
        if current:
            return job_graph_explorer.assistant_evidence(current, query[:200])

    # Keep the bounded legacy reader for installations without a published graph.
    matches = kg_service.semantic_search_jobs(query[:200], 3)
    out = []
    for item in matches[:3]:
        jid = item.get('id')
        if jid:
            detail = kg_service.get_job_detail(jid)
            if detail:
                out.append({'type': 'graph_role_context', 'scope': 'role_group_aggregate',
                            'warning': '图谱关联用于职业解释，不能当作具体公司招聘事实或用户技能', 'data': detail})
                # The visual explorer expands two hops and builds every pair of
                # nodes before applying its limit. An assistant needs only a few
                # direct relations, never that full rendering graph.
                neighbors=kg_service._query('''
                    MATCH (j:Job {id:$id})-[r]-(n)
                    WHERE n:Skill OR n:Industry OR n:Company
                    RETURN type(r) AS relationship, labels(n) AS labels,
                           coalesce(n.canonical_name,n.name,n.title) AS name
                    ORDER BY relationship, name LIMIT 12
                ''',{'id':jid})
                out.append({'type':'graph_relationships','scope':'role_group_aggregate','data':neighbors})
    return out


def private_rag(evidence, query, max_chars=18000):
    """Deterministic per-user retrieval; no external vector service or shared user index."""
    terms=set(re.findall(r'[A-Za-z][A-Za-z0-9+#.]*|[\u4e00-\u9fff]{2,8}',query.lower()))
    def rank(item):
        text=str(item.get('text','')).lower()
        return sum(text.count(term) for term in terms)+(3 if item.get('type')=='user_confirmed' else 0)
    selected=[];budget=max_chars
    for item in sorted(evidence,key=rank,reverse=True):
        content=str(item.get('text',''))
        if len(content)>budget:
            if budget<500:break
            # Preserve explicit partial marker instead of pretending to read the whole source.
            item={**item,'text':content[:budget],'partial':True}
        selected.append(item);budget-=len(str(item.get('text','')))
        if budget<=0:break
    return selected
