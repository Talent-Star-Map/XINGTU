"""求职者端 AI 简历中心接口

功能分组:
    /api/resume-center/generate       — AI 生成简历（LLM 路由层）
    /api/resume-center/optimize       — AI 优化某个区块
    /api/resume-center                — 我的简历列表/创建
    /api/resume-center/{resume_id}    — 简历详情/保存/删除
    /api/resume-center/templates      — 可用模板列表
    /api/resume-center/share          — 生成分享 token
    /api/resume-center/share/{token}  — 公开分享页数据（免登录）
    /api/resume-center/{id}/export    — 导出简历 (pdf/html/docx/txt/json)
    /api/resume-center/print/{token}  — Playwright 打印用的公开数据端点

鉴权:
    resume_id 相关操作需求职者 token（?token= 注入）
    分享/打印公开接口免登录
"""

import asyncio
import json
import os
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timedelta
from typing import Literal
from uuid import uuid4
from urllib.parse import quote

from auth_guard import request_token
from fastapi import APIRouter, Query, HTTPException, UploadFile, File, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field

from database import (
    get_session, verify_token,
    Resume, ResumeSection, ResumeShare, ResumeTemplate, CrawledJob,
)
from sqlalchemy import func
from services.resume_gen import build_resume_from_profile, optimize_section
from services.resume_profile import ORIGIN_KEY, collect_profile, profile_preview, public_content
from services.resume_import import build_sections, build_title
from services import print_token
from time_util import fmt as _fmt_time

router = APIRouter(prefix='/api/resume-center', tags=['resume-center'])


def _get_user_id(token: str | None) -> int:
    """校验求职者 token，返回 user_id；缺 token 与 token 失效都返回 401"""
    if not token:
        raise HTTPException(401, '未登录或缺少 token')
    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))
    if payload.get('role') != 'jobseeker':
        raise HTTPException(403, '需要求职者身份')
    return payload['user_id']


def _err(code: str, message: str):
    return {'success': False, 'error': {'code': code, 'message': message}}


def _resume_to_dict(session, r: Resume, *, visible_only=False) -> dict:
    """简历 ORM → 前端字典（含区块）"""
    sections = session.query(ResumeSection).filter(ResumeSection.resume_id == r.id).order_by(ResumeSection.sort_order).all()
    # updated_at 优先(SQLAlchemy onupdate=func.now() 自动维护),缺失/为空时回退 created_at,
    # 给前端的默认名派生做"最近一次填写保存日期"依据(2026-09-05 简历工作台重命名功能)
    ts = r.updated_at or r.created_at
    return {
        'id': r.id,
        'title': r.title,
        'template_key': r.template_key,
        'language': r.language,
        # 库里 created_at 是 UTC（MySQL 服务器时区），必须转北京时间再给前端
        'created_at': _fmt_time(r.created_at),
        'updated_at': _fmt_time(ts),
        'sections': [{
            'id': s.id,
            'section_type': s.section_type,
            'title': s.title,
            'content': public_content(s.content),
            'sort_order': s.sort_order,
            'visible': s.visible,
        } for s in sections if not visible_only or s.visible],
    }


def _commit_resume(session, resume: Resume) -> dict:
    """在同一事务中读回所有区块，避免组装结果失败后仍留下副本。"""
    session.flush()
    data = _resume_to_dict(session, resume)
    session.commit()
    return data


# ════════════════════════════════════════════════════════════════════
# AI 生成 / 优化
# ════════════════════════════════════════════════════════════════════
class GenerateReq(BaseModel):
    job_title: str = Field(..., description='目标岗位')
    years_of_experience: int | None = Field(None, ge=0, le=80, description='累计工作年限，未知时留空')
    introduction: str = Field('', max_length=1500, description='只补充到本份简历的经历原文')
    include_years: bool = True
    source_resume_id: int | None = Field(None, ge=0, description='预览时的简历来源，0 代表仅使用账号资料')
    selected_skills: list[str] | None = Field(None, description='本次技能栏的完整选择，空列表表示清空')
    skills: list[str] = Field([], description='补充技能（会与账号资料里的技能合并）')
    industry: str = Field('', description='行业')
    experience: str = Field('', description='已废弃：内容一律取自账号资料与已有简历')
    language: str = Field('zh', description='语言 zh/en')
    template_key: str = Field('classic', description='模板 key')
    # 是否让模型润色措辞：用户自主选择，关闭则直接使用资料原文
    polish: bool = Field(True, description='AI 润色（只改措辞，不改事实）')


