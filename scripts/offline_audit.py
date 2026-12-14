"""Exercise the real worker on loopback without external network or live credentials."""
import json
import shutil
import tempfile
import threading
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright


class Handler(SimpleHTTPRequestHandler):
    disconnected=False
    def do_GET(self):
        if Handler.disconnected:
            self.close_connection=True
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def exercise(browser, root, url):
    ctx = browser.new_context(timezone_id="Europe/Kyiv", viewport={"width":390,"height":844}, is_mobile=True)
    ctx.route("**/*",lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
    ctx.set_default_timeout(25000)
    page=ctx.new_page()
    errors=[]
    page.on("pageerror",lambda err: errors.append(type(err).__name__))
    def publish(outages):
        now=datetime.now(ZoneInfo("Europe/Kyiv"))
        day=str(now.date())
        data={"updated_at":now.isoformat(),"logs":[],"days":{day:{"date":day,"status":"normal","outages":outages,"sources":[]}}}
        (root/"data.json").write_text(json.dumps(data))
    publish([["00:00","24:00"]])
    page.goto(url,wait_until="domcontentloaded")
    page.locator("#powerNow").filter(has_text="Без світла").wait_for(state="visible",timeout=35000)
    page.evaluate("""async () => {
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
            await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
        }
    }""")
    Handler.disconnected=True
    ctx.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector("#powerNow")
    assert page.evaluate("navigator.onLine===false")
    print("Offline shell controlled", flush=True)
    page.locator("#powerNowLabel").filter(has_text="Графік недоступний").wait_for(state="attached",timeout=10000)
    assert page.evaluate("!!navigator.serviceWorker.controller")
    cached=page.evaluate("async()=> (await Promise.all((await caches.keys()).map(async k=>(await (await caches.open(k)).keys()).map(x=>new URL(x.url).pathname)))).flat()")
    assert not any(p.endswith(".json") for p in cached)
    assert any(p.endswith("ecoflow.js") for p in cached)
    publish([])
    Handler.disconnected=False
    ctx.set_offline(False)
    page.locator("#powerNow").filter(has_text="Зі світлом").wait_for(state="visible",timeout=35000)
    assert not errors, errors
    print("PASS offline shell, no cached data, automatic reconnect, updated schedule")
    ctx.close()


def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        root=Path(tmp)/"site"
        shutil.copytree("site",root)
        from harden_app_shell import harden_html, prepare_css
        prepare_css(root)
        html=root/"index.html"
        html.write_text(harden_html(html.read_text(encoding="utf-8")),encoding="utf-8")
        (root/"ecoflow-live-config.json").write_text('{"enabled":false}')
        with ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,directory=root)) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            try:
                browser=p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"),headless=True)
                exercise(browser,root,"http://127.0.0.1:%d/"%server.server_port)
                browser.close()
            finally:
                server.shutdown()


if __name__=="__main__":
    main()
