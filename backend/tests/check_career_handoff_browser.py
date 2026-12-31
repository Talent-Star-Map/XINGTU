"""Run with Playwright and the local Vite app. All API calls stay in memory."""
import os
from collections import Counter
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise_entry(browser):
    page = browser.new_page(viewport={"width": 1024, "height": 768})
    page.set_default_timeout(5000)
    calls = []

    def local(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if url.path.startswith("/api/") or url.path.endswith(".webm"):
            calls.append(url.path)
            return route.abort()
        route.continue_()

    page.route("**/*", local)
    page.goto(os.getenv("CAREER_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/") + "/")
    dock = page.get_by_role("button", name="小星互动", exact=True)
    dock.press("Enter")
    expect(page.get_by_placeholder("登录后开启聊天")).to_be_disabled()
    page.keyboard.press("Escape")
    expect(dock).to_be_focused()
    expect(page.locator(".xiaogui-character")).to_have_count(0)
    assert not calls, calls
    page.locator("a[href='/login/enterprise']").press("Enter")
    # Entering text via keyboard or autofill must not wait on the background animation.
    account = page.locator("#auth-account")
    account.focus()
    page.keyboard.type("team@example.org")
    expect(account).to_have_value("team@example.org")
    expect(page.locator(".auth-overlay")).to_have_css("opacity", "1")
    expect(page.locator(".xiaogui-character")).to_have_count(0)
    page.close()


def exercise(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810},
                            has_touch=width < 500,
                            color_scheme="dark" if width < 500 else "light")
    page.set_default_timeout(5000)
    calls = Counter()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    turns = []
    original = "测试用户的未提交草稿"
    outstanding = []

    def mock(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        path = url.path
        if not path.startswith("/api/"):
            return route.continue_()
        calls[path] += 1
        result = []
        if path.endswith("/threads"):
            result = [{"id": "recent", "title": "求职"}, {"id": "older", "title": "学习"}]
        elif path.endswith("/run"):
            result = None
            if "/older/" in path and calls[path] == 1:
                result = {"id": "pending", "status": "running", "events": []}
        elif path.endswith("/messages") and "/older/" in path and calls[path] > 1:
            result = [{"id": "recovered", "role": "assistant", "content": "上次请求已完成"}]
        elif path.endswith("/turn"):
            turns.append(route.request.post_data_json)
            if len(turns) == 1:
                return route.abort()
            outstanding.append(route)
            return
        elif path.endswith("/attachments"):
            result = {"id": "doc", "name": "经历.txt", "kind": "document"}
        route.fulfill(json={"success": True, "data": result})

    page.route("**/*", mock)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1, username:'测试'})
    """)
    page.goto(os.getenv("CAREER_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/") + "/#/ai-chat")
    field = page.get_by_role("textbox", name="和小星对话")
    field.fill(original)
    # On some IMEs the confirmation key arrives just after compositionend.
    for event in ({"key": "Enter", "isComposing": True}, {"key": "Enter", "keyCode": 229}):
        field.dispatch_event("keydown", event)
    expect(field).to_have_value(original)
    assert not turns
    page.get_by_role("button", name="添加 GitHub 仓库").click()
    url = "https://github.com/example/fixture"
    repo = page.get_by_role("textbox", name="GitHub 仓库")
    repo.fill(url)
    page.locator(".career input[type=file]").set_input_files(
        {"name": "经历.txt", "mimeType": "text/plain", "buffer": b"test"})
    expect(page.get_by_role("button", name="移除经历.txt")).to_be_visible()
    page.evaluate("location.hash = '/trend'")
    dock = page.locator(".xiaogui-dock")
    floating = page.locator(".xiaogui-character")
    expect(dock).to_be_visible()
    expect(floating).to_have_count(0)
    dock.press("Enter")
    expect(page.get_by_role("tab", name="和小星聊天")).to_be_focused()
    page.keyboard.press("ArrowRight")
    float_here = page.get_by_role("button", name="仅在本页悬浮")
    if width > 820:
        float_here.press("Enter")
        expect(floating).to_be_focused()
        expect(dock).to_have_accessible_name("收回小星到导航栏")
        dock.click()
        expect(floating).to_have_count(0)
        expect(dock).to_be_focused()
        dock.press("Enter")
        float_here.click()
        expect(floating).to_be_visible()
        page.evaluate("location.hash = '/ai-chat'")
        expect(floating).to_have_count(0)
        expect(field).to_have_value(original)
        page.evaluate("location.hash = '/trend'")
        dock.click()
        expect(floating).to_have_count(0)
    else:
        expect(float_here).to_have_count(0)
    page.get_by_role("tab", name="和小星聊天").click()
    expect(field).to_have_value(original)
    expect(repo).to_have_value(url)
    # The native host comes up while the user is typing with work in progress.
    field.focus()
    page.evaluate("postMessage({type:'xingtu-desktop-state',available:true},location.origin)")
    page.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))")
    expect(field).to_be_focused()
    expect(field).to_have_value(original)
    page.keyboard.press("Escape")
    expect(dock).to_have_count(0)
    page.evaluate("postMessage({type:'xingtu-desktop-state',available:false},location.origin)")
    dock.click()
    expect(field).to_have_value(original)
    expect(repo).to_have_value(url)
    expect(page.get_by_role("button", name="移除经历.txt")).to_be_visible()
    page.set_viewport_size({"width": 760, "height": 350})
    send = page.get_by_role("button", name="发送", exact=True)
    expect(send).to_be_in_viewport(ratio=1)
    send.click()
    expect(page.get_by_text("连接中断", exact=False)).to_be_visible()
    field.fill("继续写")
    page.get_by_role("link", name="展开").click()
    expect(field).to_have_value("继续写")
    page.get_by_role("button", name="重试", exact=True).click()
    for _ in range(40):
        if outstanding:
            break
        page.wait_for_timeout(25)
    assert len(outstanding) == 1
    assert turns[0] == turns[1] and turns[1]["attachment_ids"] == ["doc"] and turns[1]["github_url"] == url
    page.evaluate("location.hash = '/trend'")
    page.locator(".xiaogui-dock").click()
    expect(field).to_have_value("继续写")
    outstanding.pop().fulfill(content_type="text/event-stream", body=(
        'data: {"event":"run","run_id":"one"}\n\ndata: {"event":"answer","answer":"本地答复"}\n\ndata: [DONE]\n\n'))
    expect(page.get_by_text("本地答复")).to_be_visible()
    page.get_by_role("link", name="展开").click()
    assert calls["/api/career-assistant/threads"] == 1
    page.get_by_label("选择对话").select_option("older")
    expect(field).to_be_empty()
    expect(page.get_by_text("正在恢复任务进度", exact=False)).to_be_visible()
    page.evaluate("location.hash = '/trend'")
    expect(field).to_be_hidden()
    page.wait_for_timeout(1700)
    assert calls["/api/career-assistant/threads/older/run"] == 1
    page.locator(".xiaogui-dock").click()
    expect(page.get_by_text("上次请求已完成")).to_be_visible()
    page.get_by_role("link", name="展开").click()
    page.get_by_label("选择对话").select_option("recent")
    expect(field).to_have_value("继续写")
    assert not page.evaluate("s => JSON.stringify([localStorage,sessionStorage]).includes(s)", original)
    page.evaluate("""() => {
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:2})
        localStorage.xingtu_token = 'other'
        dispatchEvent(new StorageEvent('storage', {key:'xingtu_token'}))
    }""")
    expect(field).to_be_empty()
    expect(repo).not_to_be_visible()
    assert len(turns) == 2 and not errors, errors
    page.close()


def exercise_new_thread(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810}, has_touch=width < 500,
                            color_scheme="dark" if width == 375 else "light",
                            reduced_motion="reduce" if width == 320 else "no-preference")
    page.set_default_timeout(5000)
    errors, creating, turns = [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def mock(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        path = url.path
        if not path.startswith("/api/"):
            return route.continue_()
        data = []
        if path.endswith("/threads"):
            if route.request.method == "POST":
                creating.append(route)
                return
            data = [{"id": "old", "title": "前端岗位"}]
        elif path.endswith("/run"):
            data = None
        elif path.endswith("/turn"):
            turns.append(path)
            return route.abort()
        route.fulfill(json={"success": True, "data": data})

    page.route("**/*", mock)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1, username:'测试'})
    """)
    page.goto(os.getenv("CAREER_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/") + "/#/ai-chat")
    field = page.get_by_role("textbox", name="和小星对话")
    start = page.get_by_role("button", name="新对话", exact=True)
    send = page.locator(".career-send")
    history = page.get_by_label("选择对话")
    field.fill("上次还没编辑完的经历")
    expect(send).to_be_enabled()
    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/threads")):
        start.click()
    field.fill("新对话中先写的目标岗位")
    expect(send).to_be_disabled()
    assert len(creating) == 1
    creating.pop().fulfill(json={"success": True, "data": {"id": "fresh", "title": "新问题"}})
    expect(history).to_have_value("fresh")
    expect(field).to_have_value("新对话中先写的目标岗位")
    expect(send).to_be_enabled()
    history.select_option("old")
    expect(field).to_have_value("上次还没编辑完的经历")
    expect(send).to_be_enabled()

    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/threads")):
        start.evaluate("(el) => { el.click(); el.click() }")
    expect(field).to_be_empty()
    field.fill("断网时刚写下的项目")
    assert len(creating) == 1
    creating.pop().abort()
    expect(page.locator(".career-error")).to_be_visible()
    expect(field).to_have_value("断网时刚写下的项目")
    expect(send).to_be_disabled()
    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/threads")):
        page.get_by_role("button", name="重试新建").click()
    field.fill("恢复期间又补充了一句")
    creating.pop().fulfill(json={"success": True, "data": {"id": "third", "title": "补充"}})
    expect(history).to_have_value("third")
    expect(field).to_have_value("恢复期间又补充了一句")
    expect(send).to_be_enabled()
    history.select_option("fresh")
    expect(field).to_have_value("新对话中先写的目标岗位")
    assert not page.evaluate("JSON.stringify([localStorage,sessionStorage]).includes('先写的目标岗位')")
    expect(send).to_be_enabled()
    page.clock.install()
    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/threads")):
        start.click()
    field.fill("超时后仍属于新对话")
    page.clock.fast_forward(21000)
    expect(page.get_by_role("button", name="重试新建")).to_be_visible()
    expect(field).to_have_value("超时后仍属于新对话")
    creating.pop().abort()
    history.select_option("old")
    expect(field).to_have_value("上次还没编辑完的经历")
    expect(send).to_be_enabled()
    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/threads")):
        start.click()
    expect(field).to_have_value("超时后仍属于新对话")
    page.evaluate("""() => {
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:2})
        localStorage.xingtu_token = 'other'
        dispatchEvent(new StorageEvent('storage', {key:'xingtu_token'}))
    }""")
    expect(field).to_be_empty()
    creating.pop().fulfill(json={"success": True, "data": {"id": "late", "title": "之前账号的请求"}})
    expect(page.get_by_role("button", name="帮我找适合我的真实岗位", exact=False)).to_be_enabled()
    expect(page.locator("option[value=late]")).to_have_count(0)
    expect(field).to_be_empty()
    assert not creating and not errors and not turns
    page.close()


