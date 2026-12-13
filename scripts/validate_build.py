#!/usr/bin/env python3
"""Validate published artifacts *after* refresh and before GitHub Pages upload.

No network dependencies. Missing data is legitimate ("unknown"); structurally
incorrect, dated or contradictory payloads must fail deployment.
"""
import json
import re
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
KYIV = ZoneInfo("Europe/Kyiv")
LOCATIONS = {"dacha": "3.1", "home": "4.1", "solovky": "4.1", "naumenky": "10.1"}
STATUSES = {"normal", "preliminary", "stale", "unknown", "suspended"}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def minutes(value):
    require(isinstance(value, str) and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d|24:00", value),
            "Invalid time: " + repr(value))
    h, m = map(int, value.split(":"))
    return h * 60 + m


def check_intervals(intervals, context):
    require(isinstance(intervals, list), context + ": outages must be a list")
    end = 0
    for row in intervals:
        require(isinstance(row, list) and len(row) == 2,
                context + ": invalid interval " + repr(row))
        start, stop = [minutes(x) for x in row]
        require(start >= end and stop > start and stop <= 1440,
                context + ": overlapping, reversed or out-of-order intervals " + repr(row))
        end = stop


def check_emergency(alert, context, now):
    if alert is None:
        return
    require(isinstance(alert, dict), context + ": emergency must be object or null")
    require(alert.get("level") in ("active", "partial"), context + ": invalid emergency level")
    require(isinstance(alert.get("source_checked"), bool), context + ": source_checked missing")
    if alert.get("source_type") == "regional_pages":
        allowed = {
            "Київщина.info": "https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivska-oblast/",
            "GPV": "https://gpv-ua.com/kyivska-oblast",
            "Карта світла": "https://mapasvitla.com.ua/kyivska-oblast/dtek-krem/3.1",
        }
        sources = alert.get("sources")
        require(context == "dacha" and isinstance(sources, list) and
                all(isinstance(s, str) and s in allowed for s in sources) and len(set(sources)) >= 2 and
                alert.get("source") in sources and alert.get("url") == allowed.get(alert.get("source")) and
                alert["level"] == "partial" and isinstance(alert.get("district_affected"), bool),
                context + ": invalid regional emergency evidence")
    else:
        require(re.fullmatch(r"https://t\.me/dtek_ua/\d+", str(alert.get("url", ""))),
                context + ": emergency URL must be an official DTEK post")
    try:
        issued = datetime.fromisoformat(alert["published_at"]).astimezone(KYIV)
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError(context + ": invalid emergency timestamp") from exc
    age = now - issued
    limit = timedelta(hours=36) if alert["source_checked"] else timedelta(hours=8)
    require(-timedelta(minutes=5) <= age <= limit,
            context + ": emergency alert too old or in future")


