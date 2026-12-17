"""Render documentation screenshots with synthetic data and external traffic blocked."""
import json
import shutil
import tempfile
import threading
from datetime import datetime
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright
from offline_audit import Handler
from harden_app_shell import harden_html


def prepare(root):
    for name in ("index.html", "ecoflow.css", "ecoflow-live.js", "ecoflow.js",
                 "favicon.svg", "manifest.webmanifest", "touch-bulb-v2.png"):
        shutil.copyfile(Path("site")/name, root/name)
    html = root/"index.html"
    html.write_text(harden_html(html.read_text()))
    shutil.copyfile("site/ecoflow-live-config.json", root/"ecoflow-live-config.json")
    day = "2026-12-10"
    periods = [["01:00", "03:30"], ["07:30", "10:00"], ["17:00", "20:00"]]
    sources = ["КолиСвітло", "КолиБуде", "Карта світла"]
    plan = dict(date=day, status="normal", outages=periods, sources=sources,
                source_reports={s: dict(status="match", outages=periods) for s in sources})
    days = {day: plan, "2026-12-11": dict(plan, date="2026-12-11")}
    data = dict(updated_at=day+"T13:40:00+02:00", logs=[], days=days,
                locations={"dacha": dict(name="Дача", days=days, logs=[], group="3.1")})
    (root/"data.json").write_text(json.dumps(data))
    segments = [[0,65,"1"],[65,210,"2"],[210,461,"1"],[461,595,"2"],
                [595,760,"1"],[793,1030,"1"],[1030,1274,"2"],[1274,1440,"1"]]
    yesterday = "2026-12-09"
    history = dict(plan=dict(plan, date=yesterday, total_minutes=480), actual=dict(segments=segments, day_minutes=1440),
                   changes=[])
    season = dict(season="2026/27", locations={}, history={"dacha": {yesterday: history}})
    (root/"season.json").write_text(json.dumps(season))


def synthetic_frame():
    stamp = "2026-12-10T11:41:48Z"
    devices = {"dacha:"+k: dict(socPercent=charge, inputW=power, outputW=420 if k == "dp3" else 0,
                                updatedAt=stamp, source="private-mqtt",
                                operation="charging" if power else "holding")
               for k, charge, power in (("dp3", 80, 600), ("d2", 100, 0),
                                        ("r3pw", 100, 0), ("d3p", 95, 180))}
    bins = {"2026-12-09": "0"*1320+"1"*62+"2"*58,
            "2026-12-10": "2"*92+"1"*248+"2"*130+"1"*231+"0"*739}
    actual = dict(version=1, locations=dict(dacha=dict(days=bins, lastAt=1796902908000)))
    frame = dict(version=1, mode="worker-poll", connection="ok", mqttEnabled=True,
                 emittedAt=stamp, mqttCollectionAt=stamp, devices=devices, actual=actual,
                 availability={key: "readable" for key in devices})
    return frame


def mock_gateway(ctx, frame):
    ctx.route("https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot*",
              lambda r: r.fulfill(json=frame, headers={"Access-Control-Allow-Origin":"*"}))


