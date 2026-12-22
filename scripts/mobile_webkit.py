"""Mobile WebKit regression checks. Does not emulate installation or native iOS."""
import json
import shutil
import tempfile
import threading
from datetime import datetime, timedelta
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

from playwright.sync_api import sync_playwright
from harden_app_shell import harden_html, prepare_css
from offline_audit import Handler


def fixture(root):
    now = datetime.now(ZoneInfo("Europe/Kyiv"))
    days = {}
    for offset in (0, 1):
        day = str(now.date() + timedelta(days=offset))
        days[day] = dict(date=day, status="normal", sources=[], outages=[])
    names = dict(dacha="Дача", home="Дім", solovky="Соловки", naumenky="Науменки")
    locations = {key: dict(name=name, group="1.1", days=days, logs=[])
                 for key, name in names.items()}
    data = dict(updated_at=now.isoformat(), days=days, logs=[], locations=locations)
    (root/"data.json").write_text(json.dumps(data))
    (root/"ecoflow-live-config.json").write_text('{"enabled":false}')
    html = root/"index.html"
    html.write_text(harden_html(html.read_text()))
    return prepare_css(root)


def compare_styles(browser, styles):
    """Require the same ordered CSS rules before and after packaging."""
    page = browser.new_page()
    try:
        count = page.evaluate("""([source, built]) => {
            const rules = css => {
                const style = document.createElement('style');
                style.textContent = css;
                document.head.append(style);
                const result = Array.from(style.sheet.cssRules, rule => rule.cssText);
                style.remove();
                return result;
            };
            const before = rules(source), after = rules(built);
            if (!before.length || JSON.stringify(before) !== JSON.stringify(after))
                throw new Error('Published stylesheet changed CSS rules');
            return before.length;
        }""", list(styles))
        print(f"Verified {count} CSS rules")
    finally:
        page.close()


def check_layout(page, width, height):
    page.set_viewport_size(dict(width=width, height=height))
    page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(()=>r(true))))")
    size = page.evaluate("[innerWidth,document.documentElement.scrollWidth]")
    assert size[0] == width and size[1] <= width + 1, (width, height, size)


def check(browser, url, width, height, standalone):
    ctx = browser.new_context(is_mobile=True, has_touch=True, device_scale_factor=3,
                              timezone_id="Europe/Kyiv", viewport=dict(width=width, height=height))
    ctx.set_default_timeout(10000)
    ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    if standalone:
        ctx.add_init_script("Object.defineProperty(navigator,'standalone',{value:true})")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)[:100]))
    page.goto(url, wait_until="domcontentloaded")
    page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
    check_layout(page, width, height)
    trigger = page.locator("#metricInfoTrigger")
    tooltip = page.locator("#metricInfoTooltip")
    trigger.tap()
    tooltip.wait_for(state="visible")
    assert "Збіг із графіком" in tooltip.inner_text()
    box = tooltip.bounding_box()
    assert box and box["x"] >= 0 and box["x"] + box["width"] <= width + 1, box
    trigger.tap()
    tooltip.wait_for(state="hidden")
    assert trigger.get_attribute("aria-expanded") == "false"
    for tab in ("tomorrow", "today"):
        button = page.locator(f'[data-tab="{tab}"]')
        button.tap()
        assert button.get_attribute("aria-selected") == "true"
    for key in ("home", "solovky", "naumenky", "dacha"):
        page.locator("#locationButton").tap()
        option = page.locator(f'button[data-location="{key}"]')
        label = option.inner_text().split()[0]
        option.tap()
        page.locator("#locationButton").filter(has_text=label).wait_for()
        check_layout(page, width, height)
    for view, panel in (("statistics", "#seasonPanel"), ("schedule", "#scheduleLayout")):
        page.locator("#viewMenuToggle").tap()
        page.locator(f'button[data-site-view="{view}"]').tap()
        page.locator(panel).wait_for()
        check_layout(page, height, width)
        check_layout(page, width, height)
    page.reload(wait_until="domcontentloaded")
    page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
    language = page.locator("#languageToggle")
    language.tap()
    assert page.locator("html").get_attribute("lang") == "en"
    page.locator("#powerNow").filter(has_text="Power on").wait_for()
    trigger.tap()
    tooltip.wait_for(state="visible")
    assert "Schedule match" in tooltip.inner_text()
    # No live network in this fixture. Exercise the real dashboard update and
    # language observer while help is open, including clearing a stale hint.
    page.evaluate("""() => {
      const before = window.NasheSvitloEcoFlowLive;
      window.NasheSvitloEcoFlowLive = {...before, actual: () => ({locations:{dacha:{days:{}}}})};
      window.dispatchEvent(new Event('svitlo:actual-update'));
    }""")
    hint = page.locator("#observationCoverage")
    if page.evaluate("new Date().getHours() + new Date().getMinutes() > 0"):
        assert "Data covers 0%" in hint.inner_text()
    page.evaluate("""() => {
      window.NasheSvitloEcoFlowLive = {...window.NasheSvitloEcoFlowLive, actual: () => null};
      window.dispatchEvent(new Event('svitlo:actual-update'));
    }""")
    assert hint.text_content() == ""
    trigger.tap()
    page.locator('[data-tab="tomorrow"]').tap()
    page.locator("#locationButton").tap()
    page.locator('[data-location="naumenky"]').tap()
    page.locator("#locationLabel").filter(has_text="Naumenko").wait_for()
    check_layout(page, 320, height)
    location = page.locator("#locationButton").bounding_box()
    clock = page.locator("#clock").bounding_box()
    toggle = language.bounding_box()
    assert location["x"] + location["width"] <= clock["x"]
    assert clock["x"] + clock["width"] <= toggle["x"]
    assert toggle["x"] + toggle["width"] >= 300
    assert abs(toggle["y"] - location["y"]) < 5
    page.goto(url)
    assert page.locator("html").get_attribute("lang") == "en"
    language.tap()
    assert page.locator("html").get_attribute("lang") == "uk"
    assert page.locator('[data-tab="today"]').inner_text() == "Сьогодні"
    page.goto(url + "?lang=en")
    assert page.locator("html").get_attribute("lang") == "en"
    assert not errors, errors
    ctx.close()
    print("PASS mobile WebKit", width, height, "standalone flag", standalone, flush=True)


