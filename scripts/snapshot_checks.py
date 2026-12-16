"""Validate minute-level archives without accessing the network or logging payloads."""
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

LOCATIONS = {"home", "solovky", "dacha"}
KYIV = ZoneInfo("Europe/Kyiv")


def require(condition):
    if not condition:
        raise ValueError("Inconsistent history snapshot")


def intervals(rows, count, modes):
    require(isinstance(rows, list))
    end = 0
    for row in rows:
        require(isinstance(row, list) and len(row) == 3)
        a, b, mode = row
        require(type(a) is int and type(b) is int and end <= a < b <= count)
        require(mode in tuple(modes))
        yield a, b, mode
        end = b


def validate_history(history, *, legacy=False):
    require(isinstance(history, dict) and isinstance(history.get("locations"), dict))
    require(type(history.get("version")) is int and history["version"] == 1)
    if not legacy:
        require(set(history["locations"]) == LOCATIONS)
    for key, records in history["locations"].items():
        require(key in LOCATIONS and isinstance(records, dict))
        for iso, r in records.items():
            d = date.fromisoformat(iso)
            require(str(d) == iso and isinstance(r, dict))
            start = datetime.combine(d, datetime.min.time(), KYIV)
            count = int(((start+timedelta(days=1)).timestamp()-start.timestamp())/60)
            for field in ("day_minutes","on","off","unknown","generator","recovered"):
                require(type(r.get(field)) is int and 0 <= r[field] <= count)
            require(r["day_minutes"] == count)
            minutes = ["0"]*count
            for a,b,mode in intervals(r.get("segments"),count,"123"):
                minutes[a:b] = [mode]*(b-a)
            for mode,field in enumerate(("unknown","on","off","generator")):
                require(r[field] == minutes.count(str(mode)))
            recovered = 0
            for a,b,mode in intervals(r.get("confirmed",[]),count,"45"):
                require(minutes[a:b] == [{"4":"1","5":"2"}[mode]]*(b-a))
                recovered += b-a
            if not legacy or "confirmed" in r:
                require(recovered == r["recovered"])
            require(r["recovered"] <= r["on"] + r["off"])
            plan = r.get("plan")
            if plan is not None:
                require(isinstance(plan,dict))
                for field in ("covered","matched","covered_off","total"):
                    require(type(plan.get(field)) is int and 0 <= plan[field] <= count)
                require(plan["covered"] == r["on"] + r["off"])
                require(plan["matched"] <= plan["covered"])
                planned = plan["covered_off"]
                require(planned <= min(plan["covered"], plan["total"]))
                # Unobserved and generator minutes are the only possible remainder.
                require(plan["total"] - planned <= count - plan["covered"])
                # The mismatch is the symmetric difference of planned and actual outages.
                mismatch = plan["covered"] - plan["matched"]
                twice_overlap = planned + r["off"] - mismatch
                require(twice_overlap % 2 == 0)
                overlap = twice_overlap // 2
                require(max(0, planned - r["on"]) <= overlap <= min(planned, r["off"]))


def validate_minutes(live):
    require(isinstance(live,dict) and set(live)=={"captured_at","locations"})
    stamp = datetime.fromisoformat(live["captured_at"])
    require(stamp.tzinfo is not None)
    today = stamp.astimezone(timezone.utc).date()
    locations=live["locations"]
    require(isinstance(locations,dict) and set(locations)==LOCATIONS)
    for key,loc in locations.items():
        require(isinstance(loc,dict) and set(loc) <= {"days","withdrawn","coverage"} and loc.get("days"))
        for field,days in loc.items():
            require(isinstance(days,dict) and len(days)<=9)
            for iso,bins in days.items():
                d=date.fromisoformat(iso)
                require(str(d)==iso and 0 <= (today-d).days <= 8)
                require(isinstance(bins,str) and len(bins)==1440)
                require(set(bins)<=set("012345" if field=="days" else "01"))
                if field=="withdrawn":
                    require(key=="home" and iso in loc["days"])
    return live
