"""Sample a single cycle after a refresh, without writing station or archive data."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json

from audit_telemetry_health import STATIONS, solovky_observation, router_delivery
from check_live_status import measured
from check_powerocean_health import fetch, record_paths
from telemetry_cycles import age, cycle_diagnostics


def read_pair():
    """Read the existing endpoints concurrently. The collector is optional."""
    with ThreadPoolExecutor(max_workers=2) as pool:
        gateway = pool.submit(fetch, "nashe-svitlo-ecoflow", "snapshot")
        collector = pool.submit(fetch, "nashe-svitlo-private", "health")
        frame = gateway.result()
        try:
            private = collector.result()
        except (OSError, ValueError):
            private = {}
    return frame, private if isinstance(private, dict) else {}


def diagnostics(frame, private, now):
    if (not isinstance(frame, dict) or type(frame.get("version")) is not int
            or frame["version"] != 1 or frame.get("mode") != "worker-poll"
            or frame.get("mqttEnabled") is not True or not isinstance(frame.get("devices"), dict)):
        raise ValueError("Invalid gateway frame")
    elapsed = age(frame.get("emittedAt"), now)
    if elapsed is None or not -60 <= elapsed <= 150:
        raise ValueError("Gateway frame outside freshness window")

    paths = {}
    if not record_paths(paths, frame, private, now):
        raise ValueError("Collector clock unavailable")
    cycle = next(iter(paths.values()))
    signals = {key: cycle[key] for key in ("dp3_soc", "dp3_watts", "po_soc", "po_watts", "river_watts")}
    row = frame["devices"].get("solovky:d2") or {}
    seconds = age(row.get("updatedAt"), now)
    _, kind, cursor = solovky_observation(frame, {
        "source": row.get("source"), "estimated": row.get("estimated") is True,
        "fresh": seconds is not None and 0 <= seconds <= 240,
    })
    return signals, cycle_diagnostics(paths), {"evidence": kind, "history": cursor}


def station_warnings(frame, signals, cycles, delta, now):
    """Only emit fixed labels. Missing evidence does not establish a power outage."""
    rows = frame["devices"]
    for key in STATIONS:
        row = rows.get(key)
        if key == "dacha:dp3":
            if signals["dp3_soc"][1] == signals["dp3_watts"][1] == "missing":
                yield "DELTA Pro 3 has no current charge or watt pair"
                continue
            if any(path.endswith("/current/contact-gap-10m") for path in cycles["dp3_supply"]):
                yield "DELTA Pro 3 supply unknown for 10 minutes with contact before sample"
            fields = (("charge", "dp3_soc"), ("power", "dp3_watts"))
        elif key == "home:po":
            if cycles["po_modes"].get("power-stuck"):
                yield "PowerOcean supply unknown because power readings are frozen"
            fields = (("charge", "po_soc"), ("power", "po_watts"))
        elif key == "solovky:r2":
            fields = (("power", "river_watts"),)
        else:
            if not measured(row, now, ("inputW", "outputW")):
                yield key + " power missing or expired"
            elif row.get("retained") is True:
                yield key + " power retained from an earlier packet"
            elif key == "solovky:d2":
                if delta["evidence"] == "unavailable":
                    yield "solovky:d2 has no fresh private supply evidence"
                elif delta["history"] == "history_behind":
                    yield "solovky:d2 history behind current measurement"
            if not measured(row, now, ("socPercent",), "socUpdatedAt"):
                yield key + " charge missing or expired"
            continue
        for label, field in fields:
            state = signals[field][1]
            if state in ("missing", "retained", "conflict", "fallback"):
                yield f"{key} {label} {state}"


def router_cycle(frame, private, now):
    """Count exactly one timestamped source cycle, never publish readings."""
    stamp = frame.get("mqttCollectionAt")
    elapsed = age(stamp, now)
    if elapsed is None or not 0 <= elapsed <= 360:
        return None
    # Collection timestamp, not a station measurement clock. Normalize to
    # seconds, for deduplication across scheduled refreshes and retries.
    cycle = int(datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp())
    return {
        "cycle": cycle,
        "delivery": router_delivery(frame, private, now),
        "window_version": private.get("routerWindowVersion") if private.get("lastAttemptAt") == stamp and
        private.get("routerWindowVersion") in (1, 2) else None,
    }


def main():
    try:
        frame, private = read_pair()
        now = datetime.now(timezone.utc)
        signals, cycles, delta = diagnostics(frame, private, now)
        warnings = list(station_warnings(frame, signals, cycles, delta, now))
        router = router_cycle(frame, private, now)
    except Exception:
        # A failed sample is not evidence of missing readings at a station.
        print("::warning::Refresh telemetry sample unavailable or stale")
        return 1
    print("SIGNAL_STATES " + json.dumps(signals, sort_keys=True))
    print("CYCLE_DIAGNOSTICS " + json.dumps(cycles, sort_keys=True))
    print("SOLOVKY_SAMPLE " + json.dumps(delta, sort_keys=True))
    if router is not None:
        print("DACHA_ROUTER_SAMPLE " + json.dumps(router, sort_keys=True))
    for warning in warnings:
        print("::warning::" + warning)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
