"""Headless UI acceptance against a local build and deterministic API/media fixtures."""
import json
import os
import threading
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect
ROOT = Path(__file__).resolve().parents[2]
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs): super().__init__(*args, directory=str(ROOT/'frontend/dist'), **kwargs)
    def log_message(self, *args): pass
server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'
output = Path(os.getenv('INTERVIEW_RESULTS', ROOT/'tmp/interview-ui'))
output.mkdir(parents=True, exist_ok=True)

def mock(route):
    path = urlparse(route.request.url).path
    data = {}
    if path == '/api/kg/explorer/employment':
        params = parse_qs(urlparse(route.request.url).query)
        if params.get('stage') == ['roles']:
            nodes = [{'id':'role:frontend','name':'Web前端开发','type':'Cluster','member_count':12}]
        else:
            nodes = [{'id':'nature:software','name':'软件研发','type':'Nature','member_count':30}]
        data = {'success':True,'data':{'ready':True,'nodes':nodes}}
    elif path == '/api/interview/bootstrap': data = {'target_role':'前端开发工程师','resume_title':'我的前端简历','profile_available':True,'skills':['React']}
    elif path == '/api/interview/voice/status': data = {'configured':False}
    elif path == '/api/interview/audio/status': data = {'configured':True,'speaker_configured':True}
    elif path == '/api/interview/audio/session' and route.request.method == 'POST':
        data = {'session_id':'offline', 'challenge_id':'challenge', 'phrase':'我正在参加星图面试。星光，阳光，河流，森林，苹果。','enrolled':False}
    elif path == '/api/interview/audio/verify':
        assert route.request.post_data_buffer.startswith(b'RIFF')
        from urllib.parse import unquote
        transcript = unquote(route.request.headers['x-interview-transcript'])
        data = {'accepted':True,'text':transcript,'reason':''}
    elif path == '/api/interview/warmup':
        assert route.request.post_data_json in ({'role': '前端开发工程师'}, {'role': 'Web前端开发'})
        data = {'questions': [{'title': '页面首次加载很慢，你会如何定位？', 'hint': '网络瀑布'}]}
    elif path == '/api/interview/prepare': data = {'context_id':'offline-context','target_questions':7,'resume_title':'我的前端简历','job_evidence_count':3,'question_bank_count':5}
    elif path == '/api/interview/conversation':
        body = route.request.post_data_json
        previous = max([t.get('main_index',0) for t in body['history']] or [0])
        index = min(previous+1,7)
        text = f'你的回答提到了实践。第{index}道问题，请介绍你如何定位问题。'
        events = [{'type':'context','main_index':index,'target_questions':7,'focus':'项目实践','complete':previous>=7}, {'type':'delta','text':text}, {'type':'sentence','text':text}, {'type':'done'}]
        route.fulfill(content_type='application/x-ndjson', body=''.join(json.dumps(e,ensure_ascii=False)+'\n' for e in events)); return
    elif path == '/api/interview/report':
        body = route.request.post_data_json
        data = {'summary':'你完成了本次练习。','items':[{'index':i+1,'quote':t['answer'][:10],'strength':'描述了实践','improvement':'补充验证结果','outline':'背景、行动、结果'} for i,t in enumerate(body['history'])], 'notice':'AI练习反馈'}
    else: data = {'success':True,'data':[]}
    route.fulfill(json=data)

