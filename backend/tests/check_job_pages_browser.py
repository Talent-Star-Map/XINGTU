"""Exercise the real job list with independent, deliberately late count replies."""
import os
from urllib.parse import parse_qsl, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise(browser, width):
    page = browser.new_page(viewport={'width': width, 'height': 816}, has_touch=width < 500,
                            reduced_motion='reduce' if width == 320 else 'no-preference',
                            color_scheme='dark' if width in (375, 768) else 'light')
    page.set_default_timeout(5500)
    errors, pending, searches = [], [], []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    origin = os.getenv('PAGING_TEST_ORIGIN', 'http://127.0.0.1:5173').rstrip('/')
    assert urlsplit(origin).hostname in {'127.0.0.1', 'localhost'}

    def respond(call):
        url = urlsplit(call.request.url)
        if url.hostname not in {'127.0.0.1', 'localhost'}:
            return call.abort()
        if not url.path.startswith('/api/'):
            return call.continue_()
        if url.path != '/api/jobs':
            return call.fulfill(json={'success': True, 'data': []})
        query = dict(parse_qsl(url.query))
        if query.get('count') == 'only':
            pending.append((call, query))
            return
        searches.append(query)
        term = query.get('keyword', '全部')
        start = (int(query['page']) - 1) * int(query['size'])
        jobs = [{'id': i, 'title': f'{term} 数据分析师 {i}', 'company': '招聘测试', 'skills': ['SQL']}
                for i in range(start + 1, start + 21)]
        return call.fulfill(json={'success': True, 'data': jobs, 'total': None, 'has_more': True,
                                  'period': query.get('period')})

    page.route('**/*', respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:17})
        localStorage.xingtu_token = 'fixture'
    """)
    page.goto(origin + '/#/match')
    jobs = page.locator('[data-job-id]')
    pager = page.get_by_role('navigation', name='岗位分页')
    search = page.get_by_label('搜索职位、技能或公司')
    advance = pager.get_by_role('button', name='下一页')
    jump = pager.get_by_label('跳转到页码')

    def at_footer():
        pager.scroll_into_view_if_needed()
        for _ in range(40):
            if pending:
                return pending.pop(0)
            page.wait_for_timeout(40)
        raise AssertionError('Missing count at the bottom of results')

    expect(jobs).to_have_count(20)
    page.wait_for_timeout(350)
    assert not pending and searches[-1]['count'] == 'page'
    slow, _ = at_footer()
    advance.click()
    expect(jobs.first).to_have_text('全部 数据分析师 21')
    assert searches[-1]['page'] == '2'
    search.fill('Python')
    expect(jobs.first).to_have_text('Python 数据分析师 1')
    slow.fulfill(json={'success': True, 'total': 62})
    expect(jump).to_have_count(0)
    reply, query = at_footer()
    assert query['keyword'] == 'Python' and 'direct_page' not in query
    reply.fulfill(status=503, json={'success': False})
    retry = pager.get_by_role('button', name='重新统计岗位总数')
    expect(retry).to_be_visible()
    expect(advance).to_be_enabled()
    old_len = len(searches)
    retry.click()
    reply, _ = at_footer()
    advance.focus()
    current = pager.locator('[aria-current=page]')
    before = advance.bounding_box(), current.bounding_box()
    reply.fulfill(json={'success': True, 'total': 971600})
    expect(jump).to_have_attribute('max', '48580')
    expect(advance).to_be_focused()
    page.wait_for_timeout(260)
    after = advance.bounding_box(), current.bounding_box()
    for old, new in zip(before, after):
        assert abs(new['x'] - old['x']) <= 1 and abs(new['y'] - old['y']) <= 1, (width, old, new)
    assert not pending
    assert len(searches) == old_len
    for invalid in ('0', '-5', '48581', '2.5'):
        jump.fill(invalid)
        expect(pager.get_by_role('button', name='跳转')).to_be_disabled()
    jump.fill('41231')
    jump.press('Enter')
    expect(jobs.first).to_have_text('Python 数据分析师 824601')
    assert searches[-1]['page'] == '41231'
    expect(current).to_have_text('41231')
    assert current.evaluate('e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight')
    pager.scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    assert not pending
    expect(jump).to_have_attribute('max', '48580')
    page.get_by_label('时间范围').select_option('7d')
    expect(jobs.first).to_have_text('Python 数据分析师 1')
    reply, query = at_footer()
    assert query['period'] == '7d' and query['keyword'] == 'Python'
    reply.fulfill(json={'success': True, 'period': '7d', 'total': 12})
    expect(retry).to_be_visible()
    expect(advance).to_be_enabled()
    retry.click()
    reply, query = at_footer()
    reply.fulfill(json={'success': True, 'period': '7d', 'total': 98})
    expect(jump).to_have_attribute('max', '5')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors, errors
    page.context.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        engine = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for w in (320, 375, 768, 1440):
            exercise(engine, w)
            print(w, 'ok')
        engine.close()
