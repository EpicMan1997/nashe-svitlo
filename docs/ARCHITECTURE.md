# Architecture

For device-level behavior and troubleshooting, see [Reading the energy dashboard](TELEMETRY.md).

## System boundaries

Nashe Svitlo has two independent delivery paths:

1. **Schedules:** Python collectors reconcile independent public sources and publish validated JSON and historical data with the static PWA.
2. **Observations:** a public Cloudflare Worker normalizes supported EcoFlow readings, maintains minute-level supply observations in a Durable Object and exposes a minimal browser-safe interface. The private collector is an external dependency, not a component reproducible from this repository alone.

```mermaid
flowchart TD
    Sources[Schedule sources] --> Refresh[scripts/refresh.py]
    Refresh --> State[(Schedule archives)]
    State --> Build[Build validation]
    Official[EcoFlow official API] --> Gateway[Public telemetry gateway]
    Private[Private telemetry collector] --> Gateway
    Gateway --> Actual[(Observed supply history)]
    Gateway --> Browser[Browser and PWA]
    Actual --> Archive[scripts/actual_history.py]
    Archive --> State
    Build --> Pages[GitHub Pages]
    Pages --> Browser
```

## Source of truth

| Concern | Source of truth |
| --- | --- |
| Published plan | Date- and group-matched source consensus; preliminary/stale status when evidence is insufficient |
| Current device reading | Timestamped provider telemetry after validation |
| Actual supply | Per-location inference; explicit owner-confirmed intervals retain separate provenance |
| Historical analytics | Stored minute observations and plan snapshots, not chart colors |
| Current UI | Published Pages assets, not an unverified commit |
| Gateway version | Live health response, not merely uploaded source code |

The frontend may round a displayed interval to 15 minutes or fill an estimated gap. These display operations must not alter raw observations or silently create confirmed statistics. Locations with the same scheduled group retain independent actual histories.

## Reliability

- Source fetches and freshness checks are independent of agreement on outage hours.
- Network requests use bounded timeouts. Missing or stale telemetry is not a new measurement.
- HTML comes from the network first. Offline navigation uses the last fully installed shell. Exact versioned styles and scripts can use that shell’s cache. Schedule and telemetry requests always require the network. See the [startup measurements](PERFORMANCE.md).
- GitHub Actions runs tests before publication and checks the public files afterwards.
- Cloudflare deployment must preserve existing bindings, schedules and Durable Object storage, and verify the active inference version.

## Security and privacy

No production credentials belong in the static frontend, repository or logs. API authentication is handled on the server. Public aliases and selected telemetry/history are intentionally visible through the application; the service is not a private household data vault. Review any new published field for privacy impact. See [SECURITY.md](../SECURITY.md).

## Maintenance boundaries

The application intentionally uses a lightweight static frontend and a small set of server-side services. Avoid introducing a framework or database migration merely for cosmetic restructuring. Refactor large modules incrementally behind regression tests. Preserve archive formats and public URLs unless a migration is planned.

Operational notes: [reliable updates](RELIABLE-UPDATES.md), [telemetry gateway](../cloudflare/ecoflow/README.md), [engineering history](PROJECT-HISTORY.md).

### Gateway release verification

A content upload alone does not prove that the active Durable Object is serving the new implementation. The gateway deployment workflow identifies the previous active version, verifies the uploaded source fingerprint and unchanged configuration, explicitly activates the verified version with the documented immediate Durable Object update strategy, and checks both live inference version and active deployment metadata. A failed activation is rolled back to the previous version when no concurrent change is detected. No storage migration is performed. See [Cloudflare deployment API](https://developers.cloudflare.com/api/workers/deployments/methods/create/).

Tooling-only changes run a read-only runtime check rather than re-uploading a working gateway. The check confirms the expected live inference version, active deployment metadata, presence of the telemetry binding, cron configuration and a nonempty device response. A gateway source change still requires exact content verification and explicit activation. A runtime check is not a byte-for-byte source attestation.

## Refresh history

The Pages workflow publishes and verifies the site on every successful run.
Schedule changes, observations, failures and recoveries go directly to `main`.
When only provider timestamps and successful run metadata change, the workflow
stores `state.json` and `workflow_health.json` on `refresh-checkpoints`.
The first run after one hour or a Kyiv date change writes to `main` again.

The next refresh accepts newer timestamps only for a matching base state blob
and checks all other fields for equality. It never executes branch contents.
If the checkpoint cannot be read, the refresh starts with the last state on
`main`. If saving fails, the usual conflict and archive recovery logic applies.
See [routing rules](../scripts/refresh_checkpoints.py) and
[local Git tests](../tests/test_refresh_checkpoints.py).
