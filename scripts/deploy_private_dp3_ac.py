"""One pinned collector update; preserve the active Worker and storage."""
import json
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCK = ROOT / "cloudflare/collector.lock.json"
MANIFEST = ROOT / "cloudflare/collector.dp3-idle.json"


def health(cf):
    request = urllib.request.Request(cf.host + "/health?verify=" + str(time.time_ns()),
                                     headers={"Cache-Control": "no-cache",
                                              "User-Agent": "NasheSvitloDiagnostics/1.0"})
    with cf.opener.open(request, timeout=15) as response:
        result = json.loads(response.read(1000000))
    return (result.get("status") in ("ok", "degraded") and
            result.get("cacheBackend") == "sqlite-do" and
            result.get("riverWindowVersion") == 2,
            result.get("routerWindowVersion") == 1 and result.get("dp3AcDiagnosticVersion") == 1 and
            result.get("dp3IdleVersion") == 1)


def main():
    import inspect_po_dec11 as cf
    import deploy_po_evidence as dep
    from collector_revision import revision, restore_drill
    from collector_dp3_idle import candidate
    from repair_private_soc_clock import configure

    configure()
    manifest = json.loads(MANIFEST.read_text())
    desired = json.loads(LOCK.read_text())
    if manifest.get("target") != desired:
        raise RuntimeError("target_not_pinned")
    previous = dep.active_version()
    if previous != dep.latest_version():
        raise RuntimeError("private_latest_not_active")
    name, modules = cf.download()
    name, modules = restore_drill(cf, name, modules)
    before = revision(name, modules)
    if not health(cf)[0]:
        raise RuntimeError("private_collector_unhealthy")
    if before == desired:
        if not health(cf)[1] or dep.active_version() != previous:
            raise RuntimeError("target_not_active")
        print("DP3_IDLE_DEPLOY verified_already_active", flush=True)
        return
    if before != manifest.get("previous"):
        raise RuntimeError("unexpected_private_revision")
    updated = candidate(name, modules)
    if revision(name, updated) != desired:
        raise RuntimeError("candidate_digest_mismatch")
    bindings, schedules = dep.bindings(), dep.schedules()
    if not schedules or not any(n == "PRIVATE_SNAPSHOT_DO" for n, _ in bindings):
        raise RuntimeError("private_settings_missing")
    # Recheck immediately before the content-only upload.
    current_name, current_modules = cf.download()
    if (revision(current_name, current_modules) != before or
            dep.active_version() != previous or dep.latest_version() != previous):
        raise RuntimeError("concurrent_private_deployment")
    uploaded = None
    try:
        cf.put(name, updated)
        uploaded = dep.await_uploaded_content(previous, updated)
        if dep.active_version() not in (previous, uploaded):
            raise RuntimeError("concurrent_private_activation")
        if dep.bindings() != bindings or dep.schedules() != schedules:
            raise RuntimeError("private_settings_changed")
        if dep.active_version() != uploaded or not health(cf)[1]:
            dep.activate(uploaded)
        for _ in range(12):
            if (health(cf) == (True, True) and dep.active_version() == uploaded and
                    dep.latest_version() == uploaded):
                final_name, final_modules = cf.download()
                if revision(final_name, final_modules) != desired:
                    raise RuntimeError("active_digest_mismatch")
                if dep.bindings() != bindings or dep.schedules() != schedules:
                    raise RuntimeError("private_settings_changed")
                print("DP3_IDLE_DEPLOY verified_active", flush=True)
                return
            time.sleep(5)
        raise RuntimeError("private_activation_not_verified")
    except Exception:
        # If upload reached Cloudflare but polling failed, recover only our
        # known candidate. Never roll back an intervening deployment.
        latest = dep.latest_version()
        if latest != previous and latest == dep.active_version():
            live_name, live_modules = cf.download()
            if revision(live_name, live_modules) == desired:
                dep.activate(previous)
                print("DP3_IDLE_ROLLBACK requested", flush=True)
        raise


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Do not print remote errors, private source or binding values.
        print("DP3_IDLE_DEPLOY_FAILED " + type(exc).__name__, flush=True)
        raise SystemExit(1)
