"""Exercise browser history against the Vite app with in-memory enterprise data."""
import os
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810}, has_touch=width < 500)
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    state = "active"
    keyword = "本地搜索词"
    requests = []

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if not url.path.startswith("/api/"):
            return route.continue_()
        data = []
        params = parse_qs(url.query)
        if url.path == "/api/enterprise/jobs":
            offset = (int(params["page"][0]) - 1) * int(params["size"][0])
            data = {"stats": {"active": 40, "closed": 0, "draft": 0}, "total": 40,
                    "jobs": [{"id": i, "title": f"开发岗位 {i}", "skills_required": "SQL",
                              "status": "active", "candidates": 1}
                             for i in range(offset + 1, offset + 21)]}
        if url.path == "/api/enterprise/candidates":
            requests.append(params)
            if "job_id" in params and state == "deleted":
                return route.fulfill(status=404, json={"detail": "岗位不存在"})
            data = {"jobs": [{"id": i, "title": f"开发岗位 {i}", "configured": True, "count": 1}
                             for i in range(1, 41) if i != 21 or state == "active"],
                    "candidates": [], "total": 0, "verification_required": False}
        route.fulfill(json={"success": True, "data": data})

    page.route("**/*", respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'enterprise'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'enterprise', id:1})
    """)
    origin = os.getenv("ENTERPRISE_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/")
    page.goto(origin + "/#/enterprise/jobs")
    main = page.locator("main")
    main.get_by_role("button", name="下一页").click()
    job = main.get_by_role("article", name="开发岗位 21", exact=True)
    job.get_by_role("button", name="1 位候选人").click()
    choice = main.get_by_label("筛选岗位")
    expect(choice).to_have_value("21")
    search = main.get_by_role("searchbox")
    with page.expect_response(lambda r: "keyword=" in r.url):
        search.fill(keyword)
    assert requests[-1]["keyword"] == [keyword]
    assert keyword not in page.evaluate("JSON.stringify([location.href,history.state,localStorage,sessionStorage])")

    page.go_back()
    expect(job).to_be_visible()
    main.get_by_role("button", name="新建岗位").click()
    draft = page.get_by_role("dialog", name="新建岗位").get_by_label("岗位名称")
    draft.fill("未提交")
    page.evaluate("history.forward()")
    page.get_by_role("button", name="继续编辑").click()
    expect(page).to_have_url(re.compile(r"/#/enterprise/jobs$"))
    expect(draft).to_have_value("未提交")
    page.keyboard.press("Escape")
    page.get_by_role("button", name="放弃修改").click()
    expect(draft).not_to_be_visible()

    page.go_forward()
    expect(choice).to_have_value("21")
    expect(search).to_have_value(keyword)
    page.go_back()
    expect(job).to_be_visible()
    state = "closed"
    page.go_forward()
    expect(main).to_contain_text("所选岗位已不在招聘中")
    expect(choice).to_have_value("21")
    page.go_back()
    expect(job).to_be_visible()
    state = "deleted"
    page.go_forward()
    expect(main).to_contain_text("岗位不存在")
    main.get_by_role("button", name="清空筛选").click()
    expect(choice).to_have_value("0")
    expect(search).to_have_value("")
    assert "job_id" not in requests[-1]
    page.reload()
    expect(choice).to_have_value("0")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for viewport in (320, 1440):
            exercise(chromium, viewport)
        chromium.close()
