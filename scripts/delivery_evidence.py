"""Read existing gateway logs only. A Telegram API acknowledgement is not a read receipt."""
import json
import time
from urllib.request import Request


def statuses(value, depth=0):
    """Use a set because Cloudflare can include both structured and serialized copies."""
    if depth > 12:
        return set()
    result = set()
    if isinstance(value, dict):
        status = value.get("status")
        if ("deliveryError" in value and type(value.get("retryPending")) is bool
                and isinstance(value.get("reason"), str) and isinstance(status, str)
                and status in ("checked", "sent", "send_failed", "edited", "edit_failed", "retry_backoff")):
            if status != "checked":
                result.add(status)
            if value.get("recentSend") is True:
                # At the time of that tick, not necessarily the time of this audit.
                result.add("stored_ack_at_tick")
        children = value.values()
    elif isinstance(value, list):
        children = value
    elif isinstance(value, str) and len(value) < 8000 and "{" in value:
        try:
            record, _ = json.JSONDecoder().raw_decode(value[value.index("{"):])
        except (ValueError, RecursionError):
            return result
        children = [record]
    else:
        return result
    for child in children:
        result.update(statuses(child, depth + 1))
    return result


def probe(cf):
    """Look for actual sends separately from routine no-op checks in a bounded sample."""
    end = int(time.time() * 1000)
    base = cf.root.split("/workers/scripts/")[0]
    seen = set()
    unavailable = 0
    for term in ("sent", "send_failed", "telegram cron"):
        filters = [
            {"key": "$metadata.service", "operation": "eq", "type": "string", "value": "nashe-svitlo-ecoflow"},
            {"key": "$metadata.message", "operation": "includes", "type": "string", "value": term},
        ]
        payload = {"queryId": "nashe-svitlo-delivery", "dry": True, "view": "events", "limit": 100,
                   "timeframe": {"from": end - 86400000, "to": end},
                   "parameters": {"datasets": ["cloudflare-workers"], "filterCombination": "and",
                                  "filters": filters}}
        request = Request(base + "/workers/observability/telemetry/query",
                          data=json.dumps(payload).encode(),
                          headers={**cf.headers, "Content-Type": "application/json"})
        try:
            with cf.opener.open(request, timeout=12) as response:
                data = json.loads(response.read(4000000))
            events = data["result"]["events"]
            if data.get("success") is not True or not isinstance(events, (list, dict)):
                raise ValueError()
            seen.update(statuses(events))
        except Exception:
            unavailable += 1
    print("TELEGRAM_EVIDENCE " + json.dumps({"observed": sorted(seen), "unavailable_queries": unavailable}))
    if seen.intersection({"send_failed", "edit_failed", "retry_backoff"}):
        print("::warning::Telegram delivery failure or backoff observed in sampled gateway logs")
    if not seen.intersection({"sent", "stored_ack_at_tick"}):
        print("::warning::No Telegram send acknowledgement verified in sampled gateway logs")