@router.get('/generate-context')
def generate_context(token: str = Depends(request_token)):
    """生成前预览：会用到哪些资料、还缺什么

    弹窗用它告诉用户「这份简历是从你的资料来的」，而不是一句 AI 凭空写。
    """
    user_id = _get_user_id(token)
    session = get_session()
    try:
        profile = collect_profile(session, user_id, for_generation=True, include_learning=False)
        return {'success': True, 'data': profile_preview(profile)}
    finally:
        session.close()


@router.post('/generate')
def resume_generate(req: GenerateReq, token: str = Depends(request_token)):
    """根据账号资料 + 已有简历生成简历并保存

    事实层由服务端从库里取，模型只在 polish=True 时改写措辞；
    模型不可用/输出不合规时会自动回退到未润色版本，不会因为润色失败而报错。
    """
    user_id = _get_user_id(token)
    session = get_session()
    try:
        profile = collect_profile(session, user_id, for_generation=True, include_learning=False)
    finally:
        session.close()

    if req.source_resume_id is not None and req.source_resume_id != (profile['source_resume']['id'] or 0):
        return _err('SOURCE_CHANGED', '可用的简历资料已变化，请刷新资料后重新确认。')
    req.job_title = req.job_title.strip()
    if not req.job_title or len(req.job_title) > 120:
        return _err('INVALID_TARGET', '请填写不超过 120 个字的目标岗位。')
    if req.introduction.strip():
        profile['basic']['bio'] = '。'.join(p.strip().rstrip('。') for p in
            (profile['basic'].get('bio') or '', req.introduction) if p.strip())
    if not req.include_years:
        profile['basic']['years'] = None
        req.years_of_experience = None
    if req.selected_skills is not None:
        profile['skills'] = list(dict.fromkeys(s.strip() for s in req.selected_skills if s.strip()))
    if not (profile['skills'] or (req.selected_skills is None and any(s.strip() for s in req.skills)) or profile['education']
            or profile['work'] or profile['projects'] or profile['basic'].get('bio')):
        return _err('NEED_MATERIAL', '先添加一项技能、教育或项目经历，也可以导入已有简历。')
    result = build_resume_from_profile(profile, {
        'job_title': req.job_title,
        'years_of_experience': req.years_of_experience,
        'skills': [] if req.selected_skills is not None else req.skills,
        'prioritize_projects': True,
        'industry': req.industry,
        'language': req.language,
    }, polish=req.polish)
    if not result['success']:
        return _err('GENERATE_ERROR', result['error'])

    payload = result['data']
    resume_data = payload['resume']
    label = ('AI润色' if payload['polished'] else '资料生成') if req.language != 'en' else 'Resume'
    title = f"{req.job_title or '简历'} - {label}"

    session = get_session()
    try:
        r = Resume(user_id=user_id, title=title, template_key=req.template_key, language=req.language)
        session.add(r); session.flush()
        for i, (stype, stitle) in enumerate([
            ('personal_info', '个人信息'), ('summary', '个人简介'),
            ('work_experience', '工作经历'), ('education', '教育背景'),
            ('skills', '技能特长'), ('projects', '项目经历'),
        ]):
            if stype in resume_data and resume_data[stype]:
                session.add(ResumeSection(
                    resume_id=r.id, section_type=stype, title=stitle,
                    content={**resume_data[stype], ORIGIN_KEY: True} if i == 0 else resume_data[stype], sort_order=i,
                ))
        response = {
            'success': True,
            'message': '已根据你的资料生成简历' if payload['polished'] else '已根据你的资料生成简历（未润色）',
            'source': payload['source'],
            'polished': payload['polished'],
            'profile_meta': payload['profile_meta'],
            'warnings': payload['warnings'],
        }
        response['data'] = _commit_resume(session, r)
        return response
    except Exception:
        session.rollback()
        return _err('SAVE_ERROR', '保存失败，请检查连接后重试。')
    finally:
        session.close()


class OptimizeReq(BaseModel):
    section_type: str = Field(..., description='区块类型')
    content: dict = Field(..., description='区块内容')
    instruction: str = Field('优化措辞', description='优化要求')
    language: str = Field('zh', description='语言')


@router.post('/optimize')
def resume_optimize(req: OptimizeReq, token: str = Depends(request_token)):
    """AI 优化某个区块"""
    _get_user_id(token)  # 仅校验登录
    result = optimize_section(req.section_type, req.content, req.instruction, req.language)
    if not result['success']:
        return _err('OPTIMIZE_ERROR', result['error'])
    return {'success': True, 'data': {'content': result['data']['content']},
            'message': '优化完成', 'source': result['data']['source']}


