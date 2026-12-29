"""认证路由 — 注册/登录/简历 CRUD/管理员登录

@owner: 佳豪（求职端"我的"+企业端企业信息+幻觉防控）
"""
import asyncio
import os
from auth_guard import request_token
from fastapi import APIRouter, HTTPException, Query, UploadFile, File, Depends
from fastapi.responses import FileResponse, JSONResponse, Response
from services.resume_attachments import owned_path, cached_data, metadata, remember_filename, word_pdf, pdf_page, EXTENSIONS
from pathlib import Path
from pydantic import BaseModel
from database import create_user, get_user_by_login, create_token, verify_token, get_session, get_user_model_by_role, Jobseeker, Enterprise, VerifyCode
from services.enterprise_verification import current_verification, verification_data
import bcrypt, secrets, re, smtplib, uuid
from email.mime.text import MIMEText

router = APIRouter(prefix='/api/auth', tags=['auth'])

SMTP_HOST = 'smtp.qq.com'; SMTP_PORT = 465; SMTP_USER = '3757913901@qq.com'; SMTP_PASS = os.getenv('SMTP_PASSWORD', '')

def _require_jobseeker(token: str | None) -> dict:
    """简历相关接口只允许求职者访问（企业/管理员 token 不共用同一 id 空间）"""
    if not token:
        raise HTTPException(401, '未登录或缺少 token')
    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))
    if payload.get('role') != 'jobseeker':
        raise HTTPException(403, '需要求职者身份')
    return payload


class RegisterReq(BaseModel):
    account: str; password: str; code: str; role: str = 'jobseeker'; username: str = ''
class LoginReq(BaseModel):
    account: str; password: str; role: str = ''
class SendCodeReq(BaseModel):
    account: str
class ProfileUpdate(BaseModel):
    real_name: str = ''; phone: str = ''; gender: str = ''; age: int | None = None
    education: str = ''; school: str = ''; city: str = ''; target_city: str = ''
    expected_salary: str = ''; target_position: str = ''; experience: str = ''; skills: str = ''; bio: str = ''
    avatar: str = ''; projects: str = ''
    company_name: str = ''; industry: str = ''; company_size: str = ''
    company_desc: str = ''; company_website: str = ''; company_logo: str = ''; company_benefits: str = ''

def send_email(to, code):
    body = f'''<div style="max-width:560px;margin:0 auto;padding:32px;font-family:sans-serif;background:#fff;border-radius:16px"><div style="text-align:center;margin-bottom:24px"><span style="font-size:28px;font-weight:800;background:linear-gradient(135deg,#0052D9,#5B21B6);-webkit-background-clip:text;color:transparent">✦ 星图</span></div><p style="font-size:14px;color:#434654">您好！<br>您的验证码为：</p><div style="text-align:center;margin:24px 0"><span style="display:inline-block;font-size:36px;font-weight:800;letter-spacing:8px;padding:12px 32px;background:#f0f4ff;border-radius:12px;color:#0052D9">{code}</span></div><p style="font-size:12px;color:#8a8fa0">星图 · 岗位能力图谱系统</p></div>'''
    msg = MIMEText(body, 'html', 'utf-8')
    msg['Subject'] = f'星图验证码：{code}'; msg['From'] = SMTP_USER; msg['To'] = to
    with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=10) as s: s.login(SMTP_USER, SMTP_PASS); s.send_message(msg)

@router.post('/send-code')
def send_code(req: SendCodeReq):
    if '@' not in req.account: raise HTTPException(400, '目前仅支持邮箱注册')
    code = ''.join(secrets.choice('0123456789') for _ in range(6))
    session = get_session()
    try:
        session.query(VerifyCode).filter(VerifyCode.target == req.account).delete()
        session.add(VerifyCode(target=req.account, code=code))
        session.flush()
        send_email(req.account, code)
        session.commit()
    except Exception:
        session.rollback()
        return JSONResponse(status_code=503, content={
            'success': False, 'message': '验证码发送失败，请稍后重试',
        })
    finally:
        session.close()
    return {'success': True, 'message': '验证码已发送到邮箱'}

@router.post('/register')
def register(req: RegisterReq):
    if not req.account or '@' not in req.account: raise HTTPException(400, '请输入有效的邮箱')
    if len(req.password) < 8: raise HTTPException(400, '密码至少8位')
    if not re.search(r'[a-z]', req.password): raise HTTPException(400, '密码需包含小写字母')
    if not re.search(r'[A-Z]', req.password): raise HTTPException(400, '密码需包含大写字母')
    if not re.search(r'\d', req.password): raise HTTPException(400, '密码需包含数字')
    session = get_session()
    vc = session.query(VerifyCode).filter(VerifyCode.target == req.account).order_by(VerifyCode.id.desc()).first()
    session.close()
    if not vc or vc.code != req.code: raise HTTPException(400, '验证码错误')
    try:
        create_user(email=req.account, phone=None, password=req.password, role=req.role, username=req.username)
    except ValueError as e: raise HTTPException(400, str(e))
    return {'success': True, 'message': '注册成功，请登录'}