def capture(p, url, out):
    browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
    ctx = browser.new_context(viewport={"width":402,"height":820}, device_scale_factor=2,
                              timezone_id="Europe/Kyiv", is_mobile=True, service_workers="block")
    ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    frame = synthetic_frame()
    mock_gateway(ctx, frame)
    page = ctx.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)[:100]))
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-10T13:42:00+02:00"))
    # Capture the first usable value, including updates to an existing card.
    page.add_init_script("""new MutationObserver((_, observer) => {
        if (document.querySelector('[data-eco-soc-key="dacha:dp3"][data-eco-soc]')) {
            window.__chargeReadyMs = performance.now();
            observer.disconnect();
        }
    }).observe(document, {subtree:true, childList:true, attributes:true,
                          attributeFilter:['data-eco-soc','data-eco-soc-key']})""")
    page.goto(url)
    page.wait_for_function("() => Number.isFinite(window.__chargeReadyMs)")
    elapsed = page.evaluate("window.__chargeReadyMs")
    print("Synthetic DELTA Pro 3 charge in DOM (ms)", round(elapsed), flush=True)
    page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
    page.wait_for_function("() => !!window.NasheSvitloEcoFlowLive?.actual()?.locations?.dacha")
    page.wait_for_function("() => !window.NasheSvitloEcoFlowLive.summary().checking")
    share = page.locator(".metric-summary #factNote")
    assert share.is_hidden()
    assert share.text_content() == "На 30 хв"
    assert share.get_attribute("data-caption") == "більше світла"
    assert page.locator('#planMatch').inner_text() == '96%'
    assert page.evaluate("""() => {
        const el = document.querySelector('#planMatch');
        const caption = getComputedStyle(el,'::after').content;
        return caption.includes('Збіг') && !caption.includes('год') &&
            el.getBoundingClientRect().top < document.querySelector('.metric-primary').getBoundingClientRect().bottom;
    }""")
    page.locator("#metricInfoTrigger").click()
    page.locator("#metricInfoTooltip").filter(has_text="На 30 хв більше світла").wait_for()
    page.locator("#metricInfoTrigger").click()
    page.locator("#actualGraphLayer").hover()
    assert page.locator("#inspectLabel").is_visible()
    page.locator(".actual-help").click()
    assert page.locator("#inspectLabel").is_hidden()
    page.locator("#siteHelpPopover").filter(has_text="На 30 хв більше світла").wait_for()
    assert "Точні виміри" not in page.locator("#siteHelpPopover").inner_text()
    page.keyboard.press("Escape")
    assert page.locator("#inspectLabel").is_hidden()
    assert page.locator("#siteHelpPopover").is_hidden()
    page.mouse.move(1, 1)
    page.screenshot(path=out/"schedule.png", animations="disabled")
    page.locator("#viewMenuToggle").click()
    page.locator('[data-site-view="statistics"]').click()
    page.locator('#historyGraph [aria-label="Факт за добу"]').wait_for()
    assert "щонайменше на 45 хв" in page.locator('#historyGraph').inner_text()
    page.screenshot(path=out/"history.png", animations="disabled")
    page.locator("#viewMenuToggle").click()
    page.locator('[data-site-view="schedule"]').click()
    page.locator("#scheduleLayout").wait_for()
    check_fractional_totals(ctx, url, frame, errors)
    check_dashboard_opening(ctx, url, errors)
    check_early_transport(ctx, url, errors)
    assert not errors, errors
    browser.close()


def check_early_transport(ctx, url, errors):
    """The first validated frame can arrive before the card script."""
    page = ctx.new_page()
    page.set_default_timeout(6000)
    page.on("pageerror", lambda error: errors.append(str(error)[:100]))
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-10T13:42:00+02:00"))
    pending = []
    snapshots = []
    page.route("**/ecoflow.js?*", lambda route: pending.append(route))
    page.on("request", lambda request: snapshots.append(request.url)
            if request.url.endswith("/snapshot") else None)
    page.goto(url, wait_until="commit")
    page.wait_for_function("() => !!window.NasheSvitloEcoFlowLive?.actual()?.locations?.dacha")
    assert len(pending) == 1
    pending.pop().continue_()
    page.locator('[data-eco-soc-key="dacha:dp3"][data-eco-soc]').wait_for()
    page.locator("#planMatch").filter(has_text="96%").wait_for()
    assert len(snapshots) == 1, len(snapshots)
    page.close()
    print("First snapshot available before card script, one request", flush=True)


def check_dashboard_opening(ctx, url, errors, *, installed=False):
    """Hold one synthetic station response until the schedule is usable."""
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.on("pageerror", lambda error: errors.append(str(error)[:100]))
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-10T13:42:00+02:00"))
    page.add_init_script("""{
        const probe = window.openingProbe = {frames: [], bars: [], requests: 0};
        const track = '.eco-charge-track[aria-label*="DELTA Pro 3"]';
        const fetchOriginal = window.fetch.bind(window);
        const gate = new Promise(resolve => probe.release = resolve);
        window.fetch = async (...args) => {
            if (String(args[0]).endsWith('/snapshot')) probe.requests++;
            const response = await fetchOriginal(...args);
            if (location.search === '?late' && response.url.includes('/snapshot')) {
                probe.held = true;
                await gate;
            }
            return response;
        };
        addEventListener('svitlo:revealed', () => {
            probe.frames.push({
                plan: !!document.querySelector('#powerNow'),
                fact: !!document.querySelector('#actualGraphLayer i'),
                charge: !!document.querySelector('[data-eco-soc-key="dacha:dp3"]')
            });
        });
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
            if (this.closest(track)) probe.bars.push([probe.frames.length, options.duration]);
            return animate.call(this, frames, options);
        };
    }""")
    for phase in ("initial", "reload", "late", "reduced"):
        page.emulate_media(reduced_motion="reduce" if phase == "reduced" else "no-preference")
        if phase == "reload":
            if installed:
                page.wait_for_function("() => !!navigator.serviceWorker.controller")
            response = page.reload()
            if installed:
                assert response.from_service_worker
        else:
            page.goto(url + "?" + phase)
        page.locator("#powerNow").wait_for()
        if phase == "late":
            page.wait_for_function("() => window.openingProbe.held")
            assert page.locator("#launch").count() == 0
            assert not page.evaluate("openingProbe.bars.length")
            page.evaluate("openingProbe.release()")
        page.locator('#planMatch').filter(has_text="96%").wait_for()
        page.locator('[data-eco-soc-key="dacha:dp3"]').wait_for()
        if phase != "reduced":
            page.wait_for_function("() => window.openingProbe.bars.length > 0")
        page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        assert page.evaluate("openingProbe.requests") == 1, phase
        frames, bars = page.evaluate("[openingProbe.frames, openingProbe.bars]")
        assert frames == [dict(plan=True, fact=phase != "late", charge=phase != "late")], (phase, frames)
        assert bars == ([] if phase == "reduced" else [[1, 1100]]), (phase, bars)
        print("Dashboard opening verified", phase, flush=True)
    page.close()


