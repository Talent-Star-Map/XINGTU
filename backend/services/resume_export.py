"""简历导出 — Playwright 引擎 + Fit-One-Page

负责把前端 /print/{token} 路由渲染成 PDF/HTML 二进制。
复用 51 套 React 模板(frontend/src/components/resume/preview/templates/)— 后端
无需重写 HTML,只负责驱动浏览器。

关键设计:
- 浏览器探测:Windows Chrome/Edge / Linux chromium-browser / playwright 自带
- Fit-One-Page:4 阶段缩放,移植自 JadeAI src/lib/pdf/generate-pdf.ts
- prevent_nearly_blank_page:仅当溢出 ≤15% 时触发,默认 PDF 路径
- 异步:Playwright Python SDK 走 asyncio,FastAPI async def 配合

参考:
- JadeAI generate-pdf.ts (TypeScript)
- Playwright Python docs https://playwright.dev/python/docs/api/class-page

@owner: XINGTU 团队(AI 简历中心)
"""

import asyncio
import os
import platform
from pathlib import Path
from urllib.parse import urlsplit
from contextlib import asynccontextmanager

from playwright.async_api import async_playwright, Page


# ── A4 尺寸(96 DPI,像素) ─────────────────────────────────────────────────
A4_WIDTH_PX = 794   # 210mm
A4_HEIGHT_PX = 1123  # 297mm


# ── Playwright 启动参数(对齐 JadeAI) ────────────────────────────────────
# --no-sandbox / --disable-setuid-sandbox:容器内需要
# --disable-dev-shm-usage:Docker /dev/shm 太小,Chrome 会崩(issue #85)
# --disable-gpu:headless 不需要 GPU
LAUNCH_ARGS = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--font-render-hinting=none',
    '--disable-features=TranslateUI',
]


# ── 浏览器路径候选(按优先级) ─────────────────────────────────────────────

def _candidate_paths() -> list[str]:
    """按平台返回可能的 Chromium 二进制路径(参考 JadeAI generate-pdf.ts)"""
    paths: list[str] = []

    # 1. 环境变量优先
    env = os.environ.get('CHROMIUM_PATH')
    if env:
        paths.append(env)

    if platform.system() == 'Windows':
        # Windows:Chrome + Edge 常见安装路径
        for env_var in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'):
            base = os.environ.get(env_var)
            if not base:
                continue
            paths.append(f"{base}\\Google\\Chrome\\Application\\chrome.exe")
            paths.append(f"{base}\\Microsoft\\Edge\\Application\\msedge.exe")
    else:
        # Linux + macOS
        paths.extend([
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/snap/bin/chromium',
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        ])

    return paths


# Chromium is the heaviest export path. Allow other web requests and
# non-browser formats through while one PDF or HTML is being rendered.
_print_capacity = asyncio.Semaphore(1)


@asynccontextmanager
async def _print_slot(timeout_ms: int):
    await asyncio.wait_for(_print_capacity.acquire(), timeout=timeout_ms / 1000)
    try:
        yield
    finally:
        _print_capacity.release()


@asynccontextmanager
async def _print_page(url: str, timeout_ms: int, snapshot: dict):
    """Keep the renderer, driver and single-use print request in one lifetime."""
    async with _print_slot(timeout_ms), async_playwright() as pw:
        paths = [path for path in _candidate_paths() if path and Path(path).is_file()]
        for path in dict.fromkeys([*paths, None]):
            try:
                browser = await pw.chromium.launch(executable_path=path, headless=True, args=LAUNCH_ARGS)
                break
            except Exception:
                if path is None:
                    raise RuntimeError('No Chrome/Chromium found') from None
        try:
            page = await browser.new_page(viewport={'width': A4_WIDTH_PX, 'height': A4_HEIGHT_PX},
                                          device_scale_factor=2, reduced_motion='reduce', service_workers='block')
            origin = urlsplit(url)
            print_path = '/api/resume-center/print/' + origin.path.rsplit('/', 1)[-1]

            async def local_only(route):
                target = urlsplit(route.request.url)
                if (target.scheme, target.netloc) != (origin.scheme, origin.netloc):
                    return await route.abort()
                if target.path == print_path and route.request.method == 'GET':
                    return await route.fulfill(json={'success': True, 'data': snapshot},
                                               headers={'Cache-Control':'no-store'})
                if target.path.startswith('/api/'):
                    return await route.abort()
                await route.continue_()

            await page.route('**/*', local_only)
            page.set_default_timeout(timeout_ms)
            await page.goto(url, wait_until='domcontentloaded')
            await page.wait_for_selector('.resume-export, .resume-load-error')
            if await page.locator('.resume-load-error').count():
                raise RuntimeError('Resume layout could not be rendered')
            await page.evaluate("""async () => {
                await document.fonts.ready
                const images = document.querySelectorAll('.resume-export img')
                await Promise.all(Array.from(images, img => img.decode().catch(() => {})))
            }""")
            await _wait_reflow(page)
            yield page
        finally:
            await browser.close()


async def render_pdf(url: str, *, snapshot: dict, fit_one_page: bool = False, timeout_ms: int = 30_000) -> bytes:
    async with _print_page(url, timeout_ms, snapshot) as page:
        await page.emulate_media(media='print')
        if fit_one_page:
            await fit_content_to_one_page(page)
        else:
            await prevent_nearly_blank_page(page)
        return await page.pdf(format='A4', print_background=True, prefer_css_page_size=True,
                              margin={'top': '0', 'right': '0', 'bottom': '0', 'left': '0'})


