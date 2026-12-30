"""Drive the existing resume editor through a local preview with an in-memory revision store."""
import os
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


FIRST_FIELDS = {
    "education": ("教育背景", "学校"), "work_experience": ("工作经历", "公司"),
    "projects": ("项目经历", "项目名称"), "skills": ("技能分类", "分类名称"),
    "certifications": ("资格证书", "证书名"), "github": ("GitHub 仓库", "仓库 URL"),
    "languages": ("语言", "语言"), "custom": ("自定义条目", "标题"), "qr_codes": ("二维码", "标签"),
}


def open_editor(browser, width, *, dark=False, reduced=False):
    page = browser.new_page(viewport={"width": width, "height": 800}, has_touch=width < 500,
                            reduced_motion="reduce" if reduced else "no-preference")
    page.set_default_timeout(4500)
    errors, writes = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    kinds = ["personal_info", "summary", *FIRST_FIELDS]
    document = dict(id=123, title="多行编辑", revision=1, template_key="classic", language="zh",
                    sections=[dict(id=i, section_type=kind, visible=True, sort_order=i,
                                   content={"source": "original"}) for i, kind in enumerate(kinds, 1)])

    def respond(route):
        req = route.request
        url = urlsplit(req.url)
        if url.hostname not in {"localhost", "127.0.0.1"}:
            return route.abort()
        if not url.path.startswith("/api/"):
            return route.continue_()
        data = []
        if url.path == "/api/resume-center/123":
            if req.method == "PUT":
                body = req.post_data_json
                if body.pop("expected_revision") != document["revision"]:
                    errors.append("stale revision")
                    return route.fulfill(status=409, json={"success": False})
                writes.append(body)
                document.update(body, revision=document["revision"] + 1)
            data = document
        return route.fulfill(json={"success": True, "data": data, "profile": {}})

    page.route("**/*", respond)
    page.add_init_script("""
        localStorage.xingtu_role = 'jobseeker'
        localStorage.xingtu_token = 'fixture'
        localStorage.xingtu_user = JSON.stringify({role:'jobseeker', id:1})
        localStorage.xingtu_theme = '%s'
    """ % ("dark" if dark else "light"))
    origin = os.getenv("EDITOR_TEST_ORIGIN", "http://127.0.0.1:5173").rstrip("/")
    page.goto(origin + "/#/resume-center?resumeId=123")
    expect(page.locator(".editor-section")).to_have_count(len(kinds))
    return page, writes, errors


def button(view, name):
    return view.get_by_role("button", name=name, exact=True)


def populate(page):
    for name, field in FIRST_FIELDS.values():
        button(page, "+ 添加" + name).click()
        first = page.locator(".editor-item").get_by_label(field, exact=True)
        expect(first).to_be_focused()
        first.fill(name + "甲")
    page.locator(".editor-fields").get_by_role("textbox", name="个人简介", exact=True).fill("我在学习数据分析。")


