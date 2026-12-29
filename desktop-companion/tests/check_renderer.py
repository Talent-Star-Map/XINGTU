"""Run after node desktop-companion/build.mjs with Python Playwright installed."""
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT.parent / 'frontend/public/mascot/xiaoxing'
ORIGIN = 'http://127.0.0.1:15177'


def exercise(browser, width, height, quiet):
    page = browser.new_page(viewport={'width': width, 'height': height},
                            reduced_motion='reduce' if quiet else 'no-preference',
                            color_scheme='dark' if quiet else 'light')
    page.set_default_timeout(6000)
    errors, attempts = [], []
    page.on('pageerror', lambda err: errors.append(str(err)))

    def serve(route):
        url = route.request.url
        if not url.startswith(ORIGIN + '/'):
            return route.abort()
        path = urlsplit(url).path
        base, tail = (ASSETS, path[6:]) if path.startswith('/pack/') else (ROOT / 'dist', path[1:])
        target = (base / tail).resolve()
        if not target.is_relative_to(base) or not target.is_file():
            return route.fulfill(status=404)
        attempts.append(tail)
        if tail == 'motion.json' and attempts.count(tail) == 1:
            return route.fulfill(status=503)
        route.fulfill(path=target)

    page.route('**/*', serve)
    page.add_init_script("""
        window.moves = []
        window.xiaoxingDesktop = {
          config: async()=>({assetBase:location.origin+'/pack/',manifest:location.origin+'/pack/motion.json',
            review:false,diagnostics:false,size:'medium',bounds:{x:16,width:innerWidth},workArea:{x:0,width:1440}}),
          moveBy:()=>{}, drag:(phase,p)=>moves.push([phase,p?.x,p?.y]), passthrough:()=>{},
          size:()=>{}, hide:()=>{}, quit:()=>{}, openStarMap:async()=>false, corner:()=>{}
        }
    """)
    page.goto(ORIGIN + '/index.html')
    body = page.locator('body')
    expect(body).to_have_attribute('data-phase', 'unavailable')
    pet = page.locator('#character')
    pet.focus()
    page.keyboard.press('Enter')
    page.locator('#retry').click()
    if quiet:
        expect(body).to_have_attribute('data-phase', 'stopped')
        assert not any(name.endswith('.webm') for name in attempts)
        expect(page.locator('#pause')).to_be_disabled()
        page.emulate_media(reduced_motion='no-preference')
    expect(body).to_have_attribute('data-phase', 'playing')
    expect(page.locator('#retry')).to_be_hidden()
    expect(page.locator('#close')).to_be_focused()
    assert page.locator('#panel').evaluate("""p=>{
        const r=p.getBoundingClientRect()
        return r.top>=0 && r.bottom<=innerHeight && p.scrollHeight<=p.clientHeight
    }""")
    page.keyboard.press('Escape')
    expect(pet).to_be_focused()
    page.wait_for_timeout(220)
    box = pet.bounding_box()
    x = box['x'] + box['width']/2
    y = box['y'] + box['height']/2
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x+35,y-12,steps=4)
    page.mouse.up()
    calls = page.evaluate('moves')
    assert calls[0][0] == 'start' and calls[-1][0] == 'end'
    assert calls[-2][1] - calls[0][1] == 35 and calls[-2][2] - calls[0][2] == -12
    expect(page.locator('#panel')).to_be_hidden()
    page.emulate_media(reduced_motion='reduce')
    expect(page.locator('#pause')).to_be_disabled()
    page.wait_for_function("Array.from(document.querySelectorAll('video')).every(v => v.paused)")
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'))
        for dimensions in [(300, 660, False), (500, 500, True)]:
            exercise(chromium, *dimensions)
        chromium.close()
