"""Real-browser smoke and responsive layout audit; never logs household values."""
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from urllib.parse import urlsplit

URL = os.environ.get("SITE_URL", "https://epicman1997.github.io/nashe-svitlo/")
LOCATIONS = ("dacha", "home", "solovky", "naumenky")
VIEWPORTS = ((320, 700), (390, 844), (768, 1024), (1440, 900))

def check_layout(page, label):
    metrics = page.evaluate("""() => ({
        width: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
        broken: [...document.images].filter(i => i.complete && !i.naturalWidth).length,
        invalidLinks: [...document.querySelectorAll('a[href]')].filter(a => !['https:','http:'].includes(a.protocol)).length
    })""")
    assert metrics["content"] <= metrics["width"] + 2, f"{label}: horizontal overflow {metrics['content']-metrics['width']}px"
    assert not metrics["broken"], f"{label}: broken images"
    assert not metrics["invalidLinks"], f"{label}: unsafe link protocol"
    print(f"LAYOUT {label} width={metrics['width']} overflow={max(0,metrics['content']-metrics['width'])} broken_images={metrics['broken']}", flush=True)

def audit(browser, width, height):
    context = browser.new_context(viewport={"width": width, "height": height}, is_mobile=width<500,
                                  has_touch=width<500, device_scale_factor=1, timezone_id="Europe/Kyiv")
    page = context.new_page()
    errors = []
    def on_error(e):
        # Log error class and safe line/column references, not arbitrary data.
        msg = str(e.message)
        known = re.match(r"Cannot read properties of (null|undefined) \\(reading '[A-Za-z0-9_]{1,40}'\\)", msg)
        frames = re.findall(r"(?:index\\.html|ecoflow(?:-live)?\\.js|nashe-svitlo/):[0-9]+:[0-9]+", e.stack or "")
        errors.append("uncaught_javascript:"+e.name+":"+ (known.group(0) if known else "runtime error")+":"+",".join(frames[:3]))
    page.on("pageerror", on_error)
    page.on("console", lambda m: errors.append("content_security_policy") if m.type=="error" and ("Content Security Policy" in m.text or "violates the following" in m.text) else None)
    response = page.goto(URL, wait_until="domcontentloaded", timeout=30000)
    assert response and response.ok, "App HTML unavailable"
    expect(page.locator("#clock")).not_to_have_text("--:--:--", timeout=15000)
    expect(page.locator("#display .graph")).to_be_visible(timeout=15000)
    expect(page.locator("meta[http-equiv='Content-Security-Policy']")).to_have_count(1)
    for key in LOCATIONS:
        page.locator("#locationButton").click()
        page.locator(f'#locationMenu [data-location="{key}"]').click()
        expect(page.locator("#locationMenu")).to_be_hidden()
        expect(page.locator("#display .graph")).to_be_visible()
        expect(page.locator("#ecoflow")).to_be_visible()
        check_layout(page, f"{width}/{key}/today")
        details = page.locator("#scheduleDetailsHost details")
        if details.count():
            details.locator("summary").click()
            expect(details).to_have_attribute("open", "")
            check_layout(page, f"{width}/{key}/sources")
            details.locator("summary").click()
        page.locator("#changes > summary").click()
        check_layout(page, f"{width}/{key}/changes")
        page.locator("#changes > summary").click()
    tomorrow = page.locator('[data-tab="tomorrow"]')
    if tomorrow.is_enabled():
        tomorrow.click()
        expect(tomorrow).to_have_attribute("aria-selected", "true")
        check_layout(page, f"{width}/tomorrow")
        page.locator('[data-tab="today"]').click()
    page.locator("#locationButton").focus()
    page.keyboard.press("Enter")
    expect(page.locator("#locationMenu")).to_be_visible()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Escape")
    expect(page.locator("#locationButton")).to_be_focused()
    page.locator("#viewMenuToggle").click()
    page.locator('[data-site-view="statistics"]').click()
    expect(page.locator("#seasonPanel")).to_be_visible()
    expect(page.locator("#historyLocation option").first).to_be_attached(timeout=15000)
    for key in LOCATIONS:
        page.locator("#historyLocation").select_option(key)
        check_layout(page, f"{width}/{key}/statistics")
    page.locator("#viewMenuToggle").click()
    page.locator('[data-site-view="schedule"]').click()
    expect(page.locator("#scheduleLayout")).to_be_visible()
    # Wait for the service worker to install without requiring an actual outage.
    if page.evaluate("() => 'serviceWorker' in navigator"):
        page.wait_for_function("async () => !!(await navigator.serviceWorker.getRegistration())", timeout=15000)
    assert not errors, f"Browser runtime errors: {sorted(set(errors))}"
    context.close()
    print(f"BROWSER_PASS {width}x{height}", flush=True)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel="chrome", args=["--no-sandbox"])
        failures = []
        for w,h in VIEWPORTS:
            try:
                audit(browser,w,h)
            except Exception as exc:
                failures.append(f"{w}x{h}")
                print(f"BROWSER_FAILURE {w}x{h}: {type(exc).__name__} {str(exc)[:300]}", flush=True)
        browser.close()
        if failures:
            raise AssertionError("Failed browser viewports: "+", ".join(failures))
if __name__=="__main__":
    main()