def check_payload(payload, season, config, site, now):
    today = now.date()
    require(isinstance(payload, dict), "Schedule payload must be an object")
    try:
        updated = datetime.fromisoformat(payload["updated_at"]).astimezone(KYIV)
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("Updated timestamp missing/invalid") from exc
    require(-timedelta(minutes=5) <= now - updated <= timedelta(minutes=20),
            "Schedule content is stale or timestamp is in the future")
    require(payload.get("today_date") == today.isoformat(), "Wrong local today date")
    require(payload.get("tomorrow_date") == (today + timedelta(days=1)).isoformat(),
            "Wrong local tomorrow date")
    require(isinstance(payload.get("days"), dict) and isinstance(payload.get("logs"), list),
            "Top-level day and history keys missing")
    all_locations = payload.get("locations", {})
    require(set(all_locations) == set(LOCATIONS), "Missing/unknown public locations")
    counts = {}
    for loc, group in LOCATIONS.items():
        place = all_locations[loc]
        require(place.get("group") == group, loc + ": incorrect outage queue")
        require(isinstance(place.get("logs"), list), loc + ": no history array")
        require(isinstance(place.get("days"), dict), loc + ": no day data")
        check_emergency(place.get("emergency"), loc, now)
        counts[loc] = {}
        for day in (today, today + timedelta(days=1)):
            date = day.isoformat()
            entry = place["days"].get(date)
            require(isinstance(entry, dict), loc + "/" + date + ": missing day")
            status = entry.get("status")
            require(status in STATUSES, loc + "/" + date + ": invalid status")
            outages = entry.get("outages")
            check_intervals(outages, loc + "/" + date)
            sources = entry.get("sources", [])
            require(isinstance(sources, list), loc + ": malformed sources")
            reports = entry.get("source_reports", {})
            require(isinstance(reports, dict) and len(reports) >= 3,
                    loc + "/" + date + ": missing source monitoring")
            for source, report in reports.items():
                require(isinstance(report, dict) and report.get("status") in
                        ("match", "preliminary", "unconfirmed", "diff", "old", "unavailable", "partial",
                         "unreadable", "fetch_error", "unpublished"),
                        loc + "/" + date + ": invalid source " + source)
                if report.get("outages") is not None:
                    check_intervals(report["outages"], loc + "/" + source)
            if status == "normal":
                require(len(set(sources)) >= 2, loc + "/" + date + ": unverified confirmed schedule")
                require(sum(r["status"] == "match" for r in reports.values()) >= 2,
                        loc + "/" + date + ": fewer than 2 independent confirming sources")
            if status == "unknown":
                require(not outages, loc + "/" + date + ": unknown must not contain a schedule")
            counts[loc][date] = {"status": status, "matching": sum(
                r["status"] == "match" for r in reports.values())}
    require(isinstance(payload.get("source_health", {}).get("issues"), list),
            "Source-health issues must be included")
    require(isinstance(season, dict) and season.get("basis") == "confirmed_schedules_not_actual_outages",
            "Season data basis is missing")
    require(set(season.get("locations", {})) == set(LOCATIONS), "Season locations do not match")
    for key, location in season["locations"].items():
        require(isinstance(location.get("recorded_days"), int) and location["recorded_days"] >= 0,
                "Invalid season recorded days for " + key)
    if config.get('mode') == 'worker':
        require(config == {'enabled': True, 'mode': 'worker',
                          'snapshotUrl': 'https://nashe-svitlo-ecoflow.ssolovko.workers.dev/snapshot',
                          'fallbackUrl': './ecoflow-snapshot.json', 'streamUrl': ''},
                'Invalid EcoFlow Worker configuration')
    require((config.get('enabled') is True and config.get('mode') == 'published' and
             config.get('snapshotUrl') == './ecoflow-snapshot.json' and
             config.get('streamUrl') == '') or
            config == {"enabled": False, "snapshotUrl": "", "streamUrl": ""} or (
        config.get("enabled") is True
        and isinstance(config.get("snapshotUrl"), str)
        and isinstance(config.get("streamUrl"), str)),
        "EcoFlow live configuration is malformed")
    if config.get('mode') in ('published', 'worker'):
        snap = json.loads((site / 'ecoflow-snapshot.json').read_text(encoding='utf-8'))
        require(snap.get('version') == 1 and snap.get('mode') == 'scheduled',
                'Incorrect EcoFlow published snapshot version')
        require(snap.get('connection') in (None, 'ok', 'unavailable'),
                'Unexpected EcoFlow provider state')
        try:
            snap_time = datetime.fromisoformat(snap['emittedAt']).astimezone(KYIV)
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError('EcoFlow snapshot timestamp invalid') from error
        require(-timedelta(minutes=5) <= now - snap_time <= timedelta(minutes=25),
                'EcoFlow snapshot expired or timestamp in future')
        permitted = {'dacha:dp3', 'dacha:dp3eb', 'dacha:d2',
                     'solovky:d2', 'solovky:d2eb', 'naumenky:d2',
                     'unassigned:delta2-1', 'unassigned:delta2-2', 'unassigned:delta2-3'}
        readings = snap.get('devices', {})
        require(isinstance(readings, dict) and set(readings).issubset(permitted),
                'Unexpected identity in public EcoFlow snapshot')
        import math
        for key, reading in readings.items():
            require(isinstance(reading, dict), 'Malformed EcoFlow public reading')
            require(set(reading).issubset({'updatedAt', 'socPercent', 'inputW',
                                           'outputW', 'runtimeMinutes', 'operation', 'estimated'}),
                    'Sensitive or unapproved EcoFlow field published')
            require('estimated' not in reading or type(reading['estimated']) is bool,
                    'Invalid estimated battery SOC flag')
            for field, upper in (('socPercent', 100), ('inputW', 20000), ('outputW', 20000),
                                 ('runtimeMinutes', 10080)):
                value = reading.get(field)
                if value is not None:
                    require(type(value) in (int, float) and math.isfinite(value)
                            and (1 if field == 'runtimeMinutes' else 0) <= value <= upper,
                            'Incorrect EcoFlow reading ' + field)
        require(isinstance(snap.get('unassigned'), list) and
                set(snap['unassigned']).issubset({
                    'unassigned:delta2-1','unassigned:delta2-2','unassigned:delta2-3'}),
                'Unapproved unassigned EcoFlow keys')
        allowed_availability_keys = {
            'dacha:dp3', 'dacha:dp3eb', 'dacha:d3p', 'dacha:d2', 'dacha:r3pw',
            'home:po', 'solovky:d2', 'solovky:d2eb', 'solovky:r2', 'naumenky:d2'}
        allowed_availability_states = {
            'unavailable', 'unsupported', 'unassigned', 'readable',
            'not_listed', 'api_error', 'invalid_data', 'rate_limited'}
        available = snap.get('availability', {})
        require(isinstance(available, dict) and
                set(available).issubset(allowed_availability_keys) and
                set(available.values()).issubset(allowed_availability_states),
                'Unexpected EcoFlow availability status')
        require(set(snap).issubset({'version', 'mode', 'emittedAt',
                                   'devices', 'availability', 'unassigned', 'connection'}),
                'Unexpected public EcoFlow snapshot metadata')
    manifest = json.loads((site / "manifest.webmanifest").read_text(encoding="utf-8"))
    require(manifest.get("display") == "standalone" and all(
        manifest.get(k) == "./" for k in ("scope", "id", "start_url")),
        "PWA identity/path changed unexpectedly")
    for icon in manifest.get("icons", []):
        require((site / icon["src"]).is_file(), "Missing PWA icon " + icon["src"])
    require((site / "sw.js").is_file() and (site / "ecoflow-live.js").is_file(),
            "Missing client scripts")
    return counts


def read_public_json(path):
    """Check the formatter on generated files without imposing a limit on history."""
    raw = path.read_bytes()
    data = json.loads(raw)
    compact = (json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
    if len(raw) > len(compact):
        print(f"::warning::{path.name} has {len(raw) - len(compact)} extra bytes")
    print(f"Public JSON {path.name}: {len(raw)} bytes")
    return data


def main():
    site = ROOT / "site"
    result = check_payload(
        read_public_json(site / "data.json"),
        read_public_json(site / "season.json"),
        json.loads((site / "ecoflow-live-config.json").read_text(encoding="utf-8")),
        site, datetime.now(KYIV))
    print("Validated release: 4 locations, 2 dates, source reports, "
          "emergencies, season, EcoFlow config, PWA assets")
    for loc, periods in result.items():
        print(" ", loc, periods)


if __name__ == "__main__":
    main()
