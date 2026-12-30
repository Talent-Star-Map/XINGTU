"""Two local browser contexts and in-memory API. No network services or real credentials."""
import os
from datetime import datetime, timezone
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

os.environ['PYTHON_DOTENV_DISABLED'] = '1'
from test_direct_jobs import DirectJobs, client, db


def button(scope, name):
    return scope.get_by_role('button', name=name, exact=True)


def exercise(browser, width):
    fixture = DirectJobs()
    fixture.setUp()
    errors, attempts, replies = [], [], []
    title = fixture.role['title']
    origin = os.getenv('DIRECT_TEST_ORIGIN', 'http://127.0.0.1:5173').rstrip('/')
    assert urlsplit(origin).hostname in {'localhost', '127.0.0.1'}

    def visit(role, route, auth, uid):
        page = browser.new_page(viewport={'width':width, 'height':816}, has_touch=width < 500,
                                reduced_motion='reduce' if width == 320 else 'no-preference')
        page.set_default_timeout(5000)
        page.on('pageerror', lambda exc: errors.append(str(exc)))

        def respond(call):
            req = call.request
            url = urlsplit(req.url)
            if url.hostname not in {'127.0.0.1', 'localhost'}:
                return call.abort()
            if not url.path.startswith('/api/'):
                return call.continue_()
            if url.path == '/api/resume-center/generate-context':
                return call.fulfill(json={'success': True, 'data': {
                    'fullName': '小林', 'targetPosition': '旧方向', 'skills': ['CSS', 'SQL'],
                    'sourceResume': {'id': None, 'title': ''}, 'years': None,
                    'projectCount': 1, 'projectNames': ['数据库练习'], 'hasMaterial': True,
                }})
            if url.path == '/api/resume-center/generate':
                attempts.append(url.path)
                return call.abort()
            if not url.path.startswith(('/api/enterprise/jobs', '/api/jobs', '/api/apply/direct/',
                                        '/api/enterprise/messages', '/api/jobseeker/messages',
                                        '/api/match/recommend', '/api/learning/skills')):
                return call.fulfill(json={'success': True, 'data': []})
            reply = req.method == 'POST' and url.path == '/api/jobseeker/messages'
            if reply:
                replies.append(req.post_data_json)
                if len(replies) == 3:  # Lost before the server saw the request.
                    return call.abort()
            response = client.request(req.method, url.path + '?' + url.query, headers=auth,
                                      json=req.post_data_json if req.post_data else None)
            if req.method == 'POST' and (url.path == fixture.path or url.path.startswith('/api/apply/direct/')):
                attempts.append(url.path)
                if response.is_success and response.json()['success'] and attempts.count(url.path) == 1:
                    # The write reached the server. Only its acknowledgement is lost.
                    return call.abort()
            if reply and len(replies) == 1:
                assert response.json()['success']
                return call.abort()  # Only the server's acknowledgement was lost.
            return call.fulfill(status=response.status_code, json=response.json())

        page.route('**/*', respond)
        page.add_init_script(f"""
            localStorage.xingtu_role = '{role}'
            localStorage.xingtu_token = 'fixture'
            localStorage.xingtu_user = JSON.stringify({{role:'{role}', id:{uid}}})
        """)
        page.goto(origin + '/#/' + route)
        return page

    hr = visit('enterprise', 'enterprise/jobs', fixture.hr, fixture.org)
    candidate = visit('jobseeker', 'match', fixture.seeker, fixture.uid)
    main = hr.locator('main')
    button(main, '新建岗位').click()
    form = hr.get_by_role('dialog', name='新建岗位')
    form.get_by_label('岗位名称').fill(title)
    publish = form.get_by_label('向求职者展示岗位')
    expect(publish).not_to_be_checked()
    publish.check()
    expect(button(form, '发布岗位')).to_be_disabled()
    form.get_by_label('工作城市').fill('郑州')
    form.get_by_label('岗位技能').fill('SQL，岗位专属技能')
    form.get_by_label('岗位描述').fill(fixture.role['description'])
    button(form, '发布岗位').evaluate('b => { b.click(); b.click() }')
    row = main.locator('article').filter(has_text=title)
    expect(row.get_by_text('求职端可见')).to_be_visible()
    assert attempts == [fixture.path]
    assert len(fixture.listed()['items']) == 1

    search = candidate.get_by_label('搜索职位、技能或公司')
    search.fill(title)
    opening = candidate.locator('article').filter(has_text=title)
    heading = opening.locator('h3 button')
    heading.click()
    button(opening, '联系企业').click()
    dialog = candidate.get_by_role('dialog', name='联系企业')
    text = dialog.get_by_label('发给企业的消息')
    greeting = '可以参加校招吗？'
    text.fill(greeting)
    button(dialog, '取消').click()
    heading.click()
    heading.click()
    button(opening, '联系企业').click()
    expect(text).to_have_value(greeting)
    button(dialog, '取消').click()
    # Preparing a resume neither sends a message nor copies job requirements.
    prepare = button(opening, '按此岗位起草简历')
    prepare.click()
    target = candidate.locator('#compose-job')
    expect(target).to_have_value(title)
    assert candidate.url.endswith('#/resume-center?compose=selected')
    skills = candidate.locator('.compose-skills button')
    expect(skills).to_have_text(['SQL', 'CSS'])
    expect(candidate.locator('.compose-polish input')).not_to_be_checked()
    target.fill('新方向')
    expect(skills).to_have_text(['CSS', 'SQL'])
    candidate.go_back()
    button(candidate, '继续填写').click()
    candidate.wait_for_url('**/#/resume-center?compose=selected')
    expect(target).to_have_value('新方向')
    candidate.keyboard.press('Escape')
    button(candidate, '放弃填写').click()
    expect(prepare).to_be_visible()
    expect(heading).to_be_focused()
    assert attempts == [fixture.path]
    button(opening, '联系企业').click()
    expect(text).to_have_value(greeting)
    button(dialog, '取消').click()
    search.fill('另一个岗位')
    expect(heading).to_have_count(0)
    search.fill(title)
    heading.click()
    button(opening, '联系企业').click()
    expect(text).to_have_value(greeting)
    button(dialog, '确认发送消息').evaluate('b => { b.click(); b.click() }')
    button(opening, '查看沟通消息').click()
    expect(candidate.get_by_role('log').get_by_text(greeting, exact=True)).to_have_count(1)
    assert len(attempts) == 2
    chat = candidate.get_by_role('dialog')
    field = chat.get_by_label('输入消息')
    sent = '周二可以面试。'
    field.fill(sent)
    button(chat, '发送').evaluate('b => { b.click(); b.click() }')
    log = chat.get_by_role('log')
    expect(log.get_by_text(sent, exact=True)).to_have_count(1)
    expect(field).to_have_value('')
    expect(chat.get_by_text('已在记录中找到这条消息，无需重发。')).to_be_visible()
    assert len(replies) == 1
    candidate.keyboard.press('Escape')
    button(opening, '查看沟通消息').click()
    expect(log.get_by_text(sent, exact=True)).to_have_count(1)
    expect(field).to_have_value('')
    # Repeating the same text after seeing it is intentional.
    field.fill(sent)
    field.press('Enter')
    expect(log.get_by_text(sent, exact=True)).to_have_count(2)
    assert replies[1]['after_id'] > replies[0]['after_id']
    kept = '暂时无法连网。'
    field.fill(kept)
    button(chat, '发送').click()
    expect(chat.get_by_role('alert')).to_contain_text('原文已保留')
    candidate.keyboard.press('Escape')
    button(opening, '查看沟通消息').click()
    expect(field).to_have_value(kept)
    button(chat, '发送').click()
    expect(log.get_by_text(kept, exact=True)).to_have_count(1)
    assert len(replies) == 4 and replies[2] == replies[3]
    field.fill('不应跟随新的登录状态')
    assert not candidate.evaluate("""() => [localStorage,sessionStorage].some(s =>
        Object.values(s).some(v => v.includes('不应跟随新的登录状态')))""")
    # Same account signs in again in a second tab. Even that session must start fresh.
    candidate.evaluate("""() => {
      localStorage.xingtu_token = 'fixture-2'
      dispatchEvent(new StorageEvent('storage', {key:'xingtu_token'}))
    }""")
    expect(chat).to_have_count(0)
    search.fill(title)
    heading.click()
    button(opening, '查看沟通消息').click()
    expect(log.get_by_text(kept, exact=True)).to_have_count(1)
    expect(field).to_have_value('')
    candidate.keyboard.press('Escape')
    # A second HR session has edited this job since the list was loaded.
    saved = client.get(fixture.path, headers=fixture.hr).json()['data']['jobs'][0]
    assert fixture.change(saved, description='新职责').json()['success']
    button(row, '关闭招聘').click()
    expect(main.get_by_role('alert')).to_contain_text('本次操作未执行')
    expect(row.get_by_text('求职端可见')).to_be_visible()
    button(row, '关闭招聘').click()
    button(row, '重新开放').click()
    expect(row.get_by_text('未向求职者展示')).to_be_visible()
    search.fill(title + 'x')
    expect(opening).to_have_count(0)
    search.fill(title)
    expect(candidate.locator('main')).to_contain_text('没有符合条件的岗位')
    for i in range(4):
        assert fixture.post(title=f'样例岗位{i}').json()['success']
    search.fill(fixture.company)
    group = candidate.get_by_role('region', name='认证企业直招')
    expect(group.get_by_role('article')).to_have_count(3)
    button(group, '下一组直招岗位').click()
    expect(group.get_by_role('article')).to_have_count(1)
    expect(group).to_contain_text('样例岗位0')
    expect(button(group, '下一组直招岗位')).to_be_disabled()
    button(group, '上一组直招岗位').click()
    expect(group.get_by_role('article')).to_have_count(3)

    period = candidate.get_by_label('时间范围')
    period.select_option('7d')
    expect(group.get_by_role('article')).to_have_count(3)
    search.fill('范围筛选')
    button(candidate, '地区').click()
    candidate.get_by_label('城市', exact=True).select_option('郑州')
    button(candidate, '地区').click()
    results = candidate.locator('.xt-vacancy')
    expect(results).to_have_count(1)
    expect(results).to_contain_text('范围筛选甲')
    button(candidate, '智能匹配').click()
    expect(button(candidate, '返回岗位列表')).to_be_visible()
    expect(results).to_have_count(1)
    expect(results).to_contain_text('范围筛选甲')
    expect(results).to_contain_text('匹配诊断')
    expect(search).to_have_value('范围筛选')
    expect(period).to_have_value('7d')
    search.fill('无符合条件的样本')
    button(candidate, '清空筛选').click()
    expect(period).to_have_value('')
    expect(results).to_have_count(3)
    button(candidate, '返回岗位列表').click()
    assert not errors, errors
    for page in [hr, candidate]:
        assert page.locator('main').evaluate('e => e.scrollWidth <= e.clientWidth + 1')
        page.context.close()


if __name__ == '__main__':
    with db.get_session() as session:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        for suffix, city, day in [('甲', '郑州', now), ('乙', '上海', now), ('丙', '郑州', None)]:
            session.add(db.CrawledJob(title='范围筛选' + suffix, city=city, crawl_time=day, skill_tags=['Python']))
        session.commit()
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for w in (320, 1440):
            exercise(chromium, w)
            print(w, 'ok')
        chromium.close()
