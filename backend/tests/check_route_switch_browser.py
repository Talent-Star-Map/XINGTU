"""Run against a local Vite preview build. No real accounts or API requests."""
import os
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise_landing(browser, width):
    origin = os.getenv('ROUTE_TEST_ORIGIN', 'http://127.0.0.1:4173').rstrip('/')
    assert urlsplit(origin).hostname in ('localhost', '127.0.0.1')
    p = browser.new_page(viewport={'width': width, 'height': 610}, has_touch=True,
                         reduced_motion='reduce' if width == 320 else 'no-preference')

    def local_only(route):
        url = urlsplit(route.request.url)
        if url.netloc == urlsplit(origin).netloc and not url.path.startswith('/api/'):
            route.continue_()
        else:
            route.abort()

    p.route('**/*', local_only)
    if width == 320:
        # A direct link must allow input before canvas initialization.
        p.add_init_script("""if (location.search === '?hold-frames') {
            window.requestAnimationFrame = () => 1
        }""")
        p.goto(origin + '/login/enterprise?hold-frames')
        p.wait_for_function("!!document.querySelector('#auth-account')", polling=20)
        assert p.evaluate("""() => {
            const overlay = document.querySelector('.auth-overlay')
            const style = getComputedStyle(overlay)
            return !overlay.inert && style.opacity === '1' && style.pointerEvents === 'auto'
        }""")
    p.goto(origin + '/login/enterprise')
    back = p.locator('.auth-back')
    account = p.locator('#auth-account')
    back.press('Enter')
    expect(p.locator('a[href="/login/enterprise"]')).to_be_focused()
    for role in ('jobseeker', 'admin', 'enterprise'):
        entry = p.locator(f'a[href="/login/{role}"]')
        entry.press('Enter')
        expect(account).to_be_focused()
        p.keyboard.type('typed')
        expect(account).to_have_value('typed')
        if role == 'admin':
            p.go_back()
        else:
            back.press('Enter')
        expect(entry).to_be_focused()
    choice = p.locator('a[href="/login/jobseeker"]')
    if width == 320:
        draws = p.locator('.scroll-area').evaluate("""async area => {
          const next = () => new Promise(requestAnimationFrame)
          await document.fonts.ready
          await next()
          await next()
          const ctx = document.querySelector('canvas.scene').getContext('2d')
          const clear = ctx.clearRect
          let draws = 0
          ctx.clearRect = (...args) => { draws++; clear.apply(ctx, args) }
          for (let step = 0; step < 12; step++) {
            area.scrollTo({top: step * 75, behavior: 'instant'})
            await next()
          }
          await next()
          ctx.clearRect = clear
          return draws
        }""")
        assert draws == 0
    p.locator('.scroll-area').evaluate("e=>e.scrollTo({top:e.scrollHeight,behavior:'instant'})")
    p.locator('.entry-return').press('Enter')
    expect(choice).to_be_focused()
    expect(choice).to_be_in_viewport()
    choice.tap()
    expect(account).to_be_visible()
    expect(account).not_to_be_focused()
    p.close()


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

    listings = {
        29: {'id': 29, 'title': '数据平台开发', 'company': '测试单位', 'skills': ['SQL']},
        30: {'id': 30, 'title': '项目工程师', 'company': '测试单位乙', 'skills': ['Java']},
    }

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
            term = parse_qs(url.query).get('keyword', [''])[0]
            data = [job for job in listings.values() if term in job['title']]
        if url.path in ('/api/jobs/29', '/api/jobs/30'):
            data = listings[int(url.path.split('/')[-1])]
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
    p.unroute(origin + '/assets/JobMatch-*.js')
    search = p.get_by_label('搜索职位、技能或公司')
    order = p.get_by_label('排序方式')
    order.select_option('salary-desc')
    for term in ('数据平台', '项目工程'):
        search.fill(term)
        listing = main.locator('.xt-vacancy').filter(has_text=term)
        expect(listing).to_be_visible()
        listing.get_by_role('heading').get_by_role('button').click()
        expect(main.locator('h1')).to_contain_text(term)
        if term == '数据平台':
            main.get_by_role('button', name='返回岗位列表').click()
            expect(search).to_have_value(term)

    p.go_back()
    expect(search).to_have_value('项目工程')
    p.go_back()
    expect(main.locator('h1')).to_have_text('数据平台开发')
    p.reload()
    expect(main.locator('h1')).to_have_text('数据平台开发')
    p.go_back()
    expect(search).to_have_value('数据平台')
    expect(order).to_have_value('salary-desc')
    expect(row.locator('[data-job-id]')).to_be_focused()
    assert p.evaluate("""() => !/数据平台|项目工程|salary-desc/.test(JSON.stringify(history.state) + location.href)""")
    p.go_forward()
    expect(main.locator('h1')).to_have_text('数据平台开发')
    p.go_forward()
    expect(search).to_have_value('项目工程')
    p.go_forward()
    expect(main.locator('h1')).to_have_text('项目工程师')
    # A missing entry must never fall back to the last job.
    p.go_back()
    expect(search).to_have_value('项目工程')
    p.evaluate("sessionStorage.removeItem('xt:jobseeker:1:jt_visits')")
    p.go_forward()
    expect(main).to_contain_text('记录已过期')
    expect(main).not_to_contain_text('项目工程师')
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for viewport in (320, 1440):
            exercise_landing(chrome, viewport)
            exercise(chrome, viewport)
        chrome.close()
