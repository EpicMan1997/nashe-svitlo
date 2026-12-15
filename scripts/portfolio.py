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


def capture(p, url, out):
    browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
    ctx = browser.new_context(viewport={"width":402,"height":820}, device_scale_factor=2,
                              timezone_id="Europe/Kyiv", is_mobile=True, service_workers="block")
    ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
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
    ctx.route("https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot*",
              lambda r: r.fulfill(json=frame, headers={"Access-Control-Allow-Origin":"*"}))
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
    assert share.inner_text() == "На 10%"
    assert share.get_attribute("data-caption") == "менше без світла"
    assert page.evaluate("""() => {
        const row = document.querySelectorAll('.metric-summary > *:not(#planMatch)');
        const match = document.querySelector('#planMatch');
        if (!match.innerText.includes('%') || match.getBoundingClientRect().top < row[0].getBoundingClientRect().bottom) return false;
        return row.length === 4 && [...row].every(item =>
          item.getBoundingClientRect().top < row[0].getBoundingClientRect().bottom);
    }""")
    page.screenshot(path=out/"schedule.png", animations="disabled")
    page.locator("#viewMenuToggle").click()
    page.locator('[data-site-view="statistics"]').click()
    page.locator('#historyGraph [aria-label="Факт за добу"]').wait_for()
    assert "щонайменше на 43 хв" in page.locator('#historyGraph').inner_text()
    page.screenshot(path=out/"history.png", animations="disabled")
    assert not errors, errors
    browser.close()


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
