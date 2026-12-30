"""Weekly charts, partial map failures and daily source selection on keyboard and touch."""
import os
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


def exercise(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 700}, has_touch=width < 500)
    errors, downloads = [], []
    initial_filters = []

    def filter_positions():
        return page.locator('main select').evaluate_all("""items => items.slice(0, 3).map(el => {
            const {left, top, width} = el.getBoundingClientRect()
            return [el.getAttribute('aria-label'), left, top, width]
        })""")

    page.on("pageerror", lambda error: errors.append(str(error)))
    samples = {"jobs": 12, "companies": 4, "salary_samples": 0, "median_salary_k": None}
    fixture = {"total_jobs": 12, "companies": 4, "salary_samples": 0, "families": ["人工智能应用与数据工程"],
               "skills": [{"name": f"工具{i}", "count": i} for i in range(12, 0, -1)],
               "cities": [dict(samples, city="郑州")], "city_options": ["郑州"],
               "provinces": [dict(samples, city="河南省"), dict(samples, city="北京市", jobs=5)],
               "province_cities": {"河南省": ["郑州"], "北京市": ["北京"]},
               "evidence": [], "evidence_total": 0, "unmapped_jobs": 0, "method": "本地样本"}

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if "china-provinces.paths" in url.path and route.request.resource_type == "fetch":
            downloads.append(url.path)
            if len(downloads) == 1:
                return route.fulfill(status=503, body="{}")
        if not url.path.startswith("/api/"):
            return route.continue_()
        query = parse_qs(url.query)
        show = url.path == "/api/trend/visuals" and query.get("part") == ["market"]
        if url.path == "/api/trend/visuals" and query.get("part") == ["github"]:
            daily = {"date": "2026-12-20", "repo_count": 2,
                     "repos": [{"source_id": "local/one", "url": "https://example.org/one",
                                "primary_language": " Python ", "topics": ["python", "AI"]},
                               {"source_id": "local/two", "url": "https://example.org/two",
                                "primary_language": "Go", "topics": ["python"]}],
                     "skills": [{"name": "python", "count": 2}, {"name": "Go", "count": 1}] +
                               [{"name": f"topic-{i}", "count": 1} for i in range(60)] +
                               [{"name": "z" * 50, "count": 1}]}
            return route.fulfill(json={"success": True, "data": {
                "repo_count": 2, "skills": [], "repos": [], "history": [
                    {"date": "2026-12-19", "repo_count": 1, "skills": [], "repos": []}, daily]}})
        if url.path == "/api/trend/visuals" and query.get("part") == ["weekly"]:
            return route.fulfill(json={"success": True, "data": [
                {"date": "2026-11-02", "observed_days": 7, "samples": 10, "counts": {"Java": 4}},
                {"date": "2026-11-09", "observed_days": 0, "samples": 0, "counts": {}},
                {"date": "2026-11-23", "observed_days": 1, "samples": 4, "counts": {"Java": 3}},
            ]})
        if show and not initial_filters:
            initial_filters.extend(filter_positions())
        return route.fulfill(json={"success": True, "data": fixture if show else []})

    page.route("**/*", respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1})
    """)
    origin = os.getenv("TREND_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/")
    page.goto(origin + "/#/trend")
    panel = page.locator("main section").filter(has=page.get_by_text("城市机会地图", exact=True))
    selector = panel.get_by_label("查看省级区域下的城市")
    expect(selector).to_be_attached()
    assert len(initial_filters) == 3
    assert filter_positions() == initial_filters, (initial_filters, filter_positions())
    assert not downloads
    slider = page.get_by_role("slider", name="查看统计周")
    expect(slider).to_have_value("2")
    java = page.get_by_role("button", name=re.compile("^Java"))
    expect(java).to_contain_text("75%")
    if width < 500:
        java.tap()
    else:
        java.press("Enter")
    expect(java).to_have_attribute("aria-pressed", "true")
    slider.press("ArrowLeft")
    expect(java).to_contain_text("—")
    slider.press("Home")
    expect(slider).to_have_attribute("aria-valuetext", "2026-11-02 起 · 10 条样本")
    expect(java).to_contain_text("40%")
    page.get_by_role("button", name="提及数量", exact=True).click()
    expect(java).to_contain_text("4")
    expect(java).not_to_contain_text("%")
    expect(java).to_have_attribute("aria-pressed", "true")
    java.click()
    expect(java).to_have_attribute("aria-pressed", "false")
    selector.scroll_into_view_if_needed()
    retry = panel.get_by_role("button", name="重试地图")
    expect(retry).to_be_visible()
    selector.select_option(value="河南省")
    city = panel.get_by_role("button", name="郑州", exact=True)
    expect(city).to_be_visible()
    retry.click()
    path = panel.get_by_role("button", name=re.compile("^河南省"))
    expect(path).to_have_attribute("aria-pressed", "true")
    selector.press("Tab")
    expect(path).to_be_focused()
    page.keyboard.press("ArrowLeft")
    beijing = panel.get_by_role("button", name=re.compile("^北京市"))
    expect(beijing).to_be_focused()
    expect(panel).to_contain_text("预览北京市 · 5条岗位 · 按回车选择")
    expect(selector).to_have_value("河南省")
    page.keyboard.press("Tab")
    expect(city).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(path).to_be_focused()
    page.keyboard.press("Tab")
    other = panel.get_by_role("img", name=re.compile("^浙江省"))
    other.dispatch_event("pointerenter", {"pointerType": "mouse"})
    expect(panel).to_contain_text("河南省 · 12条岗位")
    expect(selector).to_have_value("河南省")
    panel.get_by_role("button", name="薪资中位数", exact=True).click()
    expect(path).to_have_accessible_name("河南省 · 无有效样本")
    path.press("Enter")
    expect(selector).to_have_value("")
    path.press("Space")
    city.click()
    expect(page.get_by_label("工作城市", exact=True)).to_have_value("郑州")
    expect(selector).to_have_value("")
    assert len(downloads) == 2 and not errors, (downloads, errors)
    page.get_by_role("button", name="开源观察", exact=True).click()
    panel = page.locator("main section").filter(has=page.get_by_text("GitHub每日技术观察", exact=True))
    choice = panel.get_by_role("button", name="python：2个仓库", exact=True)
    if width < 500:
        choice.tap()
    else:
        choice.press("Space")
    expect(choice).to_have_attribute("aria-pressed", "true")
    panel.get_by_role("button", name="词云", exact=True).click()
    cloud = panel.get_by_label("GitHub每日技术标签词云")
    expect(cloud.locator("text").first).to_be_visible()
    expect(choice).to_have_attribute("aria-pressed", "true")
    panel.get_by_role("button", name=re.compile("查看 2 个已收录来源")).click()
    expect(panel.get_by_role("link", name=re.compile("^local"))).to_have_count(2)
    panel.get_by_role("button", name="回到标签 ↑").click()
    choice.press("Enter")
    expect(choice).to_have_attribute("aria-pressed", "false")
    panel.locator("summary").click()
    long_tag = panel.get_by_role("button", name=re.compile("^z{50}"))
    long_tag.click()
    expect(panel).to_contain_text("未保存该标签的仓库明细")
    assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    picker = panel.get_by_label("GitHub榜单日期")
    picker.select_option("2026-12-19")
    expect(panel).not_to_contain_text("清除选择")
    expect(panel).to_contain_text("当天没有")
    picker.select_option("2026-12-20")
    expect(cloud.locator("text").first).to_be_visible()
    expect(choice).to_have_attribute("aria-pressed", "false")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for size in (320, 1440):
            exercise(chromium, size)
        chromium.close()