async def render_html(url: str, *, snapshot: dict, timeout_ms: int = 30_000) -> bytes:
    """A standalone document, with no application scripts or expired print link."""
    async with _print_page(url, timeout_ms, snapshot) as page:
        content = await page.evaluate(r"""() => {
            const doc = document.implementation.createHTMLDocument('个人简历')
            doc.documentElement.lang = document.documentElement.lang || 'zh-CN'
            const charset = doc.createElement('meta')
            charset.setAttribute('charset', 'UTF-8')
            const csp = doc.createElement('meta')
            csp.httpEquiv = 'Content-Security-Policy'
            csp.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'"
            doc.head.prepend(charset, csp)
            for (const sheet of document.styleSheets) {
                let rules
                try { rules = Array.from(sheet.cssRules) } catch { continue }
                const style = doc.createElement('style')
                style.textContent = rules.filter(r => r.type !== CSSRule.IMPORT_RULE).map(r => r.cssText).join('\n')
                doc.head.append(style)
            }
            const resume = document.querySelector('.resume-export').cloneNode(true)
            resume.querySelectorAll('script,iframe,object,embed,link,form').forEach(e => e.remove())
            resume.querySelectorAll('img').forEach(e => { if (!e.src.startsWith('data:')) e.remove() })
            doc.body.append(resume)
            return '<!doctype html>\n' + doc.documentElement.outerHTML
        }""")
        return content.encode('utf-8')


# ── 高度测量 ──────────────────────────────────────────────────────────────

async def _measure_height(page: Page) -> int:
    """document.documentElement.scrollHeight(包含所有内容的高度)"""
    return await page.evaluate('document.documentElement.scrollHeight')


async def _viewport_height(page: Page) -> int:
    return await page.evaluate('window.innerHeight')


# ── Fit-One-Page 算法(移植自 JadeAI generate-pdf.ts::fitContentToOnePage) ─

async def fit_content_to_one_page(page: Page) -> None:
    """强制把内容塞进一页 — 4 阶段迭代缩放

    阶段 1:压缩 section 间距 -2px × 3 次
    阶段 2:压缩行间距(line-height) -0.05 × 2 次
    阶段 3:压缩容器内边距 -4px × 3 次
    阶段 4:整体缩放，最低 0.85

    每个阶段后检查是否已经塞进一页,达到就停止。
    """
    if await _is_single_page(page):
        return
    await page.add_style_tag(content=_SHRINK_BASE_RULES)

    max_section_steps = 3
    max_line_steps = 2
    max_padding_steps = 3

    # 阶段 1: section 间距
    for i in range(max_section_steps):
        delta = 2 * (i + 1)
        await page.evaluate(
            """(delta) => {
                const root = document.querySelector('.resume-export');
                if (!root) return;
                root.style.setProperty('--fit-section-spacing', `-${delta}px`);
                root.querySelectorAll('[data-section]').forEach(el => {
                    el.style.marginBottom = `calc(var(--base-section-spacing, 16px) - ${delta}px)`;
                });
            }""",
            delta,
        )
        await _wait_reflow(page)
        if await _is_single_page(page):
            return

    # 阶段 2: 行间距
    for i in range(max_line_steps):
        delta = 0.05 * (i + 1)
        await page.evaluate(
            """(delta) => {
                const root = document.querySelector('.resume-export');
                if (!root) return;
                root.querySelectorAll('p, li, span, td').forEach(el => {
                    el.style.lineHeight = `calc(var(--base-line-spacing, 1.5) - ${delta})`;
                });
            }""",
            delta,
        )
        await _wait_reflow(page)
        if await _is_single_page(page):
            return

    # 阶段 3: 容器内边距
    for i in range(max_padding_steps):
        delta = 4 * (i + 1)
        await page.evaluate(
            """(delta) => {
                const root = document.querySelector('.resume-export');
                if (!root) return;
                const target = root.querySelector(':scope > div');
                if (target) {
                    target.style.paddingLeft = `calc(var(--base-padding-left, 32px) - ${delta}px)`;
                    target.style.paddingRight = `calc(var(--base-padding-right, 32px) - ${delta}px)`;
                }
            }""",
            delta,
        )
        await _wait_reflow(page)
        if await _is_single_page(page):
            return

    # 超长简历保留自然分页，避免为了页数牺牲可读性。
    await _fit_if_readable(page, 0.85)


async def prevent_nearly_blank_page(page: Page) -> None:
    await _fit_if_readable(page, 0.95)


async def _fit_if_readable(page: Page, minimum: float) -> None:
    height, limit = await _measure_height(page), await _viewport_height(page)
    if height <= limit:
        return
    scale = (limit - 2) / height
    if scale < minimum:
        return
    # CSS zoom changes the layout height used for pagination. Transforms only
    # paint a smaller copy and can leave a blank final page.
    await page.evaluate('''scale => {
        const card = document.querySelector('.resume-export > div')
        if (card) card.style.zoom = String(scale)
    }''', scale)
    await _wait_reflow(page)


# ── helpers ──────────────────────────────────────────────────────────────

async def _is_single_page(page: Page) -> bool:
    """内容高度 ≤ 视口高度(放得进一页)"""
    doc_h = await _measure_height(page)
    win_h = await _viewport_height(page)
    return doc_h <= win_h + 1


async def _wait_reflow(page: Page) -> None:
    """等 CSS 应用后 reflow(双 rAF)"""
    await page.evaluate(
        'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
    )


# 注入的全局样式 — 防止 Puppeteer 把整个 section 推到下一页
# (break-inside:avoid + overflow:hidden 会让 Chrome 视为 monolithic,不碎片化)
_SHRINK_BASE_RULES = """
  .resume-export > div,
  .resume-export [data-section] {
    break-inside: auto !important;
    overflow: visible !important;
  }
  .resume-export h2,
  .resume-export h3 {
    break-after: avoid !important;
  }
"""