@router.post('/login')
def login(req: LoginReq):
    user = get_user_by_login(req.account)
    if not user: raise HTTPException(400, '账号未注册')
    if not bcrypt.checkpw(req.password.encode(), user['password'].encode()): raise HTTPException(400, '密码错误')
    if req.role and user['role'] != req.role:
        raise HTTPException(400, f'该账号不是{ "求职者" if req.role == "jobseeker" else "企业" }账户，请切换入口登录')
    token = create_token(user['id'], user['role'])
    return {'success': True, 'data': {k: v for k, v in user.items() if k != 'password'} | {'token': token}}

# ─── 管理员登录 — 仅校验邮箱+密码，无验证码、无注册流程 ──────────────────────
class AdminLoginReq(BaseModel):
    account: str; password: str

@router.post('/admin/login')
def admin_login(req: AdminLoginReq):
    """管理员登录入口：仅允许 admins 表中的账号登录"""
    user = get_user_by_login(req.account)
    # 必须命中管理员账号，否则拒绝（防止求职者/企业账号通过此接口登录管理员端）
    if not user or user['role'] != 'admin':
        raise HTTPException(400, '管理员账号不存在或账号类型错误')
    if not bcrypt.checkpw(req.password.encode(), user['password'].encode()):
        raise HTTPException(400, '密码错误')
    token = create_token(user['id'], 'admin')
    return {'success': True, 'data': {k: v for k, v in user.items() if k != 'password'} | {'token': token}}

@router.get('/profile')
def get_profile(token: str = Depends(request_token)):
    try: payload = verify_token(token)
    except ValueError as e: raise HTTPException(401, str(e))
    session = get_session()
    Model = get_user_model_by_role(payload['role'])
    user = session.query(Model).filter(Model.id == payload['user_id']).first()
    try:
        if not user: raise HTTPException(404, '用户不存在')
        record = current_verification(session, user) if payload['role'] == 'enterprise' else None
        verification = verification_data(record)
    finally:
        session.close()
    fields = ['id','email','phone','username','role','avatar','real_name','gender','age','education','school','city','target_city','expected_salary','target_position','experience','skills','bio','projects','company_name','industry','company_size','company_desc','company_website','company_logo','company_benefits','verified']
    data = {}
    for f in fields:
        val = getattr(user, f, None)
        data[f] = val if val is not None else ''
    data['role'] = payload['role']
    if payload['role'] == 'enterprise':
        data['verified'] = int(verification['status'] == 'approved')
        data['verification'] = verification
    return {'success': True, 'data': data}

@router.put('/profile')
def update_profile(req: ProfileUpdate, token: str = Depends(request_token)):
    try: payload = verify_token(token)
    except ValueError as e: raise HTTPException(401, str(e))
    session = get_session()
    Model = get_user_model_by_role(payload['role'])
    user = session.query(Model).filter(Model.id == payload['user_id']).with_for_update().first()
    if not user:
        session.close()
        raise HTTPException(404, '用户不存在')
    common = {'phone', 'city', 'avatar'}
    seeker_fields = {'real_name', 'gender', 'age', 'education', 'school', 'target_city',
                     'expected_salary', 'target_position', 'experience', 'skills', 'bio', 'projects'}
    enterprise_fields = {'company_name', 'industry', 'company_size', 'company_desc',
                         'company_website', 'company_logo', 'company_benefits'}
    allowed = common | (seeker_fields if payload['role'] == 'jobseeker' else
                        enterprise_fields if payload['role'] == 'enterprise' else set())
    # The public profile endpoint only updates self-reported fields.
    changes = req.model_dump(exclude_unset=True)
    if payload['role'] == 'enterprise' and 'company_name' in changes and changes['company_name'] != user.company_name:
        record = current_verification(session, user)
        if record:
            record.status = 'revoked'
    for k, v in changes.items():
        if k in allowed and hasattr(user, k):
            setattr(user, k, v)
    session.commit(); session.close()
    return {'success': True, 'message': '保存成功'}

import os

UPLOAD_DIR = os.path.join(os.path.dirname(__file__), '..', 'uploads')
os.makedirs(os.path.join(UPLOAD_DIR, 'avatars'), exist_ok=True)
os.makedirs(os.path.join(UPLOAD_DIR, 'resumes'), exist_ok=True)