# ════════════════════════════════════════════════════════════════════
# 简历 CRUD
# ════════════════════════════════════════════════════════════════════
@router.get('/list')
def resume_list(brief: int = Query(0, description='1=只返回 id/标题/时间，不带区块明细'),
                token: str = Depends(request_token)):
    """我的简历列表

    brief=1 给「只想拿最新一份 id / 显示份数」的调用方（如个人主页）用：
    不带 sections，也跳过逐份查区块的 N+1 查询，12 份简历从几百 KB 降到几 KB。
    """
    user_id = _get_user_id(token)
    session = get_session()
    try:
        rows = session.query(Resume).filter(Resume.user_id == user_id).order_by(Resume.id.desc()).all()
        if brief:
            data = [{
                'id': r.id,
                'title': r.title,
                'template_key': r.template_key,
                'language': r.language,
                'created_at': _fmt_time(r.created_at),
                'updated_at': _fmt_time(r.updated_at or r.created_at),
            } for r in rows]
        else:
            data = [_resume_to_dict(session, r) for r in rows]
        return {'success': True, 'data': data, 'message': 'ok'}
    except Exception as e:
        return _err('QUERY_ERROR', f'查询简历失败: {e}')
    finally:
        session.close()


class CreateReq(BaseModel):
    title: str = Field('未命名简历', description='简历标题')
    template_key: str = Field('classic', description='模板 key')


# ─── 新建空简历时自动创建的默认区块 ─────────────────────────────────────────────
# 与前端 types/resume.ts 中的 PersonalInfoContent 等保持一致(空值即可)
_DEFAULT_SECTION_CONTENT: dict[str, dict] = {
    'personal_info': {
        'fullName': '', 'jobTitle': '', 'age': '', 'gender': '', 'politicalStatus': '',
        'ethnicity': '', 'hometown': '', 'maritalStatus': '', 'yearsOfExperience': '',
        'educationLevel': '', 'email': '', 'phone': '', 'wechat': '', 'location': '',
        'website': '', 'linkedin': '', 'github': '',
    },
    'summary': {'text': ''},
    'education': {'items': []},
    'skills': {'categories': []},
    'projects': {'items': []},
}

# 默认简历区块顺序(用户点"新建"时插入这些,与前端 RESUME_MODULE_TYPES 严格对齐,
# 但工作经历用户可自由从 0 增删,所以不放默认里)
_DEFAULT_RESUME_SECTIONS: list[tuple[str, str]] = [
    ('personal_info', '个人信息'),
    ('summary', '个人简介'),
    ('education', '教育背景'),
    ('skills', '技能特长'),
    ('projects', '项目经历'),
]