def exercise(browser, width):
    page, writes, errors = open_editor(browser, width, dark=width == 375, reduced=width == 320)
    populate(page)
    editor = page.locator(".resume-editor")
    fields = page.locator(".editor-fields")
    expect(editor.locator(".editor-item")).to_have_count(len(FIRST_FIELDS))
    assert not editor.evaluate("""root => [...root.querySelectorAll('input,select,textarea')]
        .some(e => e.offsetHeight && !e.labels?.length && !e.getAttribute('aria-label'))""")
    assert not editor.evaluate("""root => [...root.querySelectorAll('.editor-item, .editor-toolbar, .editor-section')]
        .some(e => e.scrollWidth > e.clientWidth + 1)""")

    # Warnings stay with the field without renaming it or discarding the draft.
    for label in ("仓库 URL", "项目链接", "证书链接(选填)", "作品网址"):
        address = fields.get_by_label(label, exact=True)
        address.fill("https://user:private-draft@example.org")
        expect(address).to_have_attribute("aria-invalid", "true")
        expect(address).to_have_accessible_description("此网址仅保留在草稿里。请填写完整的 http 或 https 网址，去掉账号和密码。")
        address.fill("https://example.org/proof")
        expect(address).to_have_attribute("aria-invalid", "false")
        expect(address).to_have_accessible_description("")
    # Enter while committing a Chinese character must not insert a new line.
    def skill(i):
        return fields.get_by_label("技能 " + str(i), exact=True)

    add = button(page, "+ 添加技能")
    add.click()
    expect(skill(1)).to_be_focused()
    add.click()
    skill(1).fill("SQL")
    skill(1).dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    expect(skill(2)).to_have_count(0)
    skill(1).press("Enter")
    expect(skill(2)).to_be_focused()
    skill(2).evaluate("""el => {
        const data = new DataTransfer()
        data.setData('text/plain', 'C++\\nReact Native\\nPython')
        el.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}))
    }""")
    expect(skill(4)).to_be_focused()
    button(page, "撤销").click()
    expect(skill(2)).to_have_value("")
    expect(skill(3)).to_have_count(0)
    button(page, "重做").click()
    expect(skill(3)).to_have_value("React Native")
    button(page, "删除技能 2").click()
    expect(skill(2)).to_have_value("React Native")
    expect(skill(2)).to_be_focused()
    button(page, "撤销").click()
    expect(skill(2)).to_have_value("C++")

    def content(kind):
        return next(s["content"] for s in writes[-1]["sections"] if s["section_type"] == kind)

    def saved():
        expect(page.locator(".save-state")).to_have_attribute("data-state", "saved")

    work = page.get_by_role("group", name="工作经历 1", exact=True)
    end = work.get_by_label("结束时间", exact=True)
    end.fill("2025-08")
    current = work.get_by_label("至今")
    current.check()
    expect(end).to_be_disabled()
    saved()
    assert content("work_experience")["items"][0]["endDate"] is None
    current.uncheck()
    expect(end).to_have_value("2025-08")
    button(work, "+ 添加亮点").click()
    work.get_by_label("亮点 1", exact=True).fill("梳理岗位信息")
    button(page, "+ 添加项目经历").click()
    fields.get_by_label("项目名称").nth(1).fill("项目乙")
    button(page, "上移项目经历 2").click()
    expect(fields.get_by_label("项目名称").first).to_have_value("项目乙")
    delete = button(page, "删除项目经历 1")
    delete.click()
    dialog = page.get_by_role("dialog", name="删除项目经历 1")
    expect(button(dialog, "取消")).to_be_focused()
    page.keyboard.press("Escape")
    expect(delete).to_be_focused()
    expect(fields.get_by_label("项目名称")).to_have_count(2)
    delete.click()
    button(dialog, "确认删除").click()
    expect(fields.get_by_label("项目名称")).to_have_count(1)
    button(page, "撤销").click()
    expect(fields.get_by_label("项目名称")).to_have_count(2)
    rename = button(page, "重命名个人简介模块")
    rename.click()
    heading = page.get_by_label("模块名称", exact=True)
    heading.fill("求职方向")
    heading.press("Enter")
    expect(button(page, "重命名求职方向模块")).to_be_focused()
    expect(page.locator(".editor-panes > aside").first.locator("button[draggable=true]").nth(1)).to_have_text("求职方向")
    button(page, "撤销").click()
    rename.click()
    expect(heading).to_have_value("个人简介")
    heading.fill("不保留")
    heading.press("Escape")
    expect(rename).to_be_focused()
    button(page, "删除个人简介模块").click()
    button(page.get_by_role("dialog"), "确认删除").click()
    expect(fields.get_by_role("textbox", name="个人简介", exact=True)).to_have_count(0)
    expect(page.locator('[data-section-id="3"]')).to_be_focused()
    button(page, "撤销").click()
    saved()

    assert content("skills")["categories"][0]["skills"] == ["SQL", "C++", "React Native", "Python"]
    assert content("work_experience")["items"][0]["highlights"] == ["梳理岗位信息"]
    assert all(content(kind)["source"] == "original" for kind in FIRST_FIELDS)
    page.reload()
    expect(fields.get_by_label("项目名称").first).to_have_value("项目乙")
    expect(fields.get_by_role("textbox", name="个人简介", exact=True)).to_have_value("我在学习数据分析。")
    expect(end).to_have_value("2025-08")
    expect(fields.get_by_label("仓库 URL", exact=True)).to_have_value("https://example.org/proof")
    expect(skill(4)).to_have_value("Python")
    if width < 1000:
        button(page, "模块").click()
    sidebar = page.locator(".editor-panes > aside").first
    button(sidebar, "工作经历").press("Enter")
    expect(page.locator('[data-section-id="4"]')).to_be_focused()
    if width < 1000:
        button(page, "模块").click()
    button(sidebar, "添加自定义模块").click()
    expect(page.locator(".editor-section").last).to_be_focused()
    button(page, "撤销").click()
    if width == 1440:
        moved = button(sidebar, "个人简介")
        target = button(sidebar, "工作经历")
        moved.drag_to(target, target_position={"x": 15, "y": 25})
        entries = sidebar.locator("button[draggable=true]")
        expect(entries.nth(3)).to_have_text("个人简介")
        button(page, "撤销").click()
        expect(entries.nth(1)).to_have_text("个人简介")
    saved()
    assert not errors, errors
    page.close()