@router.post('/avatar')
def upload_avatar(file: UploadFile = File(...), token: str = Depends(request_token)):
    from io import BytesIO
    from PIL import Image, ImageOps

    try:
        payload = verify_token(token)
    except ValueError as e:
        raise HTTPException(401, str(e))
    limit = 5 * 1024 * 1024
    raw = file.file.read(limit + 1)
    if len(raw) > limit:
        raise HTTPException(413, '请选择不超过 5 MB 的图片')
    # Store a bounded, single-frame image. Never publish the original file or GPS metadata.
    try:
        with Image.open(BytesIO(raw), formats=['JPEG', 'PNG', 'WEBP']) as src:
            if src.width * src.height > 16000000:
                raise HTTPException(413, '图片像素过多，请缩小到 1600 万像素以内')
            src.thumbnail((768, 768), Image.Resampling.LANCZOS)
            image = ImageOps.exif_transpose(src).convert('RGBA' if src.format != 'JPEG' else 'RGB')
            image.info.clear()
            stream = BytesIO()
            ext = 'png' if image.mode == 'RGBA' else 'jpg'
            if ext == 'png':
                image.save(stream, format='PNG')
            else:
                image.save(stream, format='JPEG', quality=90)
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(400, '图片读取失败，请选择完整的 PNG、JPG 或 WebP 图片')
    name = f"{uuid.uuid4().hex}.{ext}"
    url = f'/uploads/avatars/{name}'
    with get_session() as session:
        user = session.get(get_user_model_by_role(payload['role']), payload['user_id'])
        if user is None:
            raise HTTPException(404, '用户不存在')
        with open(os.path.join(UPLOAD_DIR, 'avatars', name), 'xb') as out:
            out.write(stream.getbuffer())
        user.avatar = url
        if payload['role'] == 'enterprise':
            user.company_logo = url
        session.commit()
    return {'success': True, 'data': {'url': url}}

# 文件大小限制（建议 #8 合规）
MAX_FILE_SIZE = {
    'pdf': 10 * 1024 * 1024,   # 10MB（扫描件体积偏大）
    'doc': 10 * 1024 * 1024,   # 10MB
    'docx': 10 * 1024 * 1024,  # 10MB
    'txt': 2 * 1024 * 1024,    # 2MB
    'png': 5 * 1024 * 1024,    # 图片简历
    'jpg': 5 * 1024 * 1024,
    'jpeg': 5 * 1024 * 1024,
    'webp': 5 * 1024 * 1024,
    'bmp': 5 * 1024 * 1024,
    'tif': 5 * 1024 * 1024,
    'tiff': 5 * 1024 * 1024,
}
RESUME_EXTS = set(MAX_FILE_SIZE)

@router.post('/resume-parse')
async def resume_parse(file: UploadFile = File(...), token: str = Depends(request_token)):
    payload = _require_jobseeker(token)
    ext = file.filename.split('.')[-1].lower() if '.' in (file.filename or '') else ''
    if ext not in RESUME_EXTS:
        raise HTTPException(400, '仅支持 pdf / docx / doc / txt / 图片(png jpg webp bmp tif)')

    # 大小校验（建议 #8）
    max_size = MAX_FILE_SIZE[ext]
    content = await file.read(max_size + 1)
    if not content:
        raise HTTPException(400, '简历是空文件，请重新选择')
    if len(content) > max_size:
        raise HTTPException(400, f'文件过大，{ext.upper()} 最大 {max_size // 1024 // 1024}MB')

    name = f"{payload['user_id']}_{uuid.uuid4().hex[:8]}.{ext}"
    path = os.path.join(UPLOAD_DIR, 'resumes', name)
    with open(path, 'wb') as f: f.write(content)
    remember_filename(Path(path), file.filename)

    from services.resume_parser import parse_resume
    import json as _json
    result = await asyncio.to_thread(parse_resume, path)
    cache_path = path + '.json'
    with open(cache_path, 'w', encoding='utf-8') as f:
        _json.dump({**result.get('data', {}), 'filename': file.filename, 'parsed_at': __import__('datetime').datetime.now().isoformat()}, f, ensure_ascii=False)

    result.setdefault('data', {})['attachment'] = metadata(Path(path))

    # Do not log original filenames; they frequently contain contact details.
    print(f'[resume-parse] type={ext} size={len(content)}')
    return result