@router.post('')
def resume_create(req: CreateReq, token: str = Depends(request_token)):
    """新建空简历 — 同时插入 5 个默认区块(个人信息/简介/教育/技能/项目)"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = Resume(user_id=user_id, title=req.title, template_key=req.template_key)
        session.add(r); session.flush()
        # 自动创建默认区块,让简历编辑器侧栏"简历模块"列表非空
        for i, (stype, stitle) in enumerate(_DEFAULT_RESUME_SECTIONS):
            session.add(ResumeSection(
                resume_id=r.id, section_type=stype, title=stitle,
                content=_DEFAULT_SECTION_CONTENT.get(stype, {}),
                sort_order=i, visible=1,
            ))
        return {'success': True, 'data': _commit_resume(session, r), 'message': '简历已创建,已初始化 5 个默认模块'}
    except Exception as e:
        session.rollback()
        return _err('CREATE_ERROR', '没有创建成功，请稍后重试。')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
# 导入旧简历（pdf/docx/doc/txt）→ 可编辑简历
# ════════════════════════════════════════════════════════════════════
_IMPORT_DIR = os.path.join(os.path.dirname(__file__), '..', 'uploads', 'resumes')
os.makedirs(_IMPORT_DIR, exist_ok=True)
_IMPORT_EXTS = {'pdf', 'docx', 'doc', 'txt', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'}
_IMPORT_MAX_BYTES = 12 * 1024 * 1024


@router.post('/import')
def resume_import(
    file: UploadFile = File(..., description='旧简历文件：pdf/docx/doc/txt'),
    token: str = Depends(request_token),
    template_key: str = Query('classic'),
    use_ai: bool = False,
):
    """导入为独立的可编辑版本。同步解析和 OCR 由 FastAPI 在线程池执行。"""
    user_id = _get_user_id(token)
    filename = file.filename or ''
    ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    if ext not in _IMPORT_EXTS:
        raise HTTPException(400, '仅支持 pdf / docx / doc / txt / 图片(png jpg webp bmp tif)')

    content = file.file.read(_IMPORT_MAX_BYTES + 1)
    if not content:
        raise HTTPException(400, '文件内容为空')
    if len(content) > _IMPORT_MAX_BYTES:
        raise HTTPException(400, '文件不能超过 12MB')

    from services.resume_attachments import remember_filename
    from services.resume_parser import parse_resume

    try:
        # 暂存只用于本次解析。格式错误时不产生可见附件，也不更新匹配缓存。
        with TemporaryDirectory(prefix='xingtu-import-') as temp:
            input_path = Path(temp) / f'source.{ext}'
            input_path.write_bytes(content)
            parsed = parse_resume(str(input_path), use_ai=use_ai, include_source=True)
        if not parsed.get('success'):
            return _err('PARSE_ERROR', '没有读到可用文字。请换一份可复制文字的 PDF、Word 或 TXT 文件。')
        data = parsed.get('data') or {}
        sections = build_sections(data, source_text=parsed.get('source_text', ''))
    except Exception:
        return _err('PARSE_ERROR', '暂时无法读取这份文件。请确认文件可打开，或另存为 PDF 后重试。')

    quality = data.get('quality') or {}
    warnings: list[str] = []
    types = {s['section_type'] for s in sections}
    if len(types) <= 2 and not any(data.get(k) for k in (
        'name', 'email', 'phone', 'target_position', 'bio', 'experience'
    )):
        return _err('PARSE_ERROR', '没有识别出简历内容。请换一份清晰的简历，或从个人资料起草。')
    if 'skills' not in types:
        warnings.append('没有识别到技能，建议手动补充后再做匹配分析')
    if 'work_experience' not in types and 'projects' not in types:
        warnings.append('没有识别到工作或项目经历')
    if use_ai and data.get('method') == 'rule_based':
        warnings.append('AI 辅助识别暂不可用，已用基础识别完成导入。')

    session = get_session()
    try:
        r = Resume(
            user_id=user_id,
            title=build_title(data)[:200],
            template_key=template_key or 'classic',
            language='zh',
        )
        session.add(r)
        session.flush()
        for sec in sections:
            session.add(ResumeSection(
                resume_id=r.id,
                section_type=sec['section_type'],
                title=sec['title'],
                content=sec['content'],
                sort_order=sec['sort_order'],
                visible=1,
            ))
        payload = _commit_resume(session, r)
    except Exception:
        session.rollback()
        return _err('IMPORT_ERROR', '保存失败，请稍后重试。')
    finally:
        session.close()

    # 只在提交成功后写入个人附件和匹配缓存。原件存储问题不能引导用户重复创建版本。
    try:
        path = Path(_IMPORT_DIR) / f'{user_id}_import_{uuid4().hex}.{ext}'
        path.write_bytes(content)
        remember_filename(path, filename)
        Path(str(path) + '.json').write_text(json.dumps({
            **data, 'filename': filename, 'parsed_at': datetime.now().isoformat(),
            'source': 'resume-center-import',
        }, ensure_ascii=False), encoding='utf-8')
    except OSError:
        warnings.append('可编辑版本已保存，匹配时可能需要重新上传原件。')

    payload['import_meta'] = {
        'method': data.get('method', ''),
        'extract_via': data.get('extract_via', ''),
        'filename': filename,
        'confidence_avg': quality.get('confidence_avg', 0),
        'verified_count': quality.get('verified_count', 0),
        'unconfirmed_count': quality.get('unconfirmed_count', 0),
        'section_types': [s['section_type'] for s in sections],
        'warnings': warnings,
    }
    return {'success': True, 'data': payload, 'message': '导入完成，请核对内容后保存'}


# ════════════════════════════════════════════════════════════════════
# 复制简历
# ════════════════════════════════════════════════════════════════════
@router.post('/{resume_id}/duplicate')
def resume_duplicate(resume_id: int, token: str = Depends(request_token)):
    """复制一份简历（含全部区块），标题加「副本」后缀"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        src = session.query(Resume).filter(
            Resume.id == resume_id, Resume.user_id == user_id,
        ).first()
        if not src:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')

        title = f'{src.title or "未命名简历"} - 副本'
        copy = Resume(
            user_id=user_id, title=title[:200],
            template_key=src.template_key, language=src.language,
        )
        session.add(copy)
        session.flush()

        for sec in session.query(ResumeSection).filter(
            ResumeSection.resume_id == resume_id,
        ).order_by(ResumeSection.sort_order).all():
            session.add(ResumeSection(
                resume_id=copy.id,
                section_type=sec.section_type,
                title=sec.title,
                content=json.loads(json.dumps(sec.content, ensure_ascii=False)) if sec.content else sec.content,
                sort_order=sec.sort_order,
                visible=sec.visible,
            ))
        return {'success': True, 'data': _commit_resume(session, copy), 'message': '已复制'}
    except Exception:
        session.rollback()
        return _err('DUPLICATE_ERROR', '复制失败，请稍后重试。')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