def check_fractional_totals(ctx, url, frame, errors):
    """Both long totals and a duration bound must leave the help control reachable."""
    page = ctx.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)[:100]))
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-10T13:42:00+02:00"))

    def longer_plan(route):
        response = route.fetch()
        data = response.json()
        periods = [["01:00","03:30"], ["07:30","10:00"], ["15:00","23:30"]]
        for days in (data["days"], data["locations"]["dacha"]["days"]):
            days["2026-12-10"]["outages"] = periods
            for report in days["2026-12-10"]["source_reports"].values():
                report["outages"] = periods
        route.fulfill(response=response, json=data)

    page.route(url+"data.json*", longer_plan)
    bins = {"2026-12-09":"1"*1440, "2026-12-10":"2"*230+"0"*20+"1"*1190}
    sample = dict(frame, actual=dict(version=1, locations=dict(dacha=dict(days=bins))))
    page.route("https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot*",
               lambda r: r.fulfill(json=sample, headers={"Access-Control-Allow-Origin":"*"}))
    page.goto(url)
    page.locator("#factNote").filter(has_text="45 хв").wait_for(state="attached", timeout=8000)
    assert page.locator("#factNote").text_content() == "На 45 хв"
    page.locator("#planMatch").wait_for()
    assert page.locator(".metric-primary strong").inner_text() == "13 год 30 хв"
    check_metric_rows(page)
    page.add_style_tag(content='.metric-summary,.metric-summary * {font-family:"DejaVu Sans",sans-serif!important}')
    check_metric_rows(page)
    page.close()


def check_metric_rows(page):
    for width in (320, 360, 375, 390, 416, 540, 680, 681, 768, 900, 901, 1024, 1440):
        page.set_viewport_size(dict(width=width, height=850))
        # Let mobile viewport scaling settle before reading the new layout.
        page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        assert page.evaluate("""() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const main = rect('.metric-primary'), light = rect('.metric-secondary');
            const delta = rect('#factNote'), match = rect('#planMatch'), info = rect('#metricInfoTrigger');
            if (innerWidth<=680) {
                const caption = getComputedStyle(document.querySelector('#planMatch'),'::after').content;
                return !delta.width && !caption.includes('год') && match.width>0
                    && Math.abs(main.bottom-match.bottom)<3 && main.right<=light.left
                    && light.right<=match.left && match.right<=info.left && info.right<=innerWidth
                    && Math.min(match.bottom,info.bottom)>Math.max(match.top,info.top);
            }
            return Math.abs(main.bottom-delta.bottom)<3 && Math.abs(light.bottom-main.bottom)<3
                && main.right<=light.left && light.right<=delta.left
                && match.bottom<=delta.top && Math.abs(match.left-delta.left)<1
                && getComputedStyle(document.querySelector('#planMatch'),'::after').content.includes('Збіг із графіком')
                && Math.max(match.right,delta.right)<=info.left && info.right<=innerWidth;
        }"""), width


if __name__ == "__main__":
    out = Path("docs/screenshots")
    out.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        root = Path(tmp)
        prepare(root)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=root)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                capture(p, f"http://127.0.0.1:{server.server_port}/", out)
            finally:
                server.shutdown()
