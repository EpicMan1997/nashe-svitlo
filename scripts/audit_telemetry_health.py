"""Read-only aggregate production telemetry audit. Never print watts, SOC or credentials."""
import json
import math
import time
from collections import Counter
from datetime import datetime, timezone
from check_powerocean_health import fetch, age

STATIONS=("dacha:dp3","dacha:d2","dacha:d3p","dacha:r3pw","home:po","solovky:d2","solovky:r2","naumenky:d2")
FIELDS=("socPercent","inputW","outputW")
def valid(value):
    return type(value) in (int,float) and math.isfinite(value)
def summarize(health, frame, private, now):
    devices=frame.get("devices") or {}
    cache=private.get("fieldCacheStatus") or {}
    rows={}
    for key in STATIONS:
        reading=devices.get(key) or {}
        elapsed=age(reading.get("updatedAt"),now)
        source=reading.get("source")
        ttl=240 if source=="private-mqtt" else 150
        field_ages=cache.get(key) or {}
        rows[key]={
            "missing":[field for field in FIELDS if not valid(reading.get(field))],
            "fresh":elapsed is not None and 0<=elapsed<=ttl,
            "source":source if source in ("private-mqtt","official-api") else "none",
            "age_s":round(elapsed) if elapsed is not None else None,
            "estimated":reading.get("estimated") is True,
            "operation":reading.get("operation") if reading.get("operation") in ("charging","holding","discharging","unknown") else "unknown",
            "collector_fields":{k:round(v) for k,v in field_ages.items() if k in FIELDS+("gridW","homeW","batteryW","solarW") and valid(v)} if isinstance(field_ages,dict) else {},
        }
    problem=health.get("problem")
    allowed=("incomplete_telemetry","incomplete_devices","private_unavailable","private_invalid_data","network","timeout","rate_limited","api_error","invalid_data","missing_secrets","no_readings")
    if problem and problem not in allowed:
        problem="private_http_error" if str(problem).startswith("private_http_") else "other"
    cached=frame.get("cachedPowerOcean") or {}
    cached_age=age(cached.get("updatedAt"),now)
    rows["home:po"]["separate_soc_fresh"]=cached.get("estimated") is not True and valid(cached.get("socPercent")) and cached_age is not None and 0<=cached_age<=240
    rows["home:po"]["separate_soc_age_s"]=round(cached_age) if cached_age is not None else None
    return {"version":health.get("actualSupplyVersion") if type(health.get("actualSupplyVersion")) is int else None,"status":health.get("status") if health.get("status") in ("ok","degraded","unavailable") else "unknown","problem":problem,"devices":len(devices),"stations":rows}

def river_power_origin(frame, private, row):
    """Classify gateway watts against the collector report for the same cycle."""
    if not row["fresh"] or row["estimated"] or any(k in row["missing"] for k in ("inputW", "outputW")):
        return "missing"
    stamp = frame.get("mqttCollectionAt")
    if not stamp or private.get("lastAttemptAt") != stamp or row["source"] != "private-mqtt":
        return "unverified"
    missing = (private.get("river2") or {}).get("missing")
    if not isinstance(missing, list):
        return "unverified"
    if any(k in missing for k in ("inputW", "outputW")):
        return "cached_or_partial"
    return "collector_and_gateway"

def cycle_totals(cycles):
    """Count the last selected sample per cycle, using unrounded freshness flags."""
    powerocean_soc = river2_power = complete = 0
    for result in cycles.values():
        complete += result["status"] == "ok"
        po = result["stations"]["home:po"]
        direct_soc = po["fresh"] and not po["estimated"] and "socPercent" not in po["missing"]
        powerocean_soc += direct_soc or po["separate_soc_fresh"]
        # Includes still-valid cached watts. RIVER2_POWER_ORIGINS reports provenance.
        river2_power += result["river2_power_origin"] != "missing"
    return {"count": len(cycles), "complete": complete,
            "powerocean_soc": powerocean_soc, "river2_power": river2_power}

def main():
    counts=Counter()
    cycles={}
    for n in range(12):
        try:
            health=fetch("nashe-svitlo-ecoflow","health")
            frame=fetch("nashe-svitlo-ecoflow","snapshot")
            try: private=fetch("nashe-svitlo-private","health")
            except Exception: private={}
            result=summarize(health,frame,private,datetime.now(timezone.utc))
            counts[(result["status"],str(result["problem"]))]+=1
            stamp=frame.get("mqttCollectionAt")
            if stamp:
                result["river2_power_origin"] = river_power_origin(frame, private, result["stations"]["solovky:r2"])
                previous = cycles.get(stamp)
                if result["river2_power_origin"] != "unverified" or previous is None:
                    cycles[stamp]=result
            print("TELEMETRY_AUDIT "+json.dumps(result,sort_keys=True),flush=True)
        except Exception as e:
            counts[("probe_error",type(e).__name__)]+=1
            print("TELEMETRY_AUDIT_ERROR "+type(e).__name__,flush=True)
        if n<11: time.sleep(23)
    print("TELEMETRY_AUDIT_COUNTS "+json.dumps([{"status":s,"problem":p,"count":c} for (s,p),c in counts.items()]),flush=True)
    print("TELEMETRY_DISTINCT_CYCLES "+json.dumps(cycle_totals(cycles)),flush=True)
    print("RIVER2_POWER_ORIGINS "+json.dumps(Counter(r["river2_power_origin"] for r in cycles.values())),flush=True)
    return 1 if not cycles else 0
if __name__=="__main__":raise SystemExit(main())
