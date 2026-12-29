"""原始简历附件：归属校验、历史元数据及本机 Word/PDF 预览。"""
from collections import OrderedDict
from concurrent.futures import Future
import json
import mimetypes
from pathlib import Path
import subprocess
import tempfile
from threading import Lock, Timer

from fastapi import HTTPException

EXTENSIONS = {'pdf', 'doc', 'docx', 'txt', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'}


def owned_path(root: str, uid: int, filename: str) -> Path:
    if (not filename or '/' in filename or '\\' in filename
            or not filename.startswith(f'{uid}_')):
        raise HTTPException(403, '无权访问该附件')
    base = Path(root).resolve()
    path = base / filename
    if path.suffix.lower().lstrip('.') not in EXTENSIONS:
        raise HTTPException(400, '不支持的附件类型')
    if path.is_symlink() or path.resolve().parent != base:
        raise HTTPException(403, '无权访问该附件')
    if not path.is_file():
        raise HTTPException(404, '原附件不存在，可能已删除或未同步到当前后端')
    return path


def cached_data(path: Path) -> dict:
    try:
        data = json.loads(Path(str(path) + '.json').read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def remember_filename(path: Path, original_filename: str) -> None:
    """独立保存上传名称，不依赖可重建/可覆盖的解析缓存。"""
    name = Path(str(original_filename or path.name).replace('\\', '/')).name
    record = Path(str(path) + '.metadata')
    temporary = Path(str(record) + '.tmp')
    temporary.write_text(json.dumps({'original_filename': name}, ensure_ascii=False), encoding='utf-8')
    temporary.replace(record)


def save_extraction(path: Path, original: str, result: dict) -> dict:
    """Publish only complete, successful parses. A late response cannot restore a deleted attachment."""
    from datetime import datetime
    if not path.is_file():
        raise HTTPException(404, '附件已删除')
    data = result.get('data') or {}
    if result.get('success') and data:
        cache = Path(str(path) + '.json')
        from uuid import uuid4
        tmp = path.with_name(f'.{uuid4().hex}.tmp')
        try:
            tmp.write_text(json.dumps({**data, 'filename': original, 'parsed_at': datetime.now().isoformat()},
                                      ensure_ascii=False), encoding='utf-8')
            tmp.replace(cache)
            if not path.is_file():
                cache.unlink(missing_ok=True)
                raise HTTPException(404, '附件已删除')
        finally:
            tmp.unlink(missing_ok=True)
    try:
        return {**result, 'data': {**data, 'attachment': metadata(path, data if result.get('success') else None)}}
    except FileNotFoundError:
        raise HTTPException(404, '附件已删除') from None


def metadata(path: Path, data: dict | None = None, *, brief: bool = False) -> dict:
    from datetime import datetime
    try:
        original = json.loads(Path(str(path) + '.metadata').read_text(encoding='utf-8')).get('original_filename')
    except (OSError, ValueError, AttributeError):
        original = None
    if data is None and (not brief or not original):
        data = cached_data(path)
    stat = path.stat()
    return {
        'path': path.name, 'filename': Path(str(original or data.get('filename') or path.name).replace('\\', '/')).name,
        'date': datetime.fromtimestamp(stat.st_mtime).strftime('%Y-%m-%d %H:%M'),
        'size': stat.st_size, 'extension': path.suffix[1:].lower(),
        'content_type': mimetypes.guess_type(path.name)[0] or 'application/octet-stream',
        'parsed_available': bool(data) if data is not None else Path(str(path) + '.json').is_file(),
    }


def word_pdf(path: Path) -> bytes:
    from services.doc_convert import _find_soffice
    executable = _find_soffice()
    if not executable:
        raise HTTPException(503, 'Word预览服务暂不可用，请下载原附件查看')
    with tempfile.TemporaryDirectory(prefix='xingtu-attachment-') as folder:
        # 独立配置目录避免并发转换相互抢占；附件只在当前后端转换。
        profile = (Path(folder) / 'profile').as_uri()
        try:
            subprocess.run([
                executable, f'-env:UserInstallation={profile}', '--headless', '--norestore',
                '--convert-to', 'pdf:writer_pdf_Export', '--outdir', folder, str(path.resolve()),
            ], check=True, timeout=60, capture_output=True)
            output = Path(folder) / (path.stem + '.pdf')
            content = output.read_bytes()
            if not content.startswith(b'%PDF-'):
                raise ValueError('invalid PDF')
            return content
        except (subprocess.SubprocessError, OSError, ValueError):
            raise HTTPException(422, '该Word附件无法预览，请下载原文件查看') from None


# Each request has already passed owned_path. Share the expensive conversion,
# never a public URL or a logged-in user's authorization. Bound live conversions
# and the number, size and lifetime of private in-memory results per worker.
_previews: OrderedDict[tuple, tuple[bytes, Timer]] = OrderedDict()
_converting: dict[tuple, Future[bytes]] = {}
_preview_lock = Lock()


def discard_preview(path: Path) -> None:
    with _preview_lock:
        for key in list(_previews):
            if key[0] == path:
                _previews.pop(key)[1].cancel()


def _identity(path: Path):
    try:
        stat = path.stat()
    except FileNotFoundError:
        raise HTTPException(404, '附件已删除') from None
    return path, stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def word_preview(path: Path) -> bytes:
    with _preview_lock:
        key = _identity(path)
        if key in _previews:
            return _previews[key][0]
        pending = _converting.get(key)
        if pending is None:
            if len(_converting) >= 2:
                raise HTTPException(503, '正在转换其他文档，请稍后重试或下载原件。')
            future = _converting[key] = Future()
    if pending is not None:
        return pending.result()
    try:
        content = word_pdf(path)
        with _preview_lock:
            if _identity(path) != key:
                raise HTTPException(409, '文件已更新，请重新打开附件')
            if len(content) <= 2 * 1024 * 1024:
                while len(_previews) >= 8:
                    _previews.popitem(last=False)[1][1].cancel()

                def expire():
                    with _preview_lock:
                        _previews.pop(key, None)

                timer = Timer(90, expire)
                timer.daemon = True
                timer.start()
                _previews[key] = content, timer
        future.set_result(content)
        return content
    except BaseException as exc:
        future.set_exception(exc)
        raise
    finally:
        with _preview_lock:
            _converting.pop(key, None)


def pdf_page(source, number: int) -> tuple[bytes, int]:
    """只渲染当前页，兼容没有原生 PDF 插件的浏览器。"""
    from io import BytesIO
    from services.resume_ocr import PDF_RENDER_LOCK
    import pypdfium2
    try:
        with PDF_RENDER_LOCK, pypdfium2.PdfDocument(source) as document:
            total = len(document)
            if number > total:
                raise HTTPException(400, '预览页码超出范围')
            page = document[number - 1]
            try:
                bitmap = page.render(scale=min(1.5, 1600 / max(1, page.get_width()), 3200 / max(1, page.get_height())))
                try:
                    output = BytesIO()
                    bitmap.to_pil().save(output, format='PNG')
                    return output.getvalue(), total
                finally:
                    bitmap.close()
            finally:
                page.close()
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(422, '附件无法预览，可能已加密或损坏，请下载原文件查看') from None
