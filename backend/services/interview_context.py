"""User-scoped interview preparation and local question-bank retrieval."""
import json
import re
import time
import secrets
from pathlib import Path
from collections import Counter
from itertools import islice
from threading import Lock
from fastapi import HTTPException
from database import get_session, CrawledJob
from services.resume_profile import collect_profile
from services.public_snapshot import PublicSnapshot
from services.posting_evidence import recruitment_filter, source_link
from services.skill_claims import family, split_labels, technology_pattern, technology_words

BANK_PATH = Path(__file__).resolve().parents[1] / 'resources' / 'interview_questions.json'
ROOMS = {}
LOCK = Lock()
TTL = 7200

def load_bank():
    rows = json.loads(BANK_PATH.read_text(encoding='utf-8'))
    return [r for r in rows if r.get('review_status') == 'approved' and r.get('title') and r.get('source')]

_AREAS = ('前端', '后端', '数据分析', '运维', '产品', '测试', '软件开发', 'ai应用')
_RELATED = {
    '前端': {'javascript', 'typescript', 'vue', 'react', 'angular'},
    '后端': {'java', 'jvm', 'spring', 'spring boot', 'node.js', 'go'},
    'ai应用': {'ai', 'rag', '大模型', 'agent', '智能体'},
    '运维': {'sre', 'devops'},
}


def _topics(role):
    # Parse complete names once. A JavaScript role must not expand to Java, nor Storage to RAG.
    terms = {family(s) for s in re.findall(r'[a-z][a-z0-9.#+]*', role.casefold())}
    terms.update(word for word in ('智能体', '大模型') if word in role)
    return terms


def retrieve_questions(role, skills, limit=8, *, original_only=False):
    title = role.strip().casefold()
    topics = _topics(title)
    areas = {key for key in _AREAS if key in title}
    if not areas:
        areas = {key for key, names in _RELATED.items() if names & topics}
    if 'ai应用' in areas:
        topics.add('ai')
    if topics & {'spring', 'spring boot', 'jvm'}:
        topics.add('java')
    known = {family(skill) for skill in split_labels(skills)}
    scored = []
    for row in load_bank():
        if original_only and row.get('license') != 'project-authored':
            continue
        track = row.get('role', '').strip().casefold()
        tags = {family(skill) for skill in split_labels(row.get('tags'))}
        required = _topics(track)
        matches = any(key in track for key in areas)
        # A specialised track (e.g. Java 后端) cannot substitute for a general one.
        if not required.issubset(topics):
            continue
        explicit = bool(track and (track == title or (not track.isascii() and track in title)))
        if areas and not (matches or explicit):
            continue
        if not (explicit or matches or topics & (tags | required)):
            continue
        # Other skills refine the order only after a role or topic match.
        score = (explicit, len(required & topics), len(tags & topics), len(known & tags))
        scored.append((score, row))
    return [r for _, r in sorted(scored, key=lambda pair: pair[0], reverse=True)[:limit]]


def sanitized_profile(profile):
    basic = profile.get('basic') or {}
    def compact(items, keys, count):
        return [{key: str(item[key])[:700] for key in keys if item.get(key)}
                for item in items[:count] if isinstance(item, dict)]
    return {'experience_years': basic.get('years'), 'bio': str(basic.get('bio', ''))[:500],
            'skills': [str(s)[:60] for s in profile.get('skills', [])[:40]],
            'projects': compact(profile.get('projects', []), ('name', 'description', 'technologies', 'highlights'), 4),
            'work': compact(profile.get('work', []), ('company', 'position', 'description', 'highlights'), 3),
            'education': compact(profile.get('education', []), ('institution', 'degree', 'field'), 2),
            'resume': {'ai_generated': bool((profile.get('source_resume') or {}).get('ai_generated'))}}

def read_profile(user_id):
    with get_session() as session:
        return collect_profile(session, user_id)

# Only unbound practice looks at the recent market. A chosen posting always
# resolves by id, even when it is older than this sample.
RECENT_POSTINGS = 16_384


_titles = PublicSnapshot[tuple](30)


def _recent_titles():
    with get_session() as session:
        rows = (session.query(CrawledJob.id, CrawledJob.title, CrawledJob.source_url != '')
                .filter(recruitment_filter()).order_by(CrawledJob.crawl_time.desc(), CrawledJob.id)
                .limit(RECENT_POSTINGS))
        return tuple((i, title) for i, title, has_link in rows if title and has_link)


def _title_check(title):
    # Do not match an opening solely because of a qualifier such as "实习".
    words = {group for token in _topics(title) if (group := technology_words(token))}
    query = title.casefold()
    if not words:
        return lambda name: query in name.casefold()
    patterns = [re.compile(technology_pattern(group)) for group in sorted(words)]
    areas = [label for label in _AREAS if label in query]
    return lambda name: (all(p.search(name) for p in patterns)
                         and all(label in name.casefold() for label in areas))


