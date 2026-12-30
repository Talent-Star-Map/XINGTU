"""Verify the Vite board against the real API routes with an in-memory dataset."""
import os
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

os.environ['PYTHON_DOTENV_DISABLED'] = '1'
from test_market_board import (
    Enterprise, FastAPI, Job, StaticPool, TestClient, api, create_engine,
    create_token, private, public, sessionmaker, snapshot,
)


def exercise(browser, client, width):
    page = browser.new_page(viewport={'width': width, 'height': 812}, has_touch=width < 500,
                            reduced_motion='reduce' if width < 500 else 'no-preference')
    page.set_default_timeout(5000)
    errors, queries, deferred = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    auth = {'Authorization': 'Bearer ' + create_token(1, 'enterprise')}
    fail_once = {'jobs', 'benchmark'}

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {'localhost', '127.0.0.1'}:
            return route.abort()
        if not url.path.startswith('/api/'):
            return route.continue_()
        if not url.path.startswith('/api/enterprise/data-board/'):
            return route.fulfill(json={'success': True, 'data': []})
        key = url.path.split('/')[-1]
        params = parse_qs(url.query)
        queries.append((key, params))
        if key == 'overview' and params.get('city') == ['上海']:
            deferred.append(route)
            return
        if key in fail_once:
            fail_once.remove(key)
            return route.fulfill(status=503, json={'detail': 'internal_error'})
        result = client.get(url.path + '?' + url.query, headers=auth)
        route.fulfill(status=result.status_code, json=result.json())

    page.route('**/*', respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'enterprise'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'enterprise', id:1})
    """)
    origin = os.getenv('ENTERPRISE_TEST_ORIGIN', 'http://127.0.0.1:5173').rstrip('/')
    page.goto(origin + '/#/enterprise/board')
    main = page.locator('main')
    city = main.get_by_label('城市', exact=True)
    button = lambda name: main.get_by_role('button', name=name, exact=True)
    dialog = page.get_by_role('dialog')
    expect(main.get_by_text('岗位样本', exact=True)).to_be_visible()
    assert set(key for key, _ in queries) == {'overview'}
    summary = main.locator('summary', has_text='样本来源与完整性')
    details = main.get_by_role('heading', name='字段完整率')
    summary.press('Enter')
    expect(details).to_be_visible()
    summary.press('Space')
    expect(details).not_to_be_visible()
    with page.expect_request(lambda r: 'overview?' in r.url):
        city.select_option(label='上海')
    city.select_option(label='北京')
    expect(main.get_by_text('岗位样本', exact=True)).to_be_visible()
    assert deferred
    deferred[0].fulfill(status=503, json={'detail': 'stale'})
    expect(city).to_have_value('北京')
    expect(main.get_by_role('alert')).to_have_count(0)

    button('技能深潜').click()
    pair = main.get_by_role('button', name='查看同时提到 Python 和 SQL 的 5 个岗位')
    expect(pair).to_be_visible()
    pair.focus()
    pair.press('Enter')
    expect(dialog).to_contain_text('岗位明细暂时无法加载')
    expect(dialog).not_to_contain_text('internal_error')
    dialog.get_by_role('button', name='重试').click()
    expect(dialog).to_contain_text('共 5 个匹配岗位')
    expect(dialog.locator('[data-match=true]')).to_have_count(10)
    assert dialog.evaluate('d=>d.contains(document.activeElement)')
    assert queries[-1][1]['city'] == ['北京']
    page.keyboard.press('Escape')
    expect(pair).to_be_focused()

    button('招聘对标').click()
    expect(main.get_by_role('alert')).to_contain_text('招聘对标暂时无法加载')
    expect(main).not_to_contain_text('internal_error')
    button('重试').click()
    button('查看对标市场岗位').click()
    expect(dialog).to_contain_text('共 9 个匹配岗位')
    assert queries[-1][1] == {'limit': ['30'], 'reference_job': ['7']}
    page.keyboard.press('Escape')
    button('市场全景').click()
    expect(city).to_have_value('北京')
    button('重置').click()
    expect(city).to_have_value('')
    expect(main.get_by_text('岗位样本', exact=True)).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors, errors
    page.close()


def main():
    app = FastAPI()
    app.include_router(api.router)
    engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Enterprise.__table__.create(engine)
    Job.__table__.create(engine)
    session = sessionmaker(engine)
    with session.begin() as connection:
        connection.add(Enterprise(id=1, company_name='测试企业', password='unused'))
        connection.add(private(7, enterprise_id=1, status='active'))
    data = snapshot([public(i) for i in range(5)] +
                    [public(i, city='上海') for i in range(5, 9)] +
                    [public(i, ('Java',)) for i in range(9, 15)])
    with (TestClient(app) as client, patch.object(api, 'get_session', session),
          patch.object(api, 'get_dataset', return_value=data), sync_playwright() as playwright):
        chromium = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for width in (320, 1440):
            exercise(chromium, client, width)
        chromium.close()
    engine.dispose()


if __name__ == '__main__':
    main()
