"""招聘样本质检与独立标注集评估。"""
import json
from collections import Counter, defaultdict
from itertools import islice
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool
from sqlalchemy import func

from auth_guard import require_admin
from database import get_session, CrawledJob as Job
from services.quality_checker import full_quality_report, cross_validate, detect_plagiarism, detect_inflation
from services.posting_evidence import recruitment_filter, source_link
from services.public_snapshot import PublicSnapshot

router = APIRouter(prefix='/api/quality', tags=['quality'], dependencies=[Depends(require_admin)])
TEST_DATA_DIR = Path(__file__).resolve().parent.parent / 'test_data'
_overview = PublicSnapshot(ttl=30)


def _sourced():
    return (recruitment_filter() & Job.source_url.isnot(None) &
            (func.lower(func.trim(Job.source)).notin_(('', 'unknown', 'ai_discovered', '未知'))))


def _load_jobs():
    """Only sample postings whose descriptions can be compared in full."""
    session = get_session()
    try:
        rows = session.query(Job.id, Job.title, Job.company_name, Job.skill_tags, Job.source, Job.source_url,
                             Job.job_description).filter(
            _sourced(), func.length(func.trim(Job.job_description)) > 0,
            func.length(Job.job_description) <= 16000
        ).order_by(Job.crawl_time.desc(), Job.id.desc()).yield_per(64)
        return list(islice(({
            'id': j.id, 'title': j.title or '', 'company': j.company_name,
            'skills': j.skill_tags if isinstance(j.skill_tags, list) else [],
            'source': j.source.strip(), 'description': j.job_description,
        } for j in rows if source_link(j.source_url) and j.job_description.strip()), 50))
    finally:
        session.close()


def _load_db_source_skills():
    from services.resume_parser import _JD_SKILLS
    from services.skill_synonyms import SYNONYM_MAP
    lookup = {}
    for root, names in SYNONYM_MAP.items():
        for key in (root, *names):
            lookup.setdefault(key.lower(), root)
    for item in _JD_SKILLS:
        lookup.setdefault(item.lower(), item.lower())
    session = get_session()
    skills = defaultdict(set)
    noise = count = 0
    try:
        rows = session.query(Job.source, Job.skill_tags, Job.source_url).filter(_sourced()).yield_per(512)
        for source, tags, url in rows:
            if not source_link(url):
                continue
            count += 1
            if not isinstance(tags, list):
                continue
            for tag in tags:
                name = lookup.get(str(tag).strip().lower())
                if name:
                    skills[source.strip().casefold()].add(name)
                else:
                    noise += 1
    finally:
        session.close()
    return [(s, sorted(v)) for s, v in sorted(skills.items())], noise, count


def _report():
    jobs = _load_jobs()
    sources, noise, count = _load_db_source_skills()
    report = full_quality_report(jobs, sources)
    report['scope'] = {'data_mode': 'database', 'postings': count, 'sources': len(sources),
                       'descriptions': len(jobs), 'sample_limit': 50, 'max_bytes': 16000}
    report['data_noise'] = {'filtered_tags': noise, 'note': '未收录在词典或同义词表中的标签，留待复核。'}
    return report


@router.get('/report')
def get_quality_report(summary: bool = False):
    report = _overview.get(_report)
    if summary:
        cross = report['cross_validation']
        pairs = report['plagiarism']
        report = {
            **report, 'cross_validation': {**cross, 'details': {k: v['sources'] for k, v in cross['details'].items()}},
            'plagiarism': {**pairs, 'pairs': pairs['pairs'][:5]},
        }
    return {'success': True, 'data': report}


@router.get('/cross-validate')
def api_cross_validate():
    sources, noise, count = _load_db_source_skills()
    result = cross_validate(sources)
    verified = {k: v for k, v in result.items() if v['verified']}
    unconfirmed = {k: v for k, v in result.items() if not v['verified']}
    return {'success': True, 'data': {
        'total_sources': len(sources), 'postings': count, 'data_mode': 'database',
        'total_unique_skills': len(result), 'noise_filtered': noise,
        'verified_count': len(verified), 'unconfirmed_count': len(unconfirmed),
        'verified': verified, 'unconfirmed': unconfirmed,
    }}


@router.get('/plagiarism')
def api_plagiarism():
    pairs = detect_plagiarism(_load_jobs())
    return {'success': True, 'data': {'total_pairs': len(pairs), 'pairs': pairs}}