# 简历 ↔ 岗位匹配分析（复用人岗匹配引擎，不另写算法）
# ════════════════════════════════════════════════════════════════════
class ResumeAnalyzeReq(BaseModel):
    job_id: int = Field(..., description='目标岗位 id（jobs 表）')
    salary_min: int = Field(0, description='期望月薪下限（元），0=不填按中性分')
    salary_max: int = Field(0, description='期望月薪上限（元）')


def _flatten_resume_skills(sections: dict[str, dict]) -> list[str]:
    """技能区块的 categories 摊平成技能列表。

    技能区块为空时退回工作/项目里填的技术栈——用户常常只在这两处写了技术名词，
    直接判 0 分会误伤。
    """
    skills: list[str] = []
    for cat in (sections.get('skills') or {}).get('categories', []) or []:
        for s in cat.get('skills', []) or []:
            name = str(s).strip()
            if name and name not in skills:
                skills.append(name)
    if skills:
        return skills
    for key in ('work_experience', 'projects'):
        for item in (sections.get(key) or {}).get('items', []) or []:
            for t in item.get('technologies', []) or []:
                name = str(t).strip()
                if name and name not in skills:
                    skills.append(name)
    return skills


def _skill_popularity_map() -> dict[str, float]:
    """只查 skill_tags 一列算技能热度，绕开 load_all_jobs()

    load_all_jobs() 会把全表 ORM 对象逐条转成字典（3500+ 岗位实测 17 秒），
    而评分里每条缺失技能都要查一次热度。直接用它会把单个岗位的分析拖到分钟级，
    交互式弹窗等不起。这里只取一列，几百毫秒。
    """
    from services.skill_synonyms import normalize_preprocess

    session = get_session()
    try:
        rows = session.query(CrawledJob.skill_tags).filter(CrawledJob.data_type == 1).all()
    finally:
        session.close()

    counts: dict[str, int] = {}
    for (tags,) in rows:
        for tag in (tags or []):
            key = normalize_preprocess(str(tag))
            if key:
                counts[key] = counts.get(key, 0) + 1
    total = max(len(rows), 1)
    return {k: round(v / total, 3) for k, v in counts.items()}


@router.post('/{resume_id}/analyze')
def resume_analyze(resume_id: int, req: ResumeAnalyzeReq, token: str = Depends(request_token)):
    """用这份简历去比对一个岗位，返回五维评分 + 命中/缺失技能 + 改进建议

    评分直接调 `compute_match_score`，与求职端诊断、企业端批量匹配同一套权重，
    这里不做任何二次加权，避免同一个岗位在不同页面算出两个分。
    """
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(
            Resume.id == resume_id, Resume.user_id == user_id,
        ).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')
        rows = session.query(ResumeSection).filter(
            ResumeSection.resume_id == resume_id,
        ).order_by(ResumeSection.sort_order).all()
        content_by_type = {s.section_type: public_content(s.content or {}) for s in rows if s.visible}
    finally:
        session.close()

    from routers.jobs import load_job_by_id
    from services.match_analyzer import compute_match_score, extract_profile_features, _parse_experience

    job = load_job_by_id(req.job_id)
    if not job:
        return _err('JOB_NOT_FOUND', f'岗位不存在: id={req.job_id}')

    skills = _flatten_resume_skills(content_by_type)
    if not skills:
        return _err('NO_SKILLS', '这份简历还没有技能内容，先补充技能区块再做匹配分析')

    personal = content_by_type.get('personal_info') or {}
    profile = extract_profile_features(skills, 'skill_list')
    profile['raw_source'] = 'resume_center'
    profile['education'] = str(personal.get('educationLevel') or '')
    profile['target_city'] = str(personal.get('targetCity') or personal.get('city') or '')
    profile['salary_min'] = max(0, int(req.salary_min or 0))
    profile['salary_max'] = max(0, int(req.salary_max or 0))
    years_text = str(personal.get('yearsOfExperience') or '').strip()
    if years_text:
        years = _parse_experience(years_text)
        if years is not None:
            profile['experience_years'] = years

    # 传预计算的热度表 + 空岗位池：避免 compute_match_score 内部回源全表
    result = compute_match_score(profile, job, {}, _skill_popularity_map(), [])
    return {
        'success': True,
        'data': {
            'analysis': result,
            'job': {
                'id': job.get('id'),
                'title': job.get('title', ''),
                'company': job.get('company', ''),
                'location': job.get('location', ''),
                'salary': job.get('salary', ''),
                'education': job.get('education', ''),
                'experience': job.get('experience', ''),
                'skills': job.get('skills', [])[:12],
            },
            'profile_echo': {
                'skill_count': len(skills),
                'skills': skills[:20],
                'education': profile['education'],
                'experience_years': profile.get('experience_years'),
                'salary_min': profile['salary_min'],
                'salary_max': profile['salary_max'],
                'location': str(personal.get('location') or ''),
            },
        },
        'message': 'ok',
    }