def exercise_attachments(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 650 if width < 500 else 810},
                            has_touch=width < 500, color_scheme="dark" if width < 500 else "light")
    page.set_default_timeout(5000)
    errors, uploads, turns, outstanding = [], [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def mock(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        path = url.path
        if not path.startswith("/api/"):
            return route.continue_()
        result = []
        if path.endswith("/threads"):
            result = [{"id": "recent", "title": "求职"}, {"id": "older", "title": "学习"}]
        elif path.endswith("/run"):
            result = None
        elif path.endswith("/turn"):
            turns.append(route.request.post_data_json)
            return route.fulfill(content_type="text/event-stream",
                                 body='data: {"event":"error","reason":"attachment"}\n\ndata: [DONE]\n\n')
        elif path.endswith("/attachments"):
            uploads.append(route.request.headers.get("authorization"))
            n = len(uploads)
            if n == 2:
                return route.fulfill(status=413, content_type="text/html", body="Request Entity Too Large")
            if n == 3:
                return route.abort()
            if n in (5, 7):
                outstanding.append(route)
                return
            result = {"id": str(n), "kind": "document", "name": str(n), "expires_in": 1 if n == 6 else 3600}
        route.fulfill(json={"success": True, "data": result})

    page.route("**/*", mock)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1, username:'测试'})
    """)
    page.goto(os.getenv("CAREER_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/") + "/#/ai-chat")
    field = page.get_by_role("textbox", name="和小星对话")
    pick = page.locator(".career input[type=file]")
    send = page.get_by_role("button", name="发送", exact=True)
    select = page.get_by_label("选择对话")
    field.fill("请检查这两份材料")
    expect(page.get_by_label("添加文档或图片")).to_be_enabled()

    def file(name):
        return {"name": name, "mimeType": "text/plain", "buffer": b"test"}

    long_name = "Projects" * 17 + ".txt"
    pick.set_input_files([file(long_name), file("太大.txt"), file("重试.txt")])
    expect(page.get_by_text("文件过大", exact=False)).to_be_visible()
    retry = page.get_by_label("重试上传重试.txt")
    expect(retry).to_be_enabled()
    expect(send).to_be_disabled()
    assert len(uploads) == 3 and not turns
    assert page.locator(".career-materials").evaluate("e => e.scrollWidth <= e.clientWidth + 1")
    select.select_option("older")
    expect(field).to_be_empty()
    expect(page.get_by_label("移除" + long_name)).not_to_be_visible()
    select.select_option("recent")
    expect(field).to_have_value("请检查这两份材料")
    page.get_by_label("移除太大.txt").click()
    retry.click()
    expect(send).to_be_enabled()
    assert len(uploads) == 4
    pick.set_input_files(file("取消.txt"))
    expect(select).to_be_disabled()
    field.fill("保留改动")
    page.get_by_label("移除取消.txt").click()
    expect(send).to_be_enabled()
    expect(field).to_have_value("保留改动")
    assert len(uploads) == 5
    pick.set_input_files(file("临时.txt"))
    expect(page.get_by_text("文件已失效", exact=False)).to_be_visible()
    expect(send).to_be_disabled()
    page.get_by_label("移除临时.txt").click()
    expect(send).to_be_enabled()
    send.click()
    expect(page.get_by_text("资料已失效或无法读取", exact=False)).to_be_visible()
    page.get_by_role("button", name="填回原问题").click()
    expect(field).to_have_value("保留改动")
    assert len(turns) == 1 and turns[0]["message"] == "保留改动"
    assert turns[0]["attachment_ids"] == ["1", "4"]
    field.fill("待上传")
    pick.set_input_files([file("当前.txt"), file("不要发送.txt")])
    expect(select).to_be_disabled()
    page.evaluate("""() => {
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:2})
        localStorage.xingtu_token = 'other'
        dispatchEvent(new StorageEvent('storage', {key:'xingtu_token'}))
    }""")
    expect(field).to_be_empty()
    expect(select).to_be_enabled()
    for route in outstanding:
        route.fulfill(json={"success": True, "data": {"id": "late", "name": "late.txt"}})
    expect(page.get_by_label("移除当前.txt")).not_to_be_visible()
    assert len(uploads) == 7 and set(uploads) == {"Bearer fixture"}
    assert not errors, errors
    page.close()


def exercise_search_composition(browser, width):
    """The original results stay usable while the system input method is open."""
    page = browser.new_page(viewport={"width": width, "height": 810}, has_touch=width < 500)
    requests = []

    def mock(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if not url.path.startswith("/api/"):
            return route.continue_()
        if url.path == "/api/jobs":
            query = parse_qs(url.query).get("keyword", [""])[0]
            requests.append(query)
            return route.fulfill(json={"success": True, "total": 1, "data": [
                {"id": 1, "title": query or "原岗位", "company": "示例公司", "skills": ["Python"]},
            ]})
        route.fulfill(json={"success": True, "data": []})

    page.route("**/*", mock)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1, username:'测试'})
    """)
    page.goto(os.getenv("CAREER_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/") + "/#/match")
    box = page.get_by_label("搜索职位、技能或公司")
    expect(page.get_by_role("button", name="原岗位 示例公司")).to_be_visible()
    box.focus()
    cdp = page.context.new_cdp_session(page)
    for fragment in ("kai", "kai fa"):
        cdp.send("Input.imeSetComposition", {
            "text": fragment, "selectionStart": len(fragment), "selectionEnd": len(fragment),
        })
        page.wait_for_timeout(350)  # Each pause outlasts the normal keyboard debounce.
        expect(box).to_have_value(fragment)
        expect(page.get_by_role("button", name="原岗位 示例公司")).to_be_visible()
        assert requests == [""], requests
    cdp.send("Input.insertText", {"text": "开发"})
    expect(page.get_by_role("button", name="开发 示例公司")).to_be_visible()
    expect(box).to_be_focused()
    assert requests == ["", "开发"], requests
    box.fill("")
    expect(page.get_by_role("button", name="原岗位 示例公司")).to_be_visible()
    assert requests == ["", "开发", ""], requests
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        exercise_entry(chromium)
        for viewport in (320, 1440):
            exercise_search_composition(chromium, viewport)
            exercise(chromium, viewport)
            exercise_new_thread(chromium, viewport)
            exercise_attachments(chromium, viewport)
        chromium.close()