@router.get('/inflation')
def api_inflation():
    flagged = detect_inflation(_load_jobs())
    return {'success': True, 'data': {'total_flagged': len(flagged), 'jobs': flagged}}


def _dataset(filename, fields):
    try:
        data = json.loads((Path(TEST_DATA_DIR) / filename).read_text(encoding='utf-8'))
        if not isinstance(data, list) or not data:
            raise ValueError
        seen = set()
        for row in data:
            if not isinstance(row, dict) or type(row.get('id')) not in (str, int):
                raise ValueError
            key = str(row['id']).strip()
            if not key or key in seen:
                raise ValueError
            seen.add(key)
            for name in fields:
                value = row.get(name)
                if name.endswith('skills'):
                    if not isinstance(value, list) or not value or not all(isinstance(x, str) and x.strip() for x in value):
                        raise ValueError
                elif name == 'match_score':
                    if type(value) not in (float, int) or not 0 <= value <= 1:
                        raise ValueError
                elif not isinstance(value, str) or not value.strip():
                    raise ValueError
        return data
    except (OSError, TypeError, ValueError) as exc:
        raise HTTPException(409, '标注集缺失、内容不完整或标识重复，未生成测评结果。') from exc


def _samples(kind):
    if kind == 'resume':
        return _dataset('resumes_test.json', ('category', 'text', 'skills'))
    samples = _dataset('scraped_jds.json', ('title', 'description'))
    gold = {s['id']: s for s in _dataset('standard_answers.json', ('title', 'skills'))}
    if len(gold) != len(samples) or any(gold.get(s['id'], {}).get('title') != s['title'] for s in samples):
        raise HTTPException(409, '岗位与标注未一一对应，未生成测评结果。')
    return [{**s, 'text': s['title'] + '\n' + s['description'], 'skills': gold[s['id']]['skills']} for s in samples]


def _hits(pred, expected):
    """One-to-one skill matching even for overlapping synonym groups."""
    from services.skill_synonyms import is_synonym
    edges = [[i for i, t in enumerate(expected) if is_synonym(s, t)] for s in pred]
    matched = {}

    def connect(index, visited):
        for i in edges[index]:
            if i in visited:
                continue
            visited.add(i)
            if i not in matched or connect(matched[i], visited):
                matched[i] = index
                return True
        return False

    return sum(connect(i, set()) for i in range(len(edges)))


def _measure(kind, sample, use_ai):
    from services.resume_parser import extract_jd_skills, parse_resume
    if kind == 'jd':
        result = extract_jd_skills(sample['text'], use_ai=use_ai)
        meta = {'title': sample['title']}
    else:
        with TemporaryDirectory(prefix='xt-skill-') as folder:
            path = Path(folder) / 'sample.txt'
            path.write_text(sample['text'], encoding='utf-8')
            parsed = parse_resume(str(path), use_ai=use_ai)
        result = parsed['data'] if parsed.get('success') else {'method': 'failed'}
        meta = {'category': sample['category']}
    pred = result.get('skills') or []
    if not isinstance(pred, list) or not all(isinstance(s, str) for s in pred):
        pred = []
        result = {'method': 'failed'}
    gold = sample['skills']
    hits = _hits(pred, gold)
    precision = hits / max(len(pred), 1)
    recall = hits / len(gold)
    return {
        'id': sample['id'], **meta, 'method': result.get('method', 'failed'),
        'precision': precision, 'recall': recall, 'f1': 2 * hits / (len(pred) + len(gold)),
        'extracted': pred, 'expected': gold,
        'literal_labels': sum(skill.casefold() in sample['text'].casefold() for skill in gold),
    }


def _metrics(kind, rows, requested_ai=False):
    n = len(rows)
    means = {k: sum(r[k] for r in rows) / n for k in ('precision', 'recall', 'f1')}
    methods = Counter(r['method'] for r in rows)
    return {
        'total_samples': n, 'methods': methods, 'requested_ai': requested_ai,
        'label_count': sum(len(r['expected']) for r in rows),
        'literal_labels': sum(r['literal_labels'] for r in rows),
        **{'avg_' + k: round(v, 3) for k, v in means.items()},
        'accuracy': round(100 * means['precision'], 1), 'pass': means['precision'] >= 0.9,
        'metric': 'precision', 'note': '逐份测评后取平均。召回率以全部标注技能为分母，含原文中未直接写出的标签。',
        'details': rows if kind == 'jd' else rows[:3],
    }


