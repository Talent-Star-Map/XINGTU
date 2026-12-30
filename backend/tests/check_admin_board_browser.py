"""Exercise the admin overview with Playwright and real routes backed by SQLite."""
from collections import Counter
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

os.environ['PYTHON_DOTENV_DISABLED'] = '1'
from test_admin_analytics import OperationsAnalytics, client, db, header


def exercise(browser, width):
    page = browser.new_page(viewport={'width': width, 'height': 812},
                            has_touch=width < 500,
                            color_scheme='dark' if width in (375, 768) else 'light',
                            reduced_motion='reduce' if width in (320, 768) else 'no-preference')
    page.set_default_timeout(5000)
    page.clock.install()
    errors, pending = [], []
    requests = Counter()
    page.on('pageerror', lambda e: errors.append(str(e)))
    state = {'jobs': 'error', 'trend?days=90': 'pending'}

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname not in ('127.0.0.1', 'localhost'):
            return route.abort()
        if not url.path.startswith('/api/'):
            return route.continue_()
        if not url.path.startswith('/api/admin/analytics/'):
            return route.fulfill(json={'success': True, 'data': []})
        kind = url.path.split('/')[-1]
        name = kind + ('?' + url.query if kind == 'trend' else '')
        requests[name] += 1
        action = state.pop(name, '')
        if action == 'pending':
            pending.append(route)
            return
        if action == 'error':
            return route.fulfill(status=503, json={'detail': 'internal_error'})
        response = client.get(url.path + '?' + url.query, headers=header('admin'))
        route.fulfill(status=response.status_code, json=response.json())

    page.route('**/*', respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'admin'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'admin', id:1})
    """)
    page.goto(os.getenv('ADMIN_TEST_ORIGIN', 'http://127.0.0.1:5173').rstrip('/') + '/#/admin/databoard')
    main = page.locator('main')
    button = lambda text: main.get_by_role('button', name=text, exact=True)
    trend = main.get_by_role('slider', name='查看每日新增')
    retry = button('重试')
    expect(retry).to_have_count(1)
    expect(main).not_to_contain_text('internal_error')
    expect(main).not_to_contain_text('已录用')
    expect(trend).to_have_value('29')
    retry.click()
    source = main.get_by_role('article').filter(has_text='数据来源')
    expect(source.locator('li')).to_have_count(8)
    expect(source.locator('li').first).to_contain_text('10%')
    expect(main).to_contain_text('JavaScript')
    assert requests['jobs'] == 2 and requests['overview'] == 1

    # Switch periods, then switch back while the new request is still in flight.
    button('近 90 天').click()
    expect(trend).to_have_count(0)
    expect(main.get_by_text('正在读取每日新增…')).to_be_visible()
    button('近 30 天').click()
    expect(trend).to_have_value('29')
    pending.pop().abort()
    expect(retry).to_have_count(0)
    state['trend?days=90'] = 'error'
    button('近 90 天').click()
    expect(retry).to_be_visible()
    expect(trend).to_have_count(0)
    retry.click()
    expect(trend).to_have_value('89')
    trend.press('Home')
    expect(button('前一天')).to_be_disabled()
    trend.press('ArrowRight')
    expect(trend).to_have_value('1')
    trend.press('End')
    expect(button('后一天')).to_be_disabled()
    button('前一天').click()
    expect(trend).to_have_value('88')
    assert '求职者1人' in trend.get_attribute('aria-valuetext')
    trend.evaluate("n=>n.scrollIntoView({block:'center',behavior:'instant'})")
    box = trend.bounding_box()
    point = (box['x'] + box['width']/2, box['y'] + box['height']/2)
    (page.touchscreen.tap if width < 500 else page.mouse.click)(*point)
    assert abs(int(trend.input_value()) - 45) <= 1
    if width < 500:
        current = trend.input_value()
        scroll = main.evaluate('n => n.scrollTop')
        cdp = page.context.new_cdp_session(page)
        finger = {'x': point[0] + 42, 'y': point[1]}
        cdp.send('Input.dispatchTouchEvent', {'type':'touchStart', 'touchPoints':[finger]})
        for _ in range(10):
            finger['y'] -= 10
            cdp.send('Input.dispatchTouchEvent', {'type':'touchMove', 'touchPoints':[finger]})
        cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd', 'touchPoints':[]})
        page.wait_for_function("s=>document.querySelector('main').scrollTop>s", arg=scroll)
        expect(trend).to_have_value(current)
    assert requests['overview'] == 1 and requests['jobs'] == 2

    state['jobs'] = 'pending'
    button('刷新').click()
    region = main.get_by_role('region', name='采集岗位分布')
    expect(region).to_have_attribute('aria-busy', 'true')
    page.clock.fast_forward(21_000)
    expect(retry).to_be_visible()
    expect(region).to_contain_text('读取超时')
    expect(region).to_contain_text('上次结果')
    expect(source.locator('li')).to_have_count(8)
    pending.pop().abort()
    retry.click()
    expect(region).to_have_attribute('aria-busy', 'false')
    expect(retry).to_have_count(0)
    assert requests['overview'] == 2 and requests['jobs'] == 4
    assert main.evaluate("""n=>n.scrollWidth<=n.clientWidth+1 &&
        document.querySelector('#root').scrollTop===0 && document.querySelector('.xt-shell>header').getBoundingClientRect().top===0""")
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    OperationsAnalytics.setUpClass()
    with db.get_session() as session:
        for i in range(10):
            session.add(db.CrawledJob(title='工程师', source=f'来源{i}', education='本科',
                                      skill_tags=['js', 'JavaScript'], experience='不限', city='郑州',
                                      technology_field='后端', salary_min=8000, salary_max=11000))
        session.commit()
    with sync_playwright() as playwright:
        engine = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for width in (320, 375, 768, 1440):
            exercise(engine, width)
            print(width, 'ok', flush=True)
        engine.close()