try:
    with sync_playwright() as p:
        exe = os.getenv('CHROMIUM_PATH', r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
        browser = p.chromium.launch(executable_path=exe, headless=True, args=['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'])
        page = browser.new_page(viewport={'width':1440,'height':1000})
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
        page.route(origin + '/api/**', mock)
        page.add_init_script("localStorage.setItem('xingtu_token','offline-test');localStorage.setItem('xingtu_role','jobseeker');localStorage.setItem('xingtu_user',JSON.stringify({id:11,role:'jobseeker'}))")
        page.add_init_script(path=Path(__file__).with_name('interview_devices.js'))

        def button(name):
            return page.get_by_role('button', name=name, exact=True)

        def say(text, seconds):
            page.wait_for_function('!!interviewQA.asr', timeout=15000)
            assert page.evaluate('interviewQA.processed')
            page.evaluate("([s,n]) => interviewQA.say(s,n)", [text,seconds])

        page.route(origin + '/api/interview/audio/status', lambda r: r.fulfill(
            json={'configured': False, 'speaker_configured': False}), times=1)
        page.goto(origin+'/#/interview')
        preview = button('先看练习题')
        expect(page.get_by_role('textbox', name='目标岗位')).to_have_value('前端开发工程师')
        expect(button('声音设置')).to_have_count(0)
        expect(button('同意本次声音核验并检查设备')).to_have_count(0)
        preview.click()
        practice = page.get_by_role('dialog', name='面试练习题')
        expect(practice).to_contain_text('页面首次加载')
        expect(practice.get_by_text('网络瀑布')).to_be_hidden()
        practice.locator('summary').last.click()
        expect(practice.get_by_text('网络瀑布')).to_be_visible()
        page.keyboard.press('Escape')
        expect(preview).to_be_focused()
        button('重新检查服务').click()
        consent = button('同意本次声音核验并检查设备')
        expect(consent).to_be_visible()
        expect(page.get_by_text('我的前端简历',exact=True)).to_be_visible()
        assert page.evaluate('interviewQA.cameraCalls + interviewQA.micCalls') == 0
        button('从岗位图谱选择').click()
        page.get_by_role('button', name='软件研发').click()
        page.get_by_role('button', name='Web前端开发').click()
        expect(page.get_by_role('textbox', name='目标岗位')).to_have_value('Web前端开发')
        assert page.get_by_placeholder('粘贴与目标岗位相关的项目经历或岗位要求，无需填写姓名、电话等个人信息。').count()==0
        page.screenshot(path=str(output/'setup.png'))
        consent.click()
        phrase = '我正在参加星图面试。星光，阳光，河流，森林，苹果。'
        say(phrase, 5.8)
        expect(button('开始面试 · 自动准备资料')).to_be_enabled(timeout=16000)
        button('开始面试 · 自动准备资料').click()
        preview = page.locator('video[aria-label="我的画面"]')
        expect(page.get_by_text('你的回答提到了实践。第1道问题，请介绍你如何定位问题。',exact=True)).to_be_visible()
        assert preview.evaluate('(v)=>!!v.srcObject')
        initial_height = preview.bounding_box()['height']
        assert initial_height >= 300
        button('缩小我的画面').click()
        assert preview.bounding_box()['height'] < initial_height
        button('放大我的画面').click()
        button('暂停麦克风').click()
        page.wait_for_function('!interviewQA.asr && interviewQA.tracks.filter(t => t.kind === "audio").every(t => !t.enabled)')
        button('恢复麦克风').click()
        page.screenshot(path=str(output/'room.png'))
        assert page.get_by_role('textbox',name='文字回答').count() == 0
        for i in range(1,8):
            expect(page.get_by_role('region',name='面试官字幕')).to_be_visible()
            say(f'我通过日志和压测验证改进，这是第{i}次实践。',2.8)
            if i<7:
                expect(page.get_by_text(f'你的回答提到了实践。第{i+1}道问题，请介绍你如何定位问题。',exact=True)).to_be_visible(timeout=15000)
        expect(page.get_by_text('面试完成，看看你的练习反馈',exact=True)).to_be_visible(timeout=15000)
        expect(page.get_by_role('article')).to_have_count(7)
        assert page.evaluate('interviewQA.tracks.every(t=>t.readyState==="ended")')
        page.screenshot(path=str(output/'report.png'))
        button('再练一次').click()
        button('留在这里').click()
        expect(page.get_by_role('article')).to_have_count(7)
        button('再练一次').click()
        button('离开并清除').click()
        page.set_viewport_size({'width':390,'height':844})
        expect(consent).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.evaluate('interviewQA.deny=true')
        consent.click()
        page.set_viewport_size({'width': 320, 'height': 660})
        denial = page.get_by_role('alert')
        expect(denial).to_contain_text('权限')
        assert denial.evaluate("""el => {
          const r = el.getBoundingClientRect()
          return r.top >= 0 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))
        }""")
        attempts = page.evaluate('interviewQA.cameraCalls + interviewQA.micCalls')
        denial.get_by_role('button', name='先看练习题，无需开麦').click()
        expect(practice).to_contain_text('页面首次加载')
        button('返回').click()
        assert attempts == page.evaluate('interviewQA.cameraCalls + interviewQA.micCalls')
        assert not errors, errors
        browser.close()
    print('PASS: explicit consent, role selection, real local RNNoise and presence detection, seven answers, report, device cleanup and mobile denial')
finally:
    server.shutdown()