@router.get('/{resume_id}')
def resume_detail(resume_id: int, token: str = Depends(request_token)):
    """简历详情"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')
        return {'success': True, 'data': _resume_to_dict(session, r), 'message': 'ok'}
    except Exception as e:
        return _err('QUERY_ERROR', f'查询简历失败: {e}')
    finally:
        session.close()


class SaveSectionsReq(BaseModel):
    sections: list[dict] | None = Field(None, description='仅修改标题时省略，避免覆盖正文')
    template_key: str = Field('', description='可选，更新模板')
    title: str = Field('', description='可选，更新标题')
    language: Literal['zh', 'en'] | None = None


@router.put('/{resume_id}')
def resume_save(resume_id: int, req: SaveSectionsReq, token: str = Depends(request_token)):
    """保存简历（更新区块 + 可选模板/标题）"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')
        if req.template_key:
            r.template_key = req.template_key
        if req.title:
            r.title = req.title
        if req.language:
            r.language = req.language
        # 仅修改区块内容时也要更新工作台上的最近编辑时间。
        r.updated_at = func.now()
        if req.sections is not None:
            # A rename must not write back a stale copy of another tab's edits.
            old = session.query(ResumeSection).filter(ResumeSection.resume_id == resume_id)
            generated = any(isinstance(row.content, dict) and row.content.get(ORIGIN_KEY) for row in old)
            old.delete(synchronize_session=False)
            for i, sec in enumerate(req.sections):
                content = public_content(sec.get('content'))
                if generated and isinstance(content, dict):
                    content = {**content, ORIGIN_KEY: True}
                    generated = False
                session.add(ResumeSection(
                    resume_id=resume_id,
                    section_type=sec.get('section_type', ''),
                    title=sec.get('title', ''),
                    content=content,
                    sort_order=sec.get('sort_order', i),
                    visible=sec.get('visible', 1),
                ))
        return {'success': True, 'data': _commit_resume(session, r), 'message': '简历已保存'}
    except Exception as e:
        session.rollback()
        return _err('SAVE_ERROR', '保存失败，请检查连接后重试。')
    finally:
        session.close()


