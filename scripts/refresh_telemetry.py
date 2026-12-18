"""Sample a single cycle after a refresh, without writing station or archive data."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json

from audit_telemetry_health import solovky_observation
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


def main():
    try:
        frame, private = read_pair()
        signals, cycles, delta = diagnostics(frame, private, datetime.now(timezone.utc))
    except Exception:
        # A failed sample is not evidence of missing readings at a station.
        print("::warning::Refresh telemetry sample unavailable or stale")
        return 1
    print("SIGNAL_STATES " + json.dumps(signals, sort_keys=True))
    print("CYCLE_DIAGNOSTICS " + json.dumps(cycles, sort_keys=True))
    print("SOLOVKY_SAMPLE " + json.dumps(delta, sort_keys=True))
    if signals["dp3_soc"][1] == signals["dp3_watts"][1] == "missing":
        print("::warning::DELTA Pro 3 has no current charge or watt pair")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
