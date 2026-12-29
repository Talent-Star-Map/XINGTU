"""Run with Playwright and the local Vite app. All API calls stay in memory."""
import os
from collections import Counter
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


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
    page.get_by_role("button", name="添加 GitHub 仓库").click()
    url = "https://github.com/example/fixture"
    repo = page.get_by_role("textbox", name="GitHub 仓库")
    repo.fill(url)
    page.locator(".career input[type=file]").set_input_files(
        {"name": "经历.txt", "mimeType": "text/plain", "buffer": b"test"})
    expect(page.get_by_role("button", name="移除经历.txt")).to_be_visible()
    page.evaluate("location.hash = '/trend'")
    page.locator(".xiaogui-dock").click()
    expect(field).to_have_value(original)
    expect(repo).to_have_value(url)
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


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for viewport in (320, 1440):
            exercise(chromium, viewport)
        chromium.close()