def skill_evidence(role, job_id=None, company=None):
    from sqlalchemy import func
    title = role.strip()
    if not title or not re.search(r'[a-zA-Z\u4e00-\u9fff]', title):
        return []
    if job_id:
        ids = [job_id]
    else:
        matches = _title_check(title)
        titles = _titles.get(_recent_titles)
        ids = list(islice((i for i, name in titles if matches(name)), 20))
        if not ids:
            return []
    # The directory is shared, but the selected text, URL and tags must still
    # belong to this opening at the time of the interview.
    job = CrawledJob
    with get_session() as session:
        rows = (session.query(job.id, job.title, job.company_name, job.skill_tags, job.source_url,
                              func.substr(job.job_description, 1, 1500).label('excerpt'))
                .filter(recruitment_filter(), job.id.in_(ids))
                .order_by(job.crawl_time.desc(), job.id).all())
    evidence = {}
    for row in rows:
        if job_id:
            if (row.title or '').strip()[:120].strip() != title:
                continue
            if company and company.strip() != (row.company_name or '').strip():
                continue
        elif not matches(row.title or ''):
            continue
        url = source_link(row.source_url)
        if not url or url in evidence:
            continue
        raw = row.skill_tags
        if isinstance(raw, str) and raw.lstrip().startswith('['):
            try:
                raw = json.loads(raw)
            except ValueError:
                raw = []
        evidence[url] = {'id': row.id, 'title': row.title, 'skills': list(dict.fromkeys(split_labels(raw)))[:40],
                         'source_url': url, 'text': row.excerpt or ''}
        if len(evidence) == 10:
            break
    return list(evidence.values())


def expire_contexts():
    with LOCK:
        now = time.monotonic()
        for key in list(ROOMS):
            if ROOMS[key]['expires'] <= now:
                del ROOMS[key]


def close_context(identifier, user_id):
    with LOCK:
        room = ROOMS.get(identifier)
        if room and room['owner'] == user_id:
            del ROOMS[identifier]


def prepare(user_id, role, target=7, job_id=None, company=None):
    if not role.strip():
        raise HTTPException(422, '请先填写目标岗位')
    profile = read_profile(user_id)
    evidence = skill_evidence(role, job_id, company)
    frequency = Counter(tag for row in evidence for tag in row['skills'])
    skills = [name for name, _ in frequency.most_common(20)]
    questions = retrieve_questions(role, skills or profile.get('skills', []))[:target-3]
    plan = [{'title': '请简要介绍与你应聘岗位有关的经历，重点讲讲你最熟悉的项目。', 'focus': '经历与岗位', 'source': '星图面试流程'}]
    plan.append({'title': '选择你最熟悉的一个项目，介绍你承担的部分、关键难点和结果。', 'focus': '项目深挖', 'source': '星图项目练习'})
    for row in questions:
        plan.append({'title': row['title'], 'focus': ' / '.join(row.get('tags', [])[:3]),
                     'rubric': row.get('answer', '')[:1000], 'source': row['source'], 'source_url': row.get('source_url', ''), 'id': row['id']})
    while len(plan) < target-1:
        plan.append({'title': ['如果现有方案无法满足性能目标，你会如何定位和改进？', '你如何验证自己交付的功能可靠，并处理上线后的异常？', '遇到不熟悉的问题时，你如何拆解任务并验证方案？', '与同事对技术方案有分歧时，你会如何用证据推动决策？', '需求与交付时间发生冲突时，你会如何确定优先级？'][(len(plan)-2)%5], 'focus': '场景与方法', 'source': '星图通用练习'})
    plan.append({'title': '结合目标岗位，你最希望提升的能力是什么，你准备如何验证进步？', 'focus': '复盘与成长', 'source': '星图面试流程'})
    context = {'candidate': sanitized_profile(profile), 'postings': evidence, 'skills': skills, 'plan': plan[:target], 'role': role}
    identifier = secrets.token_urlsafe(24)
    expire_contexts()
    with LOCK:
        now = time.monotonic()
        if len(ROOMS) >= 256:
            raise HTTPException(503, '面试准备人数较多，请稍后重试')
        ROOMS[identifier] = {'owner': user_id, 'expires': now+TTL, 'context': context}
    return {'context_id': identifier, 'target_questions': target, 'skills': skills[:8],
            'resume_title': (profile.get('source_resume') or {}).get('title', ''),
            'profile_available': bool(profile.get('has_any')), 'question_bank_count': len(questions),
            'question_sources': sorted({q['source'] for q in questions}), 'job_evidence_count': len(evidence),
            'evidence_scope': 'selected' if job_id else 'recent'}

def get_context(identifier, user_id):
    with LOCK:
        room = ROOMS.get(identifier)
        if not room or room['owner'] != user_id or room['expires'] < time.monotonic():
            raise HTTPException(404, '面试上下文已失效，请重新开始面试')
        return room['context']

def is_clarification(answer):
    return bool(re.search(r'^(请问|我想了解|我有个疑问)|能.{0,5}(解释|举例|重复|再说)|什么意思|没听清|再说一遍|换.{0,3}(题|问题)|我想问|我有.{0,3}问题|可以.{0,4}(解释|举例)|您能|你能.{0,5}(解释|举例)', answer))
