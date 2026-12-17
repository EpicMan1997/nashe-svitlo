"""Read-only external checks. Never print response bodies or station data."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
import time
from datetime import date, datetime, timedelta, timezone
from urllib.request import Request, build_opener, HTTPRedirectHandler
from zoneinfo import ZoneInfo
from history_quality import history_quality

BASE = "https://epicman1997.github.io/nashe-svitlo/"
HEALTH = "https://nashe-svitlo-ecoflow.ssolovko.workers.dev/health"


SNAPSHOT = HEALTH.removesuffix("health") + "snapshot"


class Direct(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read(url):
    headers={"Cache-Control":"no-cache","User-Agent":"NasheSvitloHealth/1.0"}
    if url.startswith(SNAPSHOT+"?"):
        headers["Origin"]="https://epicman1997.github.io"
    request = Request(url, headers=headers)
    with build_opener(Direct).open(request, timeout=12) as response:
        body = response.read(2000001)
        if response.status != 200 or len(body)>2000000:
            raise ValueError("unexpected response")
        return body


def age(value, now):
    return (now - datetime.fromisoformat(value.replace("Z","+00:00"))).total_seconds()


def measured(row, now, fields, clock="updatedAt"):
    if not isinstance(row, dict) or row.get("estimated") is True:
        return False
    if row.get("socOnly") is True and any(f != "socPercent" for f in fields):
        return False
    source = row.get("source")
    if source not in ("private-mqtt", "official-api"):
        return False
    try:
        seconds = age(row.get(clock, row.get("updatedAt")), now)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return False
    if not 0 <= seconds <= (240 if source == "private-mqtt" else 150):
        return False
    for field in fields:
        v = row.get(field)
        if type(v) not in (int, float) or not math.isfinite(v):
            return False
        if not 0 <= v <= (100 if field == "socPercent" else 30000):
            return False
    return True


def delta_pro_signals(frame, now):
    """Validate charge and a coherent watt pair independently of other stations."""
    row = (frame.get("devices") or {}).get("dacha:dp3")
    if not isinstance(row, dict):
        return {"charge": "missing", "power": "missing"}
    origin = "fallback" if row.get("source") == "official-api" else "available"
    if row.get("retained") is True:
        origin = "retained"
    charge = measured(row, now, ("socPercent",), "socUpdatedAt")
    power = (row.get("socOnly") is not True and measured(row, now, ("inputW", "outputW"))
             and max(row["inputW"], row["outputW"]) <= 20000)
    return {"charge": origin if charge else "missing", "power": origin if power else "missing"}


def check_delta_pro(frame, now):
    states = delta_pro_signals(frame, now)
    print("DELTA Pro 3", json.dumps(states, sort_keys=True))
    if all(v == "missing" for v in states.values()):
        print("::warning::DELTA Pro 3 has no current charge or watt pair")
        raise ValueError("DELTA Pro 3 unavailable")
    for field, state in states.items():
        if state == "missing":
            print(f"::warning::DELTA Pro 3 {field} missing or expired")


def powerocean_observation(frame, now):
    """Compare independent SOC clocks, without reporting readings or timestamps."""
    direct = (frame.get("devices") or {}).get("home:po")
    cached = frame.get("cachedPowerOcean")
    # A response may reach the monitor after a newer measurement was taken.
    # Only measurements already possible when this frame was emitted can verify SOC.
    try:
        frame_age = age(frame["emittedAt"], now) if "emittedAt" in frame else 0
    except (AttributeError, TypeError, ValueError, OverflowError):
        return "missing", None
    candidates = []
    for source, row in (("direct", direct), ("separate", cached)):
        if measured(row, now, ("socPercent",), "socUpdatedAt"):
            elapsed = age(row.get("socUpdatedAt", row.get("updatedAt")), now)
            if elapsed >= frame_age:
                candidates.append((elapsed, source, row["socPercent"]))
    if not candidates:
        return "missing", None
    elapsed, source, value = min(candidates)
    if any(seconds == elapsed and other != value for seconds, _, other in candidates):
        return "conflict", None
    row = direct if source == "direct" else cached
    if row.get("retained") is True:
        return "retained", None
    if source == "direct" and row["source"] == "official-api":
        return "fallback", None
    stamp = row.get("socUpdatedAt", row.get("updatedAt"))
    return source, datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def powerocean_charge_source(frame, now):
    return powerocean_observation(frame, now)[0]


def check_samples(frame, now):
    if type(frame.get("version")) is not int or frame["version"] != 1 or frame.get("mode") != "worker-poll":
        raise ValueError("snapshot format")
    if frame.get("mqttEnabled") is not True or not 0 <= age(frame["mqttCollectionAt"], now) <= 360:
        raise ValueError("collector stalled")
    devices = frame["devices"]
    if not isinstance(devices, dict) or not any(
        measured(row, now, ("inputW","outputW")) or measured(row, now, ("socPercent",),"socUpdatedAt")
        for row in devices.values()
    ):
        raise ValueError("no current measurements")
    source = powerocean_charge_source(frame, now)
    charge = source in ("direct", "separate")
    river = measured(devices.get("solovky:r2"),now,("inputW","outputW"))
    if source == "retained":
        print("::warning::PowerOcean charge is retained from an earlier packet")
    elif source == "fallback":
        print("::warning::PowerOcean charge is from the fallback API")
    elif source == "conflict":
        print("::warning::PowerOcean charge conflict at the same observation time")
    elif not charge:
        print("::warning::PowerOcean charge missing or expired")
    if river and devices["solovky:r2"].get("retained") is True:
        print("::warning::RIVER 2 power is retained from an earlier packet")
    elif not river:
        print("::warning::RIVER 2 power missing or expired")
    return charge, river


def history_metrics(actual, now):
    """Emit only counts. Missing contact evidence does not imply disconnection."""
    quality = history_quality(actual, now)
    for location, periods in quality.items():
        for period, row in periods.items():
            yield {
                "location": location, "period": period,
                "minutes": row["minutes"], "excluded": row["excluded"],
                "unknown": row["unknown"], "missing_minutes": row["missing_minutes"],
                "gaps": row["gap_count"], "longest_gap": row["longest_gap"],
                "contact_minutes": row["contact_minutes"],
                "gap_boundaries": row["gap_boundaries"],
            }


def check_actual(actual, now):
    """Validate public minute bins independently of station count and transport health."""
    if not isinstance(actual,dict) or type(actual.get("version")) is not int or actual["version"]!=1:
        raise ValueError("history format")
    locations=actual.get("locations")
    if not isinstance(locations,dict):
        raise ValueError("missing history")
    utc_now = now.astimezone(timezone.utc)
    today = utc_now.date()
    for key in ("home","dacha","solovky"):
        loc=locations.get(key)
        if not isinstance(loc,dict) or not isinstance(loc.get("days"),dict):
            raise ValueError("location history unavailable")
        for field,allowed in (("days","012345"),("coverage","01")):
            values=loc.get(field,{})
            if not isinstance(values,dict):
                raise ValueError("history field")
            for day,bins in values.items():
                if date.fromisoformat(day).isoformat()!=day or date.fromisoformat(day)>today:
                    raise ValueError("history date")
                if not isinstance(bins,str) or len(bins)!=1440 or set(bins)-set(allowed):
                    raise ValueError("history bins")
        # Include yesterday when checking a window that crosses UTC midnight.
        offset=utc_now.hour*60+utc_now.minute
        bins="".join(loc["days"].get(str(today-timedelta(days=i)),"0"*1440) for i in (1,0))
        if not set(bins[1440+offset-60:1440+offset])-{"0"}:
            print("::warning::No classified minutes in the last hour for "+key)
    return history_metrics(actual, now)


def check(name, body, now):
    if name=="site":
        if b'id="powerNow"' not in body or b'ecoflow-live.js' not in body:
            raise ValueError("shell")
        return
    data=json.loads(body)
    if name=="samples":
        # Match acceptWorkerFrame before evaluating the longer device TTLs.
        stamp = data.get("emittedAt")
        if not isinstance(stamp, str) or stamp[10:11] != "T" or not -60 <= age(stamp, now) <= 150:
            raise ValueError("snapshot age")
        check_samples(data,now)
        check_delta_pro(data,now)
        for metric in check_actual(data.get("actual"),now):
            print("HISTORY_QUALITY " + json.dumps(metric, separators=(",", ":")))
    elif name=="schedule":
        if not -300<=age(data["updated_at"],now)<=4500:
            raise ValueError("schedule age")
        day=now.astimezone(ZoneInfo("Europe/Kyiv")).date().isoformat()
        for loc in (data, *(data["locations"][key] for key in ("home","solovky","naumenky"))):
            if loc["days"][day]["date"]!=day:
                raise ValueError("date")
    else:
        if data["status"] not in ("ok","degraded") or type(data["devices"]) is not int or data["devices"] <= 0:
            raise ValueError("gateway")
        if not -60<=age(data["emittedAt"],now)<=900:
            raise ValueError("telemetry age")
        if data["status"]=="degraded":
            print("::warning::Partial telemetry. See the telemetry audit.")


def main():
    pending={"site":BASE,"schedule":BASE+"data.json","gateway":HEALTH,"samples":SNAPSHOT}
    for attempt in range(2):
        # Evaluate as responses arrive so one slow endpoint cannot age a good frame.
        nonce = str(int(time.time()))
        with ThreadPoolExecutor(max_workers=4) as pool:
            requests = {pool.submit(read, url + "?check=" + nonce): key
                        for key, url in pending.items()}
            for future in as_completed(requests):
                key = requests[future]
                try:
                    check(key, future.result(), datetime.now(timezone.utc))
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
