"""Read-only external checks. Never print response bodies or station data."""
import json
import time
from datetime import datetime, timezone
from urllib.request import Request, build_opener, HTTPRedirectHandler
from zoneinfo import ZoneInfo

BASE = "https://epicman1997.github.io/nashe-svitlo/"
HEALTH = "https://nashe-svitlo-ecoflow.ssolovko.workers.dev/health"


class Direct(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read(url):
    request = Request(url, headers={"Cache-Control":"no-cache","User-Agent":"NasheSvitloHealth/1.0"})
    with build_opener(Direct).open(request, timeout=12) as response:
        body = response.read(2000001)
        if response.status != 200 or len(body)>2000000:
            raise ValueError("unexpected response")
        return body


def age(value, now):
    return (now - datetime.fromisoformat(value.replace("Z","+00:00"))).total_seconds()


def check(name, body, now):
    if name=="site":
        if b'id="powerNow"' not in body or b'ecoflow-live.js' not in body:
            raise ValueError("shell")
        return
    data=json.loads(body)
    if name=="schedule":
        if not -300<=age(data["updated_at"],now)<=4500:
            raise ValueError("schedule age")
        day=now.astimezone(ZoneInfo("Europe/Kyiv")).date().isoformat()
        for loc in (data, *(data["locations"][key] for key in ("home","solovky","naumenky"))):
            if loc["days"][day]["date"]!=day:
                raise ValueError("date")
    else:
        if data["status"] not in ("ok","degraded") or not data["devices"]:
            raise ValueError("gateway")
        if not -60<=age(data["emittedAt"],now)<=900:
            raise ValueError("telemetry age")
        if data["status"]=="degraded":
            print("::warning::Partial telemetry. See the telemetry audit.")


def main():
    pending={"site":BASE,"schedule":BASE+"data.json","gateway":HEALTH}
    for attempt in range(2):
        for key,url in list(pending.items()):
            try:
                check(key,read(url+"?check="+str(int(time.time()))),datetime.now(timezone.utc))
            except Exception as exc:
                print(key, type(exc).__name__, "attempt", attempt+1)
            else:
                del pending[key]
                print(key,"ok")
        if not pending:
            return 0
        if not attempt:
            time.sleep(20)
    for key in pending:
        print(f"::error::{key} unavailable, malformed or stale after retry")
    return 1


if __name__=="__main__":
    raise SystemExit(main())
