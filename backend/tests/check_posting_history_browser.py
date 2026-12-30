"""Exercise per-posting history and same-day changes through the real trend page."""
import os
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 740}, has_touch=width < 500,
                            reduced_motion="reduce" if width < 500 else "no-preference")
    errors, requested, pending = [], [], []
    offline = True
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    city = {"jobs": 3, "city": "郑州", "companies": 2, "salary_samples": 0, "median_salary_k": None}
    post = {"id": 42, "title": "测试工程师", "city": "郑州", "company": "甲公司",
            "source": "样本网站", "url": "https://example.org/J42", "salary_mid_k": None}
    market = {"total_jobs": 3, "companies": 2, "salary_samples": 0, "families": [], "skills": [],
              "cities": [city], "city_options": ["郑州"], "provinces": [], "province_cities": {},
              "evidence": [post], "evidence_total": 1, "unmapped_jobs": 3, "method": "本地样本"}
    candidate = {"id": 1, "job_id": 7, "job_title": "运维工程师", "company": "乙公司", "has_posting": True,
                 "current_skills": [], "source_count": 1, "data_sources": [{"source": "样本网站", "company": "乙公司"}],
                 "added": ["工具" + str(i) for i in range(56)], "removed": ["SQL"], "modified": [],
                 "created_at": "2026-12-10 13:00"}
    extra = {**candidate, "id": 2, "job_id": 8, "job_title": "数据分析师", "company": "丙公司", "added": ["Python"]}
    jobs = [{"id": j["job_id"], "title": j["job_title"], "company": j["company"]} for j in [candidate, extra]]
    history = {**post, "count": 3, "skipped": 0, "conflicts": 0, "truncated": False,
               "first": "2026-12-01 08:00:00",
               "latest": {"at": "2026-12-02 14:15:12", "skills": ["Python"], "title": post["title"]},
               "events": [
                   {"previous": "2026-12-02 10:15:12", "at": "2026-12-02 14:15:12",
                    "added": [], "removed": ["JavaScript"], "fields": {}},
                   {"previous": "2026-12-01 08:00:00", "at": "2026-12-02 10:15:12",
                    "added": ["Python"], "removed": [], "fields": {"title": ["研发实习生", "测试工程师"]}},
               ]}

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if not url.path.startswith("/api/"):
            return route.continue_()
        query = parse_qs(url.query)
        requested.append(url.path)
        result = []
        if url.path == "/api/trend/visuals" and query.get("part") == ["market"]:
            result = market
        elif url.path == "/api/trend/jobs/42/observations":
            if offline:
                return route.fulfill(status=503, body="{}")
            result = history
        elif url.path == "/api/trend/jobs/7/observations":
            pending.append(route)
            return
        elif url.path == "/api/trend/jobs/8/observations":
            result = {"reason": "unobserved", "company": "丙公司"}
        elif url.path == "/api/trend/skill-change-river":
            result = {"jobs": jobs, "windows": [], "job_count": len(jobs)}
        elif url.path == "/api/trend/skill-changes":
            result = [extra if query.get("job_id") == ["8"] else candidate]
        return route.fulfill(json={"success": True, "data": result})

    page.route("**/*", respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1})
    """)
    page.goto(os.getenv("TREND_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/") + "/#/trend")
    main = page.locator("main").first
    show = main.get_by_role("button", name=re.compile("^查看采集记录"))
    expect(show).to_be_visible()
    assert not any("/observations" in path for path in requested)
    article = main.locator('#xt-job-sources article').first
    original = article.get_by_role("link")
    expect(original).to_have_attribute("href", post["url"])
    expect(original).to_have_attribute("target", "_blank")
    article.scroll_into_view_if_needed()
    for target in (original, show):
        assert target.evaluate("""node => {
          const r = node.getBoundingClientRect()
          return r.height >= 44 && [r.top + 3, r.bottom - 3].every(y =>
              node.contains(document.elementFromPoint(r.left + r.width / 2, y)))
        }""")
    # Exercise a tap near the icon without allowing any real external navigation.
    original.evaluate("""node => node.addEventListener('click', e => {
        e.preventDefault(); node.dataset.opened = 'yes'
    }, {once:true})""")
    if width < 500:
        original.tap(position={"x": original.bounding_box()["width"] - 10, "y": 6})
        expect(original).to_have_attribute("data-opened", "yes")
        assert not any("/observations" in path for path in requested)
        show.tap(position={"x": 10, "y": 6})
    else:
        original.press("Enter")
        expect(original).to_have_attribute("data-opened", "yes")
        show.click()
    dialog = page.get_by_role("dialog", name="岗位历史变化")
    expect(dialog).to_contain_text("暂时无法读取")
    expect(dialog).not_to_contain_text("暂无")
    offline = False
    dialog.get_by_role("button", name="重试公开记录").click()
    events = dialog.get_by_role("list", name="同一条招聘的变化")
    expect(events.get_by_role("listitem")).to_have_count(2)
    expect(events).to_contain_text("研发实习生 → 测试工程师")
    expect(events).to_contain_text("未再提及 · JavaScript")
    expect(dialog).not_to_contain_text("薪资")
    expect(dialog.get_by_role("link")).to_have_attribute("href", post["url"])
    assert dialog.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    page.keyboard.press("Escape")
    expect(show).to_be_focused()
    main.get_by_role("button", name="技能变化", exact=True).click()
    detail = main.get_by_role("region", name="岗位差异详情")
    detail.get_by_text("其余 48 项新增提及").click()
    expect(detail.get_by_text(re.compile("工具55"))).to_be_visible()
    open_history = main.get_by_role("button", name="历史变化", exact=True)
    open_history.click()
    expect(dialog).to_contain_text("正在读取这条招聘")
    expect(dialog).to_contain_text("技能变化候选")
    page.keyboard.press("Escape")
    expect(open_history).to_be_focused()
    selector = main.get_by_label("技能演化岗位")
    selector.select_option("8")
    expect(detail).to_contain_text("数据分析师")
    open_history.click()
    expect(dialog).to_contain_text("尚未采集")
    assert pending
    for delayed in pending:
        delayed.fulfill(json={"success": True, "data": history})
    expect(dialog).not_to_contain_text("甲公司")
    expect(dialog).not_to_contain_text("工具55")
    expect(dialog).to_contain_text("丙公司")
    dialog.get_by_role("button", name="关闭").click()
    main.get_by_role("button", name=re.compile("运维工程师")).click()
    expect(selector).to_have_value("7")
    expect(detail).to_contain_text("运维工程师")
    main.get_by_role("button", name=re.compile("运维工程师")).click()
    expect(selector).to_have_value("")
    assert main.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    assert not any(path.startswith("/api/kg/jobs") for path in requested)
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for size in (320, 1440):
            exercise(chromium, size)
        chromium.close()
