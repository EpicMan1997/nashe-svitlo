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
    (root/"ecoflow-live-config.json").write_text('{"enabled":false}')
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
                [595,760,"1"],[793,1030,"1"],[1030,1185,"2"],[1185,1440,"1"]]
    yesterday = "2026-12-09"
    history = dict(plan=dict(plan, date=yesterday), actual=dict(segments=segments, day_minutes=1440),
                   changes=[])
    season = dict(season="2026/27", locations={}, history={"dacha": {yesterday: history}})
    (root/"season.json").write_text(json.dumps(season))


def capture(p, url, out):
    browser = p.chromium.launch(executable_path=shutil.which("google-chrome"))
    ctx = browser.new_context(viewport={"width":402,"height":820}, device_scale_factor=2,
                              timezone_id="Europe/Kyiv", is_mobile=True, service_workers="block")
    ctx.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url) else r.abort())
    page = ctx.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)[:100]))
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-10T13:42:00+02:00"))
    page.goto(url)
    page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
    page.screenshot(path=out/"schedule.png", animations="disabled")
    page.locator("#viewMenuToggle").click()
    page.locator('[data-site-view="statistics"]').click()
    page.locator('#historyGraph [aria-label="Факт за добу"]').wait_for()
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