@router.delete('/{resume_id}')
def resume_delete(resume_id: int, token: str = Depends(request_token)):
    """删除简历"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')
        session.query(ResumeSection).filter(ResumeSection.resume_id == resume_id).delete()
        session.query(ResumeShare).filter(ResumeShare.resume_id == resume_id).delete()
        session.delete(r); session.commit()
        return {'success': True, 'data': {'id': resume_id}, 'message': '简历已删除'}
    except Exception as e:
        session.rollback()
        return _err('DELETE_ERROR', f'删除简历失败: {e}')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
# 模板列表
# ════════════════════════════════════════════════════════════════════
@router.get('/templates/list')
def template_list():
    """可用模板列表（上架的）"""
    session = get_session()
    try:
        rows = session.query(ResumeTemplate).filter(ResumeTemplate.is_active == 1).order_by(ResumeTemplate.sort_order, ResumeTemplate.id).all()
        return {
            'success': True,
            'data': [{
                'id': t.id, 'name': t.name, 'template_key': t.template_key,
                'category': t.category, 'thumbnail': t.thumbnail,
            } for t in rows],
            'message': 'ok',
        }
    except Exception as e:
        return _err('QUERY_ERROR', f'查询模板失败: {e}')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
# 分享
# ════════════════════════════════════════════════════════════════════
class ShareReq(BaseModel):
    expire_days: int = Field(0, ge=0, le=365, description='有效期天数，0=永久')


@router.post('/share/{resume_id}')
def resume_share(resume_id: int, token: str = Depends(request_token), req: ShareReq | None = None):
    """生成或复用分享 token

    同一份简历已有有效链接时直接返回原链接，避免用户每点一次分享就多出一条
    永不失效的记录。有效期只在新生成时生效（改有效期＝撤销重建）。
    """
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')

        now = datetime.utcnow()
        existing = (
            session.query(ResumeShare)
            .filter(ResumeShare.resume_id == resume_id)
            .order_by(ResumeShare.id.desc())
            .all()
        )
        for s in existing:
            if s.expire_at is None or s.expire_at > now:
                return {
                    'success': True,
                    'data': {
                        'token': s.token,
                        'visit_count': s.visit_count or 0,
                        'expire_at': _fmt_time(s.expire_at),
                        'reused': True,
                    },
                    'message': '分享链接已存在',
                }

        token_str = uuid4().hex[:16]
        days = int(req.expire_days) if req else 0
        share = ResumeShare(
            resume_id=resume_id,
            token=token_str,
            expire_at=(now + timedelta(days=days)) if days > 0 else None,
        )
        session.add(share)
        session.commit()
        return {
            'success': True,
            'data': {
                'token': token_str,
                'visit_count': 0,
                'expire_at': _fmt_time(share.expire_at),
                'reused': False,
            },
            'message': '分享链接已生成',
        }
    except Exception as e:
        session.rollback()
        return _err('SHARE_ERROR', f'生成分享链接失败: {e}')
    finally:
        session.close()


@router.get('/share-info/{resume_id}')
def resume_share_info(resume_id: int, token: str = Depends(request_token)):
    """查询某份简历的分享状态（链接、访问次数、有效期）"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')
        share = (
            session.query(ResumeShare)
            .filter(ResumeShare.resume_id == resume_id)
            .order_by(ResumeShare.id.desc())
            .first()
        )
        if not share:
            return {'success': True, 'data': {'exists': False}, 'message': 'ok'}
        expired = bool(share.expire_at and share.expire_at <= datetime.utcnow())
        return {
            'success': True,
            'data': {
                'exists': not expired,
                'expired': expired,
                'token': share.token,
                'visit_count': share.visit_count or 0,
                'expire_at': _fmt_time(share.expire_at),
                'created_at': _fmt_time(share.created_at),
            },
            'message': 'ok',
        }
    finally:
        session.close()


@router.delete('/share/{resume_id}')
def resume_share_revoke(resume_id: int, token: str = Depends(request_token)):
    """撤销分享（删除该简历的全部分享链接）"""
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            return _err('NOT_FOUND', f'简历不存在: id={resume_id}')
        n = session.query(ResumeShare).filter(ResumeShare.resume_id == resume_id).delete()
        session.commit()
        return {'success': True, 'data': {'revoked': n}, 'message': '分享已撤销'}
    except Exception as e:
        session.rollback()
        return _err('SHARE_ERROR', f'撤销失败: {e}')
    finally:
        session.close()


@router.get('/share/{share_token}')
def resume_share_page(share_token: str):
    """公开分享页数据（免登录）"""
    session = get_session()
    try:
        share = session.query(ResumeShare).filter(ResumeShare.token == share_token).first()
        if not share:
            return _err('NOT_FOUND', '分享链接不存在或已失效')
        if share.expire_at and share.expire_at <= datetime.utcnow():
            return _err('EXPIRED', '分享链接已过期，请联系简历所有者重新生成')
        r = session.query(Resume).filter(Resume.id == share.resume_id).first()
        if not r:
            return _err('NOT_FOUND', '简历不存在')
        share.visit_count = (share.visit_count or 0) + 1
        session.commit()
        return {'success': True, 'data': _resume_to_dict(session, r, visible_only=True), 'message': 'ok'}
    except Exception as e:
        return _err('QUERY_ERROR', f'读取分享失败: {e}')
    finally:
        session.close()


# ════════════════════════════════════════════════════════════════════
# 导出 (PDF / HTML / DOCX / TXT / JSON)
# ════════════════════════════════════════════════════════════════════

