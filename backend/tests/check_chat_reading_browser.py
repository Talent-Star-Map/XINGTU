"""Interactive inbox paging, composition and retry contracts against a local frontend."""
import os
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise(browser, origin, role, width, reduced):
    page = browser.new_page(viewport={'width': width, 'height': 768}, has_touch=width < 500,
                            reduced_motion='reduce' if reduced else 'no-preference')
    page.set_default_timeout(5500)
    sent, reads, errors = [], [], []
    company = '测试企业'
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    other = 'enterprise' if role == 'jobseeker' else 'jobseeker'

    def row(i, sender, text):
        return dict(id=i, content=text, sender_type=sender, is_read=int(i < 101),
                    created_at='2026-12-30 11:22:00')

    rows = [row(i, other, f'记录 {i}。' + '面试安排。' * (i % 5)) for i in range(1, 101)]

    def intercept(route):
        req = route.request
        url = urlsplit(req.url)
        params = parse_qs(url.query)
        if url.netloc != urlsplit(origin).netloc:
            return route.abort()
        if not url.path.startswith('/api/'):
            return route.continue_()
        result = []
        if url.path.endswith('/conversations'):
            result = dict(total=1, page=1, size=20, unread_total=0, conversations=[
                dict(match_record_id=8, job_title='复核岗', candidate_name='小溪', company=company, can_send=bool(company),
                     last_message='你好', match_score=None, last_time='2026-12-30 11:22:00', unread_count=0)])
        elif url.path.endswith('/messages/8'):
            after = int(params.get('after', [0])[0])
            before = int(params.get('before', [len(rows) + 1])[0])
            page_rows = [item for item in rows if after < item['id'] < before]
            result = dict(can_send=bool(company), company=company, messages=page_rows[-50:], has_older=len(page_rows) > 50, has_newer=False)
        elif url.path.endswith('/messages/read'):
            reads.extend(req.post_data_json['ids'])
        elif url.path.endswith('/messages'):
            if role == 'jobseeker' and req.post_data_json.get('expected_company') != company:
                return route.fulfill(status=409, json={'detail': '企业已更名'})
            sent.append(req.post_data_json)
            result = row(len(rows) + 1, role, sent[-1]['content'])
            rows.append(result)
        return route.fulfill(json={'success': True, 'data': result})

    page.route('**/*', intercept)
    page.add_init_script(f"""
        localStorage.xingtu_token='test'
        localStorage.xingtu_user=JSON.stringify({{role:'{role}', id:8}})
        localStorage.xingtu_role='{role}'
        localStorage.xingtu_theme='{"dark" if width < 500 else "light"}'
    """)
    try:
        path = 'messages' if role == 'jobseeker' else 'enterprise/messages'
        page.goto(origin + '/#/' + path)
        opener = page.get_by_role('button').filter(has_text='复核岗')
        opener.click()
        dialog = page.get_by_role('dialog')
        log = dialog.get_by_role('log')
        field = dialog.get_by_label('输入消息')
        expect(log.locator('[data-bubble]')).to_have_count(50)

        def stable():
            page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')

        def tail():
            page.wait_for_function("""() => {
              const el=document.querySelector('.xt-transcript')
              return el && Math.abs(el.scrollHeight-el.clientHeight-el.scrollTop)<2
            }""")

        tail()
        field.fill('第一行')
        field.press('Shift+Enter')
        page.keyboard.insert_text('第二行')
        expect(field).to_have_value('第一行\n第二行')
        for event in ({'isComposing': True}, {'keyCode': 229}, {'repeat': True}):
            field.dispatch_event('keydown', {'key': 'Enter', **event})
        stable()
        assert not sent
        field.fill('保留的分行消息。' * 25)
        tail()
        assert field.evaluate('e=>e.clientHeight>46 && e.scrollHeight>e.clientHeight')
        field.fill('第一行\n第二行')
        field.press('Enter')
        expect(log.locator('[data-bubble]')).to_have_count(51)
        assert len(sent) == 1 and sent[0]['content'] == '第一行\n第二行'
        tail()
        expect(field).to_have_value('')
        log.evaluate('e=>e.scrollTop=0')
        stable()
        anchor = log.locator('[data-bubble="51"]')
        y = anchor.bounding_box()['y']
        dialog.get_by_role('button', name='查看更早消息').click()
        expect(log.locator('[data-bubble]')).to_have_count(101)
        stable()
        assert abs(y - anchor.bounding_box()['y']) <= 2
        rows.append(row(102, other, '一条新消息'))
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        latest = dialog.get_by_role('button', name='有新消息，回到最新')
        expect(latest).to_be_visible()
        stable()
        assert abs(y - anchor.bounding_box()['y']) <= 2
        assert 102 not in reads
        latest.click()
        tail()
        for _ in range(12):
            if 102 in reads:
                break
            page.wait_for_timeout(80)
        assert reads == [102], reads
        page.set_viewport_size({'width': width, 'height': 340})
        field.fill('横屏时的输入' * 22)
        stable()
        tail()
        assert dialog.evaluate("""d=>d.scrollWidth<=d.clientWidth+1 &&
          d.querySelector('textarea').getBoundingClientRect().bottom<=innerHeight &&
          d.querySelector('[role=log]').clientHeight>=60""")
        page.keyboard.press('Escape')
        expect(dialog).to_have_count(0)
        expect(opener).to_be_focused()
        company = ''
        page.set_viewport_size({'width': width, 'height': 768})
        opener.click()
        expect(dialog.get_by_text('草稿已保留。', exact=False)).to_be_visible()
        send = dialog.get_by_role('button', name='发送', exact=True)
        expect(send).to_be_disabled()
        expect(field).to_have_value('横屏时的输入' * 22)
        expect(field).not_to_be_editable()
        company = '核验后的企业名称'
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(field).to_be_editable()
        if role == 'jobseeker':
            check = dialog.get_by_role('button', name='确认收件企业')
            expect(check).to_be_visible()
            expect(send).to_be_disabled()
            field.press('Enter')
            assert len(sent) == 1
            check.click()
            expect(field).to_be_focused()
            # A review completes just after the last refresh. Retain the draft.
            company = '再次更名后的企业'
            send.click()
            expect(check).to_be_visible()
            expect(send).to_be_disabled()
            expect(field).to_have_value('横屏时的输入' * 22)
            assert len(sent) == 1
            check.click()
        expect(send).to_be_enabled()
        send.click()
        expect(field).to_have_value('')
        assert len(sent) == 2
        if role == 'jobseeker':
            assert sent[-1]['expected_company'] == company
        else:
            assert 'expected_company' not in sent[-1]
        assert not errors, errors
    finally:
        page.close()


if __name__ == '__main__':
    base = os.getenv('DIRECT_TEST_ORIGIN', 'http://127.0.0.1:5173').rstrip('/')
    assert urlsplit(base).hostname in ('127.0.0.1', 'localhost')
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for user in ('jobseeker', 'enterprise'):
            for px in (320, 375, 1440):
                exercise(chrome, base, user, px, reduced=px == 320)
                print(user, px, 'ok')
        chrome.close()
