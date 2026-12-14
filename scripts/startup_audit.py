"""Compare cold and controlled mobile loads against local synthetic schedules."""
import argparse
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


class DelayedHandler(Handler):
    hits = []

    def do_GET(self):
        path = urlsplit(self.path).path
        self.hits.append(path)
        if path in ("/", "/data.json", "/ecoflow-live-config.json", "/ecoflow.js", "/ecoflow-live.js", "/ecoflow.css"):
            time.sleep(0.12)
        super().do_GET()

    def copyfile(self, source, outputfile):
        if urlsplit(self.path).path == "/":
            while chunk := source.read(32768):
                outputfile.write(chunk)
                time.sleep(0.025)
        else:
            super().copyfile(source, outputfile)


def sample(browser, url, verify_cache):
    context = browser.new_context(timezone_id="Europe/Kyiv", is_mobile=True,
                                  viewport={"width": 390, "height": 844})
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("""new MutationObserver((_, observer) => {
        if (document.querySelector('#powerNow')?.textContent.includes('Зі світлом')) {
            performance.mark('status-ready');
            observer.disconnect();
        }
    }).observe(document, {subtree:true, childList:true, characterData:true})""")
    rows = []
    for phase in ("cold", "warm"):
        DelayedHandler.hits.clear()
        page.goto(url, wait_until="domcontentloaded")
        page.locator("#powerNow").filter(has_text="Зі світлом").wait_for()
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
        entry = page.evaluate(r"""() => {
            const resources = performance.getEntriesByType('resource');
            const data = resources.filter(e => new URL(e.name).pathname === '/data.json');
            const config = resources.filter(e => new URL(e.name).pathname === '/ecoflow-live-config.json');
            const assets = resources.filter(e => /ecoflow(-live)?\.(css|js)\?/.test(e.name));
            return {status_ms:performance.getEntriesByName('status-ready')[0].startTime,
                    config_ms:config[0].responseEnd, config_requests:config.length,
                    schedule_ms:data[0].startTime, requests:data.length,
                    assets:assets.length, assets_ms:Math.max(...assets.map(e=>e.responseEnd))};
        }""")
        assert entry["config_requests"] == 1, entry
        assert entry["requests"] == 1 and entry["assets"] == 3, entry
        entry["asset_gets"] = sum(DelayedHandler.hits.count("/" + name) for name in
                                   ("ecoflow.js", "ecoflow-live.js", "ecoflow.css"))
        if phase == "warm" and verify_cache:
            assert entry["asset_gets"] == 0, entry
        rows.append(entry)
        page.emulate_media(reduced_motion="reduce" if phase == "warm" else "no-preference")
        page.locator("#locationButton").click()
        menu = page.locator("#locationMenu")
        assert menu.is_visible()
        animation = menu.evaluate("el=>getComputedStyle(el).animationName")
        assert animation == ("none" if phase == "warm" else "location-open"), animation
        assert not errors, errors
    context.close()
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, default=Path("site"))
    parser.add_argument("--runs", type=int, default=5)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        root = Path(tmp) / "site"
        shutil.copytree(args.site, root)
        styles = fixture(root)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(DelayedHandler, directory=root)) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
                compare_styles(browser, styles)
                runs = [sample(browser, f"http://127.0.0.1:{server.server_port}/", args.site == Path("site")) for _ in range(args.runs)]
                for i, phase in enumerate(("cold", "warm")):
                    print(phase, {k: round(median(r[i][k] for r in runs)) for k in runs[0][i]})
                browser.close()
            finally:
                server.shutdown()


if __name__ == "__main__":
    main()
