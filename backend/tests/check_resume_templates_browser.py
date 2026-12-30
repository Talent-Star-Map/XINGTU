"""Validate the normal print route in every shipped template. No external requests."""
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


TEMPLATES = Path(__file__).resolve().parents[2] / 'frontend/src/components/resume/preview/templates'
LINK = 'https://example.org/portfolio?view=1&lang=zh'
LONG_LINK = 'https://example.org/' + 'a' * 530
PUBLIC = ['https://example.org/' + 'a' * 165 + '/' + label for label in ['project', 'cert', 'repository', 'website', 'git', 'profile']]
PRIVATE = 'https://test:private-draft@example.org'


def document(template, anonymous):
    sections = []

    def add(kind, title, content, visible=1):
        i = len(sections)
        sections.append(dict(id=i + 1, sort_order=i, section_type=kind, title=title,
                             content=content, visible=visible))

    add('personal_info', '个人信息', dict(fullName='李小溪', email='e' * 109 + '@example.org',
                                        website=PUBLIC[3], github=PUBLIC[4], linkedin=PUBLIC[5]), int(not anonymous))
    add('summary', '简介', dict(text='📚 **课程项目** ' + 'B' * 185))
    add('education', '教育背景', dict(items=[dict(id='s', institution='星云学院', location='开封', startDate='2020-01')]))
    add('work_experience', '工作经历', dict(items=[
        dict(id='w', company='山川科技', position='数据研发', location='郑州', startDate='2023-05', current=anonymous)]))
    add('projects', '项目经历', dict(items=[dict(id='p1', name='创作工具', url=PUBLIC[0], endDate='2024-11'),
                                         dict(id='p2', name='北斗计划', url=PRIVATE, startDate='2023-07')]))
    add('certifications', '证书', dict(items=[dict(id='c', name='等级证书', url=PUBLIC[1])]))
    add('github', '开源仓库', dict(items=[dict(id='r', name='仓库', repoUrl=PUBLIC[2], stars=1563)]))
    add('skills', '技能', dict(categories=[dict(id='t', name='技术工具', skills=['Python'])]))
    add('custom', '社团', dict(items=[dict(id='a', title='校园宣传', date='2019-08')]))
    add('qr_codes', '作品集', dict(items=[dict(id='a', label='主页', url=LINK),
                                      dict(id='b', label='长链接', url=LONG_LINK),
                                      dict(id='c', label='草稿', url='https://user:example@example.org')]))
    add('qr_codes', '私密作品', dict(items=[dict(id='d', label='私密', url='https://private.example.org')]), 0)
    return dict(id=1, title='演示简历', language='en' if anonymous else 'zh', template_key=template,
                sections=sections)


TEXT_OVERFLOW = """root => {
    const page = root.getBoundingClientRect()
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const range = new Range()
    while (texts.nextNode()) {
      const node = texts.currentNode
      if (!node.textContent.trim() || node.parentElement.closest('svg')) continue
      range.selectNodeContents(node)
      for (const box of range.getClientRects())
        if (box.left < page.left - 2 || box.right > page.right + 2) return node.textContent.slice(0, 32)
    }
}"""


def check(browser, origin, templates, anonymous):
    page = browser.new_page(viewport={'width': 924, 'height': 1200}, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(5000)
    if anonymous:
        page.add_init_script("localStorage.xingtu_theme='dark'")

    def route(request):
        url = urlsplit(request.request.url)
        if url.netloc != urlsplit(origin).netloc:
            return request.abort()
        if url.path.startswith('/api/resume-center/print/'):
            return request.fulfill(json={'success': True, 'data': document(url.path.split('/')[-1], anonymous)})
        if url.path.startswith('/api/'):
            return request.abort()
        return request.continue_()

    page.route('**/*', route)
    try:
        for key in templates:
            page.goto(origin + '/print/' + key, wait_until='domcontentloaded')
            sheet = page.locator('.resume-paper').first
            sheet.wait_for()
            page.evaluate('document.fonts.ready')
            text = sheet.inner_text().lower()
            assert not errors, (key, errors)
            for word in ('课程项目', '📚', '2020-01', '2023-05', '2024-11', '2023-07', '山川科技',
                         '开封', '郑州', '技术工具', '2019-08'):
                assert word in text, (key, word)
            for word in ('至今', 'your name', '草稿', '私密', 'user:example', 'private-draft', '\ufffd', '**'):
                assert word not in text, (key, word)
            assert ('李小溪' in text) != anonymous and ('@example.org' in text) != anonymous, key
            assert text.count('present') == int(anonymous), key
            assert sheet.locator('.portfolio-link svg').count() == 1, key
            assert sheet.locator('.portfolio-link a').evaluate_all(
                'links=>links.map(a=>a.getAttribute("href"))') == [LINK, LONG_LINK], key
            links = sheet.locator('a').evaluate_all('links=>links.map(a=>a.getAttribute("href"))')
            for index, url in enumerate(PUBLIC):
                count = int(index < 3 or not anonymous)
                assert text.count(url) == links.count(url) == count, (key, url, links)
            outside = sheet.evaluate(TEXT_OVERFLOW)
            assert not outside, (key, outside)
    finally:
        page.close()


if __name__ == '__main__':
    base = os.getenv('EDITOR_TEST_ORIGIN', 'http://127.0.0.1:5173').rstrip('/')
    assert urlsplit(base).hostname in ('localhost', '127.0.0.1', '::1')
    keys = sorted(path.stem for path in TEMPLATES.glob('*.tsx'))
    assert keys
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for hidden in (False, True):
            check(chrome, base, keys, hidden)
            print(f'{len(keys)} templates passed, anonymous={hidden}')
        chrome.close()