def check_case_study(browser, url):
    context = browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 375, "height": 760})
    try:
        page = context.new_page()
        errors, requests = [], []
        page.on("pageerror", lambda error: errors.append(type(error).__name__))
        page.on("request", lambda req: requests.append(req.resource_type))
        page.goto(url + "case-study/")
        assert "22:00" in page.locator("#verdict").inner_text()
        assert "14h" in page.locator("#impact").inner_text()
        page.locator(".demo summary").tap()
        for width in (320, 390, 1024):
            page.locator('input[value="complete"]').tap()
            for timing, hour in (("late", "22:00"), ("scheduled", "20:00"), ("early", "19:45")):
                page.locator(f'input[value="{timing}"]').tap()
                assert hour in page.locator("#verdict").inner_text()
            check_layout(page, width, 800)
            for mode, agreement in (("offline", "N/A"), ("complete", "96.8%"), ("gap", "96.7%")):
                page.locator(f'input[value="{mode}"]').tap(timeout=4000)
                assert page.locator("#agreement").inner_text() == agreement
                assert page.locator("#actual i").first.bounding_box()["width"] > 0
        assert not errors and not set(requests).intersection({"fetch", "xhr", "websocket"})
        print("PASS demo across three widths, outage timings and coverage states")
    finally:
        context.close()


def check_midnight_resume(browser, url, root, cached=False):
    """Exercise a synthetic visibility change, not an iOS process suspension."""
    ctx = browser.new_context(is_mobile=True, has_touch=True, timezone_id="Europe/Kyiv",
                              viewport={"width": 375, "height": 667}, service_workers="block")
    try:
        ctx.set_default_timeout(8000)
        ctx.add_init_script("""Object.defineProperty(navigator,'standalone',{value:true});
            Object.defineProperty(document,'visibilityState',{get:()=>window.testVisibility||'visible'});""")
        ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
        initial = json.loads((root/"data.json").read_text())
        first, second = sorted(initial["days"])
        start = datetime.fromisoformat(first+"T23:45:00").replace(tzinfo=ZoneInfo("Europe/Kyiv"))
        end = start + timedelta(hours=6)
        initial.update(today_date=first, tomorrow_date=second, updated_at=start.isoformat())
        refreshed = json.loads(json.dumps(initial))
        refreshed.update(today_date=second, tomorrow_date=str(end.date()+timedelta(days=1)),
                         updated_at=end.isoformat())
        refreshed["locations"]["home"]["days"][second]["outages"] = [["05:00", "07:00"]]
        payload = initial
        ctx.route("**/data.json*", lambda r: r.fulfill(json=payload))
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)[:100]))
        page.clock.set_fixed_time(start)
        page.goto(url, wait_until="domcontentloaded")
        page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
        page.locator("#locationButton").tap()
        page.locator('button[data-location="home"]').tap()
        page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
        page.evaluate("""() => {window.testVisibility='hidden';
            document.dispatchEvent(new Event('visibilitychange'))}""")
        payload = refreshed
        page.clock.set_fixed_time(end)
        assert page.locator("#kyivTime").inner_text() == "23:45:00"
        with page.expect_request("**/data.json*"):
            page.evaluate("""cached => {window.testVisibility='visible';
                if(cached) window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
                else document.dispatchEvent(new Event('visibilitychange'))}""", cached)
        page.locator("#powerNow").filter(has_text="Без світла").wait_for()
        assert page.locator("#locationLabel").inner_text() == "Дім"
        assert page.locator("#kyivTime").inner_text() == "05:45:00"
        assert page.locator(".metric-primary strong").first.inner_text() == "2 год"
        assert not errors, errors
        print("PASS simulated standalone resume across Kyiv midnight", cached, flush=True)
    finally:
        ctx.close()


def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        root = Path(tmp)/"site"
        shutil.copytree("site", root)
        styles = fixture(root)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=root)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                browser = p.webkit.launch()
                compare_styles(browser, styles)
                for width, height in ((375, 667), (402, 874), (440, 956)):
                    for standalone in (False, True):
                        check(browser, f"http://127.0.0.1:{server.server_port}/", width, height, standalone)
                check_midnight_resume(browser, f"http://127.0.0.1:{server.server_port}/", root)
                check_midnight_resume(browser, f"http://127.0.0.1:{server.server_port}/", root, cached=True)
                check_case_study(browser, f"http://127.0.0.1:{server.server_port}/")
                browser.close()
            finally:
                server.shutdown()


if __name__ == "__main__":
    main()
