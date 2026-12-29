"""Read-only production check: distinguish collector failure from gateway suppression.
Never log actual watts, battery percentage, credentials or payloads.
"""
from datetime import datetime, timezone
import json
import os
from check_live_status import delta_pro_signals, measured, powerocean_charge_source
import urllib.request
import urllib.error
from telemetry_cycles import (age, cycle_diagnostics, dp3_idle_path, dp3_supply_path, powerocean_mode,
                              river_age_path, river_clock_path, river_delivery)

HOST='ssolovko.workers.dev'
HEADERS={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'}
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
def fetch(worker,path):
    with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(
        'https://'+worker+'.'+HOST+'/'+path,headers=HEADERS),timeout=12) as r:
        return json.loads(r.read(2000000))
def numeric(v):return type(v) in (int,float)
def powerocean_watts(row, now):
    """Accept signed battery power or a complete energy balance, independent of SOC."""
    if not isinstance(row,dict) or row.get("estimated") or row.get("socOnly"):
        return "missing"
    elapsed=age(row.get("updatedAt"),now)
    source=row.get("source","private-mqtt")
    limit={"private-mqtt":240,"official-api":150}.get(source) if isinstance(source,str) else None
    if limit is None or elapsed is None or not 0<=elapsed<=limit:
        return "missing"
    battery=row.get("batteryW")
    direct=numeric(battery) and -30000<=battery<=30000
    balance=all(numeric(row.get(k)) and 0<=row[k]<=30000 for k in ("inputW","outputW","solarW"))
    if not (direct or balance):
        return "missing"
    mode = powerocean_mode(row, now)
    if mode == "power-stuck" or (mode == "known" and row.get("poPowerStuck") is True
                                 and row.get("poEvidenceReason") in ("soc-window", "soc-trend", "soc-recharged", "soc-full")):
        return "frozen"
    if row.get("operation") not in ("charging","holding","discharging"):
        return "missing"
    if row.get("retained") is True:
        return "retained"
    return "fallback" if source=="official-api" else "available"


def assess(private,public,frame,now):
    fields=(private.get('fieldCacheStatus') or {}).get('home:po') or {}
    fresh=lambda k:numeric(fields.get(k)) and 0<=fields[k]<=240
    collector=fresh('batteryW') or (fresh('gridW') and fresh('homeW') and fresh('solarW'))
    po=(frame.get('devices') or {}).get('home:po') or {}
    stamp=age(po.get('updatedAt'),now)
    cache=age(public.get('powerOceanCachedAt'),now)
    power = powerocean_watts(po, now)
    if power == "frozen":
        return "power_stuck", stamp
    if power != "missing":
        return "ok", stamp
    if not collector:return 'upstream_no_fresh_power',stamp
    if stamp is not None and stamp>480:return 'gateway_gap',stamp
    if stamp is None and (cache is None or cache>480):return 'gateway_gap',stamp
    return 'awaiting_fresh_gateway_sample',stamp
def signal_states(private, frame, now):
    """Only compare the collector and the gateway when their cycle IDs match."""
    stamp = frame.get("mqttCollectionAt")
    same = bool(stamp and stamp == private.get("lastAttemptAt"))
    rows = frame.get("devices") or {}
    cache = private.get("fieldCacheStatus") or {}
    river = rows.get("solovky:r2")

    def upstream(key, fields):
        if not same:
            return "unverified"
        ages = cache.get(key) or {}
        values = [ages.get(k) for k in fields]
        if not all(numeric(v) for v in values):
            return "unreported"
        return "present" if all(0 <= v <= 240 for v in values) else "expired"

    paths = [upstream("home:po",fields) for fields in (("batteryW",),("gridW","homeW","solarW"))]
    power_path = next(state for state in ("present","expired","unreported","unverified") if state in paths)
    delta = delta_pro_signals(frame, now)
    power = measured(river,now,("inputW","outputW"))
    charge = powerocean_charge_source(frame, now)
    return {
        "dp3_soc":[upstream("dacha:dp3",("socPercent",)), delta["charge"]],
        "dp3_watts":[upstream("dacha:dp3",("inputW","outputW")), delta["power"]],
        "po_watts":[power_path,powerocean_watts(rows.get("home:po"),now)],
        "po_soc":[upstream("home:po",("socPercent",)),
                  charge],
        "river_watts":[upstream("solovky:r2",("inputW","outputW")),
                       "retained" if power and river.get("retained") is True else
                       "available" if power else "missing"],
    }