# 公开端点供 Playwright 抓取简历数据 — 路径在 /export/{id} 之前注册,避免被 :resume_id 吞掉
@router.get('/print/{token}', include_in_schema=False)
def resume_print_data(token: str):
    """Playwright 渲染 PDF/HTML 时调用的公开端点,一次性 token"""
    entry = print_token.consume(token)
    if not entry:
        raise HTTPException(404, '打印链接无效或已过期')
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == entry['resume_id']).first()
        if not r:
            raise HTTPException(404, '简历不存在或已被删除')
        return {'success': True, 'data': _resume_to_dict(session, r, visible_only=True), 'message': 'ok'}
    finally:
        session.close()


def _download_header(filename: str) -> str:
    """ASCII response header with the original Unicode filename in RFC 5987 form."""
    extension = filename.rsplit('.', 1)[-1]
    return 'attachment; filename="resume.' + extension + '"; filename*=UTF-8\'\'' + quote(filename, safe='')


@router.post('/{resume_id}/export')
async def resume_export(
    resume_id: int,
    format: Literal['pdf', 'html', 'docx', 'txt', 'json'] = Query(...),
    fit_one_page: bool = Query(False, description='PDF 强制一页装下'),
    token: str = Depends(request_token),
):
    """导出简历为 5 种格式之一

    - pdf/html: 通过 Playwright 渲染前端 /print/{token} 路由
    - docx/txt/json: 服务端直接生成,无需浏览器
    """
    user_id = _get_user_id(token)
    session = get_session()
    try:
        r = session.query(Resume).filter(Resume.id == resume_id, Resume.user_id == user_id).first()
        if not r:
            raise HTTPException(404, '简历不存在或无权访问')
        resume_data = _resume_to_dict(session, r, visible_only=True)

        ts = int(time.time())
        safe_title = (r.title or 'resume').replace('/', '_').replace('\\', '_').strip() or 'resume'
        filename_base = f"{safe_title}-{ts}"

        # ── JSON / TXT / DOCX: 服务端直接生成,无需 Playwright ──────
        if format == 'json':
            payload = json.dumps(resume_data, ensure_ascii=False, indent=2).encode('utf-8')
            return Response(
                content=payload,
                media_type='application/json',
                headers={'Content-Disposition': _download_header(f'{filename_base}.json')},
            )

        if format == 'txt':
            from services.txt_export import build_txt
            payload = build_txt(resume_data)
            return Response(
                content=payload,
                media_type='text/plain; charset=utf-8',
                headers={'Content-Disposition': _download_header(f'{filename_base}.txt')},
            )

        if format == 'docx':
            from services.docx_export import build_docx
            payload = build_docx(resume_data)
            return Response(
                content=payload,
                media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                headers={'Content-Disposition': _download_header(f'{filename_base}.docx')},
            )

        # ── PDF / HTML: Playwright 渲染 ──────────────────────────────
        # 生成一次性 print_token,Playwright 用它抓取公开 /print/{token}
        # Release the DB connection before Chromium opens the print route.
        session.close()
        ptok = print_token.create(resume_id=resume_id, user_id=user_id, ttl_seconds=300)
        frontend_base = os.environ.get('FRONTEND_BASE_URL', 'http://127.0.0.1:5173').rstrip('/')
        print_url = f"{frontend_base}/print/{ptok}"

        from services.resume_export import render_pdf, render_html

        if format == 'html':
            html_bytes = await render_html(print_url)
            return Response(
                content=html_bytes,
                media_type='text/html; charset=utf-8',
                headers={'Content-Disposition': _download_header(f'{filename_base}.html')},
            )

        # pdf
        pdf_bytes = await render_pdf(print_url, fit_one_page=fit_one_page)
        return Response(
            content=pdf_bytes,
            media_type='application/pdf',
            headers={'Content-Disposition': _download_header(f'{filename_base}.pdf')},
        )
    except HTTPException:
        raise
    except Exception as e:
        msg = str(e) or '导出失败'
        if 'No Chrome' in msg or 'Chromium' in msg or 'chrome' in msg.lower():
            raise HTTPException(503, '排版服务暂不可用，可以先导出 Word。') from None
        if isinstance(e, asyncio.TimeoutError) or 'timeout' in msg.lower() or 'TimeoutError' in msg:
            raise HTTPException(504, '排版时间过长，请重试或先导出 Word。') from None
        raise HTTPException(500, '简历已保留，请稍后重试或换一种格式。') from None
    finally:
        session.close()
