"""Run against a local Vite preview build. No real accounts or API requests."""
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise_inbox(page, width):
    bell = page.get_by_role('button', name='消息', exact=True)
    panel = page.get_by_role('region', name='会话列表')
    grip = page.get_by_role('button', name='调整消息面板大小')
    bell.press('Enter')
    expect(panel).to_be_visible()
    if width < 640:
        expect(grip).to_have_count(0)
        assert panel.evaluate('e => e.getAnimations().length === 0')
    else:
        def size():
            box = panel.bounding_box()
            return round(box['width']), round(box['height'])

        expect(grip).to_be_visible()
        grip.press('ArrowLeft')
        grip.press('ArrowUp')
        assert size() == (384, 496), size()
        grip.press('Enter')
        assert size() == (360, 520)
        for cancel in (True, False):
            grip.hover()
            page.mouse.down()
            rect = grip.bounding_box()
            page.mouse.move(rect['x'] + rect['width'] / 2 - 240,
                            rect['y'] + rect['height'] / 2 + 100, steps=8)
            page.wait_for_function("document.querySelector('.xt-inbox').offsetWidth >= 595")
            if cancel:
                page.keyboard.press('Escape')
            page.mouse.up()
            expect(panel).to_be_visible()
            if cancel:
                assert size() == (360, 520), size()
        assert size() == (600, 620), size()
        for w, h in [(768, 510), (641, 450), (375, 812), (1440, 800)]:
            page.set_viewport_size({'width':w, 'height':h})
            assert panel.evaluate("""e => {
                const box = e.getBoundingClientRect()
                return box.left >= 4 && box.right < innerWidth && box.bottom < innerHeight
            }""")
        assert size() == (600, 620)
        grip.click()
        assert size() == (360, 520)
    assert bell.evaluate("""async el => {
        const previous = document.querySelector('.xt-inbox')
        el.click()
        await new Promise(requestAnimationFrame)
        return !previous.isConnected || previous.inert
    }""")
    bell.click()
    expect(panel).to_be_visible()
    page.keyboard.press('Escape')
    expect(bell).to_be_focused()
    expect(panel).to_have_count(0)


def exercise(browser, width):
    origin = os.getenv('ROUTE_TEST_ORIGIN', 'http://127.0.0.1:4173').rstrip('/')
    assert urlsplit(origin).hostname in ('localhost', '127.0.0.1')
    p = browser.new_page(viewport={'width': width, 'height': 812}, has_touch=width < 500,
                         reduced_motion='reduce' if width < 500 else 'no-preference')
    p.set_default_timeout(5000)
    errors, parked, jobs = [], [], []
    p.on('pageerror', lambda e: errors.append(str(e)))

    def respond(route):
        url = urlsplit(route.request.url)
        if url.netloc != urlsplit(origin).netloc:
            return route.abort()
        if not url.path.startswith('/api/'):
            return route.continue_()
        data = []
        if url.path == '/api/jobseeker/conversations':
            data = {'conversations': [], 'page': 1, 'size': 30, 'total': 0, 'unread_total': 0}
        if url.path == '/api/jobs':
            jobs.append(url.path)
            data = [{'id': 29, 'title': '数据平台开发', 'company': '测试单位', 'skills': ['SQL']}]
        route.fulfill(json={'success': True, 'data': data, 'total': len(data), 'profile': {'skills': ['SQL']}})

    p.route('**/*', respond)
    p.route(origin + '/assets/JobMatch-*.js', lambda r: parked.append(r))
    p.route(origin + '/assets/Trend-*.js', lambda r: r.abort())
    p.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1})
    """)
    p.goto(origin + '/#/dashboard')
    main = p.locator('main')
    expect(main.locator('h2').first).to_be_visible()
    exercise_inbox(p, width)
    p.evaluate("location.hash='/match'")
    expect(main.get_by_text('正在打开页面…')).to_be_visible()
    assert len(parked) == 1
    p.evaluate("location.hash='/resume-center'")
    title = main.get_by_role('heading', name='简历工作台')
    expect(title).to_be_visible()
    with p.expect_request_finished(lambda r: r.url == parked[0].request.url):
        parked[0].continue_()
    p.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))")
    expect(title).to_be_visible()
    assert not jobs
    p.go_back()
    row = main.locator('.xt-vacancy').filter(has_text='数据平台开发')
    expect(row).to_be_visible()
    assert len(jobs) == 1
    p.evaluate("location.hash='/trend'")
    expect(main.get_by_role('alert')).to_contain_text('这个页面暂时无法打开')
    p.go_back()
    expect(row).to_be_visible()
    expect(main.get_by_role('alert')).to_have_count(0)
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for viewport in (320, 1440):
            exercise(chrome, viewport)
        chrome.close()