@router.get('/resume-history')
def resume_history(token: str = Depends(request_token)):
    payload = _require_jobseeker(token)
    uid = payload['user_id']
    import glob as _glob
    import json as _json
    pattern = os.path.join(UPLOAD_DIR, 'resumes', f'{uid}_*')
    files = []
    for f in sorted(_glob.glob(pattern), key=os.path.getmtime, reverse=True):
        if not os.path.isfile(f) or os.path.islink(f) or Path(f).suffix[1:].lower() not in EXTENSIONS: continue
        base = os.path.basename(f)
        info: dict = {'path': base, 'date': '', 'skills': [], 'name': '', 'target_position': '', 'filename': base, 'skill_count': 0}
        try:
            st = os.stat(f)
            info['date'] = __import__('datetime').datetime.fromtimestamp(st.st_mtime).strftime('%Y-%m-%d %H:%M')
        except Exception: pass
        cache = f + '.json'
        if os.path.exists(cache):
            try:
                with open(cache, 'r', encoding='utf-8') as cf:
                    c = _json.load(cf)
                info['skills'] = c.get('skills', [])
                info['skill_count'] = len(info['skills'])
                info['name'] = c.get('name', '')
                info['target_position'] = c.get('target_position', '')
                info['filename'] = c.get('filename', base)
            except Exception: pass
        info.update(metadata(Path(f)))
        files.append(info)
    return {'success': True, 'data': files}

@router.post('/resume-reparse')
def resume_reparse(filename: str = Query(...), token: str = Depends(request_token)):
    payload = _require_jobseeker(token)
    uid = payload['user_id']
    path = owned_path(os.path.join(UPLOAD_DIR, 'resumes'), uid, filename)
    original_name = metadata(path)['filename']
    remember_filename(path, original_name)
    from services.resume_parser import parse_resume
    import json as _json
    result = parse_resume(str(path))
    if not result.get('success'):
        return result
    cache_path = str(path) + '.json'
    with open(cache_path, 'w', encoding='utf-8') as f:
        _json.dump({**result.get('data', {}), 'filename': original_name, 'parsed_at': __import__('datetime').datetime.now().isoformat()}, f, ensure_ascii=False)
    result.setdefault('data', {})['attachment'] = metadata(path)
    return result

@router.delete('/resume-delete')
def resume_delete(filename: str = Query(...), token: str = Depends(request_token)):
    payload = _require_jobseeker(token)
    uid = payload['user_id']
    path = str(owned_path(os.path.join(UPLOAD_DIR, 'resumes'), uid, filename))
    deleted = []
    for p in [path, path + '.json', path + '.metadata']:
        if os.path.exists(p):
            os.remove(p)
            deleted.append(os.path.basename(p))
    return {'success': True, 'message': f'已删除 {len(deleted)} 个文件', 'data': deleted}


@router.get('/resume-file')
def resume_file(filename: str = Query(...), preview: bool = Query(False),
                page: int | None = Query(None, ge=1, le=10000), token: str = Depends(request_token)):
    """下载自己上传的简历附件

    以前 /uploads 整目录是 StaticFiles 公开挂载的，知道文件名就能绕过登录下载别人简历。
    现在只暴露 avatars，简历文件必须走这里校验归属。
    """
    payload = _require_jobseeker(token)
    uid = payload['user_id']
    path = owned_path(os.path.join(UPLOAD_DIR, 'resumes'), uid, filename)
    info = metadata(path)
    headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'}
    if preview and info['extension'] in {'doc', 'docx'}:
        content = word_pdf(path)
        if page is not None:
            content, count = pdf_page(content, page)
            headers['X-Page-Count'] = str(count)
            return Response(content, media_type='image/png', headers=headers)
        return Response(content, media_type='application/pdf', headers=headers)
    if preview and info['extension'] == 'pdf' and page is not None:
        content, count = pdf_page(str(path), page)
        headers['X-Page-Count'] = str(count)
        return Response(content, media_type='image/png', headers=headers)
    if preview and info['extension'] in {'tif', 'tiff'}:
        from PIL import Image, ImageSequence
        from io import BytesIO
        output = BytesIO()
        with Image.open(path) as image:
            pages = [frame.convert('RGB') for frame in ImageSequence.Iterator(image)]
            pages[0].save(output, format='PDF', save_all=True, append_images=pages[1:])
        content = output.getvalue()
        if page is not None:
            content, count = pdf_page(content, page)
            headers['X-Page-Count'] = str(count)
            return Response(content, media_type='image/png', headers=headers)
        return Response(content, media_type='application/pdf', headers=headers)
    if preview and info['extension'] == 'txt':
        content = path.read_bytes()
        try:
            body = content.decode('utf-8-sig')
        except UnicodeDecodeError:
            body = content.decode('gb18030', errors='replace')
        return Response(body, media_type='text/plain', headers=headers)
    return FileResponse(path, filename=info['filename'], media_type=info['content_type'],
                        content_disposition_type='inline' if preview else 'attachment', headers=headers)


@router.get('/resume-detail')
def resume_attachment_detail(filename: str = Query(...), token: str = Depends(request_token)):
    """预览已有解析结果，不调用模型，不改写缓存。原文件存在即可查看附件。"""
    uid = _require_jobseeker(token)['user_id']
    path = owned_path(os.path.join(UPLOAD_DIR, 'resumes'), uid, filename)
    return {'success': True, 'data': {**cached_data(path), 'attachment': metadata(path)}}