def record_paths(paths, frame, private, now, *, signals=None):
    """Pair by collector ID. A subsequent unmatched poll cannot invalidate a pair."""
    stamp = frame.get("mqttCollectionAt")
    elapsed = age(stamp, now)
    if elapsed is None or not 0 <= elapsed <= 360:
        return False
    paired = private.get("lastAttemptAt") == stamp
    if paired or stamp not in paths or paths[stamp]["river_watts"][0] == "unverified":
        states = dict(signals) if signals is not None else signal_states(private, frame, now)
        states["dp3_supply"] = dp3_supply_path(frame, states["dp3_watts"][1])
        states["dp3_idle"] = dp3_idle_path(frame, states["dp3_supply"], now)
        states["river_clocks"] = river_clock_path(frame, private, now, states["river_watts"])
        states["po_mode"] = powerocean_mode((frame.get("devices") or {}).get("home:po"), now)
        states["river_age_path"] = river_age_path(frame, private, now, states["river_watts"])
        states["river_delivery"] = river_delivery(frame, private, now, states["river_watts"])
        paths[stamp] = states
    return True


def report_signals(private, frame, now):
    states = signal_states(private,frame,now)
    print("SIGNAL_STATES " + json.dumps(states,sort_keys=True))
    paths = {}
    if record_paths(paths, frame, private, now, signals=states):
        print("CYCLE_DIAGNOSTICS " + json.dumps(cycle_diagnostics(paths), sort_keys=True))
    else:
        print("::warning::Cycle diagnostics skipped for missing or stale collector clock")
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path,"a",encoding="utf-8") as summary:
            print("### Свіжість телеметрії", file=summary)
            print("| Показник | Поля збирача | Дані шлюзу |", file=summary)
            print("| --- | --- | --- |", file=summary)
            labels = {"frozen":"значення потужності застигли", "fallback":"резервний API", "present":"є в межах 4 хв", "expired":"прострочено",
                      "unreported":"немає підтвердження", "unverified":"цикли не звірено",
                      "retained":"попередній свіжий пакет", "available":"є",
                      "missing":"немає свіжих даних", "direct":"спільний пакет",
                      "separate":"окремий час виміру", "conflict":"різні значення на один час"}
            for key,title in (("dp3_soc","Заряд DELTA Pro 3"), ("dp3_watts","Потужність DELTA Pro 3"),
                              ("po_soc","Заряд PowerOcean"), ("po_watts","Потужність PowerOcean"),
                              ("river_watts","Потужність RIVER 2")):
                origin, result = states[key]
                print(f"| {title} | {labels[origin]} | {labels[result]} |",file=summary)


def main():
    try:
        private=fetch('nashe-svitlo-private','health')
        public=fetch('nashe-svitlo-ecoflow','health')
        frame=fetch('nashe-svitlo-ecoflow','snapshot')
        now=datetime.now(timezone.utc)
        status,seconds=assess(private,public,frame,now)
        try:
            report_signals(private,frame,now)
        except (OSError, TypeError, AttributeError, ValueError, OverflowError):
            print("::warning::Signal summary unavailable")
        print('PowerOcean health:',status,'sample_age_seconds:',round(seconds) if seconds is not None else 'missing')
        if status=='gateway_gap':
            print('::error::Fresh PowerOcean collector data has not reached the public gateway.')
            return 1
        if status == "power_stuck":
            print("::warning::PowerOcean power is frozen. See the separate supply decision in CYCLE_DIAGNOSTICS.")
        elif status!='ok': print('::warning::PowerOcean sample delayed; do not infer supply from missing readings.')
        return 0
    except Exception:
        print('::warning::PowerOcean health check unavailable.')
        return 0
if __name__=='__main__':raise SystemExit(main())
