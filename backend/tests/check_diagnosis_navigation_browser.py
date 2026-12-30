"""Reopen a completed diagnosis without submitting skills for another job."""
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 800}, has_touch=width < 500)
    page.set_default_timeout(5000)
    errors, analyses = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    job = {"id": 11, "title": "Python 开发", "company": "测试甲", "skills": ["Python"]}
    skills = {"have": [], "miss": [{"name": "Python", "priority": "high"}]}
    archived = {"id": 5, "job_id": 22, "job_title": "数据库开发", "job_company": "测试乙",
                "overall": 56, "created_at": "2025-01-05T10:15:00",
                "skills": {"have": [], "miss": [{"name": "SQL", "priority": "high"}]}}

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if not url.path.startswith("/api/"):
            return route.continue_()
        data = []
        if url.path == "/api/match/analyze":
            analyses.append(route.request.post_data_json)
            data = {"overall": 30, "grade": "C", "skills": skills, "dims": {}, "history_id": 24,
                    "raw_inputs_snapshot": {"job_skill_count": 1}, "unavailable_job_information": [],
                    "summary": "还需要补充 Python 经历", "recommendations": []}
        if url.path == "/api/learning/history":
            data = [archived]
        if url.path == "/api/jobs/11":
            data = job
        route.fulfill(json={"success": True, "data": data, "profile": {"skills": ["Java"]}})

    page.route("**/*", respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1})
    """)
    origin = os.getenv("DIAGNOSIS_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/")
    pending = []
    page.route("**/api/learning/history?*", lambda route: pending.append(route), times=1)
    page.goto(origin + "/#/dashboard")
    main = page.locator("main")
    expect(main.get_by_text("正在读取你的技能和诊断记录…")).to_be_visible()
    expect(main.get_by_role("button", name="浏览全部岗位")).to_be_enabled()
    tools = main.locator(".desk-tools")
    expect(tools.locator("a, button")).to_have_count(1)
    expect(tools.get_by_role("button", name="智能助手")).to_be_enabled()
    assert len(pending) == 1
    pending[0].fulfill(json={"success": True, "data": [archived]})
    expect(main.get_by_role("progressbar", name="最近诊断待补技能的学习进度")).to_have_attribute("aria-valuenow", "0")
    expect(tools.locator("a, button")).to_have_count(3)
    recent = main.locator(".desk-recent button").filter(has_text=archived["job_title"])
    expect(recent).to_be_visible()
    page.evaluate("""job => {
        sessionStorage['xt:jobseeker:1:jt_diagnosis_job'] = JSON.stringify(job)
        sessionStorage['xt:jobseeker:1:jt_diagnosis_skills'] = JSON.stringify(['Java'])
        location.hash = '/diagnosis'
    }""", job)
    score = main.locator('section[aria-label="匹配结果"]')
    expect(score).to_contain_text("只标注了 1 项")
    page.reload()
    score.get_by_role("button", name="查看岗位要求").click()
    expect(main.locator("h1")).to_have_text(job["title"])
    main.get_by_role("button", name="返回诊断结果").click()
    expect(score).to_be_visible()
    page.go_back()
    expect(recent).to_be_visible()
    page.go_forward()
    expect(score).to_be_visible()
    page.evaluate("location.hash = '/dashboard'")
    recent.click()
    expect(main.locator("h2").first).to_contain_text(archived["job_title"])
    page.go_back()
    expect(recent).to_be_visible()
    page.go_back()
    expect(main.locator("h1")).to_contain_text(job["title"])
    expect(score).to_be_visible()
    assert len(analyses) == 1, analyses
    page.evaluate("sessionStorage['xt:jobseeker:1:jt_diagnosis_skills'] = JSON.stringify(['SQL'])")
    with page.expect_response(lambda r: r.url.endswith("/api/match/analyze")):
        main.get_by_role("button", name="重新诊断", exact=True).click()
    assert [(d["job_id"], d["skills"]) for d in analyses] == [(11, ["Java"])] * 2
    # A second explicit analysis must not replace the first one in browser history.
    page.evaluate("location.hash='/match'")
    expect(page.get_by_label('搜索职位、技能或公司')).to_be_visible()
    page.evaluate("""() => {
        sessionStorage['xt:jobseeker:1:jt_diagnosis_job'] = JSON.stringify({
            id:33,title:'Web 前端开发',company:'测试丙',skills:['Vue']
        })
        sessionStorage['xt:jobseeker:1:jt_diagnosis_skills'] = JSON.stringify(['Vue'])
        sessionStorage.removeItem('xt:jobseeker:1:jt_diagnosis_result')
        location.hash = '/diagnosis'
    }""")
    expect(main.locator('h1')).to_contain_text('Web 前端开发')
    expect(score).to_be_visible()
    assert len(analyses) == 3
    page.go_back()
    expect(page.get_by_label('搜索职位、技能或公司')).to_be_visible()
    page.go_back()
    expect(score).to_be_visible()
    expect(main.locator('h1')).to_contain_text(job["title"])
    page.reload()
    expect(score).to_be_visible()
    expect(main.locator('h1')).to_contain_text(job["title"])
    page.go_forward()
    expect(page.get_by_label('搜索职位、技能或公司')).to_be_visible()
    page.go_forward()
    expect(main.locator('h1')).to_contain_text('Web 前端开发')
    expect(score).to_be_visible()
    assert len(analyses) == 3
    saved = page.evaluate("""() => JSON.parse(sessionStorage['xt:jobseeker:1:jt_visits'])
        .filter(v => v.page === 'diagnosis').map(v => v.values)""")
    assert len(saved) == 2
    assert all('jt_diagnosis_job' not in v and 'jt_diagnosis_skills' not in v for v in saved)
    # A failed POST can have reached the server. Returning is not a retry.
    attempts = []

    def lose_response(route):
        attempts.append(route.request.url)
        route.abort()

    page.route(origin + '/api/match/analyze', lose_response)
    page.evaluate("location.hash='/match'")
    expect(page.get_by_label('搜索职位、技能或公司')).to_be_visible()
    page.evaluate("""() => {
        sessionStorage.removeItem('xt:jobseeker:1:jt_diagnosis_result')
        location.hash='/diagnosis'
    }""")
    retry = main.get_by_role('button', name='重试', exact=True)
    expect(retry).to_be_visible()
    page.reload()
    expect(main.get_by_text('没有可恢复的诊断结果。', exact=False)).to_be_visible()
    assert len(attempts) == 1
    retry.click()
    expect(main.get_by_text('连接失败', exact=False)).to_be_visible()
    assert len(attempts) == 2
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for viewport in (320, 1440):
            exercise(chromium, viewport)
        chromium.close()
