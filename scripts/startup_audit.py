"""Compare cold and controlled mobile loads against local synthetic schedules."""
import argparse
import json
import shutil
import tempfile
import threading
import time
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from statistics import median
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from mobile_webkit import compare_styles, fixture
from offline_audit import Handler
from harden_app_shell import prepare_css


PHASES = ("cold", "warm", "slow_html")


class DelayedHandler(Handler):
    hits = []
    css_status = []
    cache_versioned = False

    def send_response(self, code, message=None):
        if urlsplit(self.path).path == "/ecoflow.css":
            self.css_status.append(code)
        super().send_response(code, message)

    def do_GET(self):
        path = urlsplit(self.path).path
        self.hits.append(path)
        # Only the test navigation stalls. Installation still fetches the clean root.
        if self.path == "/?slow_html":
            time.sleep(1.4)
            try:
                return super().do_GET()
            except (BrokenPipeError, ConnectionResetError):
                return  # Chromium can cancel the losing network response.
        if path in ("/", "/data.json", "/ecoflow-live-config.json", "/ecoflow.js", "/ecoflow-live.js", "/ecoflow.css"):
            time.sleep(0.12)
        super().do_GET()

    def end_headers(self):
        # Opt in only for the static, versioned resources. Never cache schedule data.
        url = urlsplit(self.path)
        if (self.cache_versioned and url.query.startswith("v=") and
                url.path in ("/ecoflow.css", "/ecoflow.js", "/ecoflow-live.js")):
            self.send_header("Cache-Control", "max-age=600")
        if self.path == "/?slow_html":
            self.send_header("X-Audit-Delayed", "1")
        super().end_headers()

    def copyfile(self, source, outputfile):
        if urlsplit(self.path).path == "/":
            while chunk := source.read(32768):
                outputfile.write(chunk)
                time.sleep(0.025)
        else:
            super().copyfile(source, outputfile)


def wait_for_mark(page, name):
    # Keep the published CSP in force. Poll without evaluating strings in the page.
    page.evaluate("""async name => {
        for (let i = 0; i < 150; i++) {
            if (performance.getEntriesByName(name, 'mark').length === 1) return;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('Missing mark: ' + name);
    }""", name)