@router.get('/accuracy-test')
def run_accuracy_test():
    return {'success': True, 'data': _metrics('jd', [_measure('jd', row, False) for row in _samples('jd')])}


@router.get('/resume-test')
def run_resume_test():
    return {'success': True, 'data': _metrics('resume', [_measure('resume', row, False) for row in _samples('resume')])}


# At most one serial evaluation per worker. A disconnected client stops further submissions.
_model_run = Lock()


@router.post('/model-test/{kind}')
async def model_test(kind: str, request: Request, confirmed: bool = False):
    from services.llm import is_global_enabled, is_mock_mode
    if kind not in ('jd', 'resume') or not confirmed:
        raise HTTPException(400, '请先确认测评类型与模型用量。')
    if not await run_in_threadpool(is_global_enabled) or await run_in_threadpool(is_mock_mode):
        raise HTTPException(409, '模型尚未开启，仍可运行本地测评。')
    samples = await run_in_threadpool(_samples, kind)

    def line(**fields):
        return json.dumps(fields, ensure_ascii=False) + '\n'

    async def events():
        if not _model_run.acquire(blocking=False):
            yield line(error='当前已有模型测评，请稍后重试。')
            return
        rows = []
        fallback = 0
        try:
            yield line(done=0, total=len(samples))
            for sample in samples:
                if await request.is_disconnected():
                    return
                row = await run_in_threadpool(_measure, kind, sample, True)
                rows.append(row)
                fallback = 0 if row['method'] in ('deepseek', 'llm+rule') else fallback + 1
                if fallback >= 3:
                    yield line(error='连续三份样本未获得有效模型结果，已停止。请检查模型配置后重试。')
                    return
                yield line(done=len(rows), total=len(samples))
            yield line(data=_metrics(kind, rows, requested_ai=True))
        except Exception:
            yield line(error='测评中断，未生成完整结果。')
        finally:
            _model_run.release()

    return StreamingResponse(events(), media_type='application/x-ndjson',
                             headers={'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store'})


@router.get('/match-test')
def run_match_test():
    pairs = _dataset('match_pairs.json', ('jd_title', 'resume_skills', 'jd_skills', 'match_score'))
    from services.skill_synonyms import is_synonym

    def calc_match(resume_skills, jd_skills):
        r_set = [s.lower() for s in resume_skills]
        j_set = [s.lower() for s in jd_skills]
        overlap = [s for s in j_set if any(is_synonym(s, r) for r in r_set)]
        skill_score = len(overlap) / max(len(j_set), 1)
        coverage = len(set(s for s in r_set if any(is_synonym(s, j) for j in j_set))) / max(len(r_set), 1)
        final = round(skill_score * 0.6 + coverage * 0.4, 3)
        missing = [s for s in j_set if not any(is_synonym(s, r) for r in r_set)]
        extra = [s for s in r_set if not any(is_synonym(s, j) for j in j_set)]
        return {'score': final, 'matched': overlap, 'missing': missing, 'extra': extra}

    errors = []
    details = []
    for pair in pairs:
        result = calc_match(pair['resume_skills'], pair['jd_skills'])
        expected = pair['match_score']
        error = round(abs(result['score'] - expected), 12)
        details.append({
            'id': pair['id'],
            'resume_skills': pair['resume_skills'],
            'jd_title': pair['jd_title'],
            'jd_skills': pair['jd_skills'],
            'expected': expected,
            'system_score': result['score'],
            'error': round(error, 3),
            'matched': result['matched'],
            'missing': result['missing'],
        })
        errors.append(error)

    avg_error = sum(errors) / max(len(errors), 1)
    correct = sum(1 for e in errors if e < 0.1)
    accuracy = round(correct / max(len(errors), 1) * 100, 1)

    return {
        'success': True,
        'data': {
            'total_pairs': len(pairs),
            'avg_error': round(avg_error, 3),
            'correct_count': correct,
            'accuracy': accuracy,
            'pass': correct / len(pairs) >= 0.9,
            'metric': 'skill_overlap_error_below_0.1',
            'details': details[:5],
        }
    }