def recover_draft(browser, width):
    page, _, errors = open_editor(browser, width, dark=width == 375, reduced=width == 320)
    posts, checks = [], []

    def recover(route):
        req = route.request
        path = urlsplit(req.url).path
        if path.endswith("/generate-context"):
            return route.fulfill(json={"success": True, "data": {
                "targetPosition": "开发实习", "sourceResume": {"id": 123, "title": "原件"},
                "fullName": "小林", "skills": ["SQL"], "hasMaterial": True,
            }})
        if path.endswith("/generate"):
            posts.append(req.post_data_json)
            return route.abort()
        checks.append((req.method, path.rsplit("/", 1)[1]))
        if len(checks) == 1:
            return route.fulfill(json={"success": False, "error": {"code": "GENERATING", "message": "正在处理"}})
        return route.fulfill(json={"success": True, "polished": True, "recovered": True, "data": {
            "id": 124, "title": "已找回的草稿", "revision": "saved", "template_key": "classic", "language": "zh",
            "sections": [{"id": 1, "title": "个人信息", "visible": 1, "sort_order": 0,
                          "section_type": "personal_info", "content": {"fullName": "小林"}}],
        }})

    page.route("**/api/resume-center/generate**", recover)
    page.goto(page.url.split("#")[0] + "#/resume-center?compose=profile")
    target = page.locator("#compose-job")
    expect(target).to_have_value("开发实习")
    skill = page.get_by_label("添加技能", exact=True)
    skill.click()
    page.set_viewport_size({"width": width, "height": 336})
    page.wait_for_function("""() => {
        const f = document.activeElement
        if (f?.getAttribute('aria-label') !== '添加技能') return false
        const r = f.getBoundingClientRect()
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === f
    }""")
    page.set_viewport_size({"width": width, "height": 800})
    page.locator(".compose-polish input").check()
    button(page, "生成简历").evaluate("b => { b.click(); b.click() }")
    expect(button(page, "查看结果")).to_be_visible()
    target.fill("其他方向")
    expect(button(page, "生成简历")).to_be_visible()
    target.fill("开发实习")
    button(page, "查看结果").click()
    expect(page.get_by_label("简历标题", exact=True)).to_have_value("已找回的草稿")
    assert len(posts) == 1 and posts[0]["polish"]
    assert checks == [("GET", posts[0]["request_id"])] * 2
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        for size in (320, 375, 1440):
            exercise(chrome, size)
            recover_draft(chrome, size)
        chrome.close()