def sample(browser, url, verify_cache, schedule):
    # Keep the request URL unchanged. A cached plan must fail the visible status check.
    clear = schedule.read_text()
    outage = json.loads(clear)
    for source in [outage, *outage["locations"].values()]:
        for day in source["days"].values():
            day["outages"] = [["00:00", "24:00"]]
    context = browser.new_context(timezone_id="Europe/Kyiv", is_mobile=True,
                                  viewport={"width": 390, "height": 844})
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("""const expectedStatus = location.search === '?slow_html' ? 'Без світла' : 'Зі світлом';
    new MutationObserver((_, observer) => {
        if (document.querySelector('#powerNow')?.textContent.includes(expectedStatus)) {
            performance.mark('status-ready');
            observer.disconnect();
            function visibleFrame() {
                const status = document.querySelector('#powerNow');
                if (status?.textContent.includes(expectedStatus) &&
                    status.checkVisibility({visibilityProperty:true, opacityProperty:true}) &&
                    !document.querySelector('#launch') && status.getBoundingClientRect().height > 0) {
                    performance.mark('status-visible');
                } else requestAnimationFrame(visibleFrame);
            }
            requestAnimationFrame(visibleFrame);
        }
    }).observe(document, {subtree:true, childList:true, characterData:true})""")
    rows = []
    for phase in PHASES:
        DelayedHandler.hits.clear()
        DelayedHandler.css_status.clear()
        if phase == "slow_html":
            schedule.write_text(json.dumps(outage))
        target = url + "?slow_html" if phase == "slow_html" else url
        response = page.goto(target, wait_until="domcontentloaded")
        if phase == "slow_html" and verify_cache:
            assert response.from_service_worker and "x-audit-delayed" not in response.headers, response.headers
        page.locator("#powerNow").filter(has_text="Без світла" if phase == "slow_html" else "Зі світлом").wait_for()
        page.evaluate("""async () => {
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller)
                await new Promise(r=>navigator.serviceWorker.addEventListener("controllerchange",r,{once:true}));
        }""")
        page.evaluate("""async () => {
            for (let i=0; i<100; i++) {
                if (performance.getEntriesByType('resource').some(e => e.name.endsWith('/ecoflow-live-config.json'))) return;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error('Configuration request missing');
        }""")
        wait_for_mark(page, "status-visible")
        entry = page.evaluate(r"""() => {
            const resources = performance.getEntriesByType('resource');
            const data = resources.filter(e => new URL(e.name).pathname === '/data.json');
            const config = resources.filter(e => new URL(e.name).pathname === '/ecoflow-live-config.json');
            const assets = resources.filter(e => /ecoflow(-live)?\.(css|js)\?/.test(e.name));
            return {status_ms:performance.getEntriesByName('status-ready')[0].startTime,
                    visible_ms:performance.getEntriesByName('status-visible')[0].startTime,
                    config_ms:config[0].responseEnd, config_requests:config.length,
                    schedule_ms:data[0].startTime, requests:data.length,
                    assets:assets.length, assets_ms:Math.max(...assets.map(e=>e.responseEnd))};
        }""")
        assert entry["visible_ms"] >= entry["status_ms"], entry
        assert entry["config_requests"] == 1, entry
        assert DelayedHandler.hits.count("/data.json") == 1, DelayedHandler.hits
        assert entry["requests"] == 1 and entry["assets"] == 3, entry
        # Browser resource timing omits installation fetches. Count server hits too.
        names = {"js_gets": "ecoflow.js", "live_gets": "ecoflow-live.js", "css_gets": "ecoflow.css"}
        hits = tuple(DelayedHandler.hits)
        for key, name in names.items():
            entry[key] = hits.count("/" + name)
        css_status = tuple(DelayedHandler.css_status)
        entry["css_200"] = css_status.count(200)
        entry["css_304"] = css_status.count(304)
        assert entry["css_200"] + entry["css_304"] == entry["css_gets"], css_status
        entry["asset_gets"] = sum(entry[key] for key in names)
        entry["repeat_gets"] = sum(max(0, entry[key] - 1) for key in names)
        if phase != "cold" and verify_cache:
            assert entry["asset_gets"] == 0, entry
        rows.append(entry)
        page.emulate_media(reduced_motion="reduce" if phase == "warm" else "no-preference")
        page.evaluate("""() => {
            document.querySelector('#locationButton').addEventListener('click', () => {
                performance.mark('menu-click');
                requestAnimationFrame(() => performance.mark('menu-frame'));
            }, {capture:true, once:true});
        }""")
        page.locator("#locationButton").click()
        wait_for_mark(page, "menu-frame")
        entry["menu_ms"] = page.evaluate("performance.measure('menu', 'menu-click', 'menu-frame').duration")
        menu = page.locator("#locationMenu")
        assert menu.is_visible()
        animation = menu.evaluate("el=>getComputedStyle(el).animationName")
        assert animation == ("none" if phase == "warm" else "location-open"), animation
        assert not errors, errors
    context.close()
    schedule.write_text(clear)
    return rows


def installed_dashboard(browser, url, root):
    """Reuse the synthetic plan and station with a real service worker."""
    from portfolio import prepare, mock_gateway, synthetic_frame, check_dashboard_opening
    prepare(root)
    prepare_css(root)
    context = browser.new_context(timezone_id="Europe/Kyiv", is_mobile=True,
                                  viewport={"width": 390, "height": 844})
    try:
        context.route("**/*", lambda route: route.continue_()
                      if route.request.url.startswith(url) else route.abort())
        mock_gateway(context, synthetic_frame())
        errors = []
        check_dashboard_opening(context, url, errors, installed=True)
        assert not errors, errors
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, default=Path("site"))
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--pages-cache", action="store_true",
                        help="Model the observed 600 second Pages lifetime for versioned CSS and JS")
    args = parser.parse_args()
    DelayedHandler.cache_versioned = args.pages_cache
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        root = Path(tmp) / "site"
        shutil.copytree(args.site, root)
        styles = fixture(root)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(DelayedHandler, directory=root)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
                compare_styles(browser, styles)
                runs = [sample(browser, f"http://127.0.0.1:{server.server_port}/", args.site == Path("site"), root / "data.json") for _ in range(args.runs)]
                for i, phase in enumerate(PHASES):
                    print(phase, {k: round(median(r[i][k] for r in runs)) for k in runs[0][i]})
                if args.site == Path("site"):
                    installed_dashboard(browser, f"http://127.0.0.1:{server.server_port}/", root)
                browser.close()
            finally:
                server.shutdown()


if __name__ == "__main__":
    main()
