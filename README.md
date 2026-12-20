<div align="center">

[![Nashe Svitlo dashboard showing sample schedules and power history](docs/screenshots/cover.jpg)](https://epicman1997.github.io/nashe-svitlo/case-study/)

# Nashe Svitlo · Наше Світло

A mobile outage tracker for Ukraine. Compare the published schedule with what battery telemetry suggests actually happened.

[![Production deployment](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/refresh.yml/badge.svg?branch=main)](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/refresh.yml)
[![Quality checks](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/security-check.yml/badge.svg?branch=main)](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/security-check.yml)
[![Live availability and freshness](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/live-status.yml/badge.svg?branch=main)](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/live-status.yml)
[![Release](https://img.shields.io/github/v/release/EpicMan1997/nashe-svitlo)](https://github.com/EpicMan1997/nashe-svitlo/releases)

[**Compare plan vs. actual**](https://epicman1997.github.io/nashe-svitlo/case-study/) · [Live application in English](https://epicman1997.github.io/nashe-svitlo/?lang=en) · [Architecture](docs/ARCHITECTURE.md) · [Performance](docs/PERFORMANCE.md) · [Changelog](CHANGELOG.md) · [Developer guide](CONTRIBUTING.md)

</div>

## The schedule says 20:00. When did power actually return?

[Try the interactive demo](https://epicman1997.github.io/nashe-svitlo/case-study/). In this sample day, the evening outage lasts until 22:00. That leaves the household with **14 hours of power instead of 16**. Switch to **On time** or **Early** to compare the same schedule with different readings.

Then select **No signal**. The app keeps the plan visible and leaves the actual result unknown. [See how the comparison is tested](tests/case-study.test.cjs).

<p align="center">
  <img src="docs/screenshots/schedule.png" width="310" alt="Daily schedule compared with EcoFlow observations and current battery state">
  <img src="docs/screenshots/history.png" width="310" alt="Historical comparison with outage totals, missing observations and agreement">
</p>

*Sample screens with [synthetic readings](scripts/portfolio.py). The dashboard compares quarter-hour intervals. The demo uses individual minutes to illustrate missing data.*

## My role

I built this project around outages my family experienced in Ukraine. I set the product priorities, supplied examples from real equipment and reviewed the results against the schedules and screens we use. I used AI coding agents for implementation, debugging, automated tests, documentation and deployments.

One issue I flagged was a low agreement score that looked neutral even when we had substantially less power than planned. A shifted outage can also lower agreement without reducing total time with power. The [regression tests](tests/page-runtime-smoke.test.cjs) cover both outcomes.

## Engineering results

| Problem | Decision | Evidence |
| --- | --- | --- |
| Slow first visit | Start fetching the schedule while HTML streams | [331 ms to visible status](https://github.com/EpicMan1997/nashe-svitlo/actions/runs/50622138283/job/156201988729), median of three Chromium runs with [simulated latency](docs/PERFORMANCE.md) on 1.4.11 |
| Growing history | Fetch history on demand and revalidate with ETags | [Zero history requests on the default view](docs/PERFORMANCE.md#dashboard-requests-in-1412) |
| Conflicting schedules | Check date and supply group before comparing providers | [Decision rules](scripts/schedule_decisions.py) and [tests](tests/test_refresh.py) |
| Stale telemetry | Track charge and power on separate clocks, preserve unknown intervals | [Signal diagnostics](docs/TELEMETRY.md) and [gateway tests](cloudflare/ecoflow/worker.test.mjs) |

## Code map

- **Python** · [Collect schedules](scripts/refresh.py), [parse provider reports](scripts/schedule_parsers.py) and [preserve archive updates](scripts/persist_state.py).
- **Cloudflare Workers** · [Merge API and MQTT readings](cloudflare/ecoflow/readings.mjs), [infer supply](cloudflare/ecoflow/actual.mjs) and [serve snapshots](cloudflare/ecoflow/worker.mjs).
- **JavaScript PWA** · [Render the dashboard](site/dashboard.js), [refresh station data](site/ecoflow-live.js) and [cache the app shell](site/sw.js).
- **GitHub Actions** · [Run quality checks](.github/workflows/security-check.yml), [publish and verify](.github/workflows/refresh.yml) and [monitor availability](.github/workflows/live-status.yml).

## Run locally

With Python 3.12, serve the static site from the repository root.

```bash
python -m http.server 8000 --directory site
```

Open the [local demo](http://localhost:8000/case-study/) or [dashboard](http://localhost:8000/). The checkout includes a bootstrap schedule. The [development guide](CONTRIBUTING.md) covers dependencies and tests without production credentials.

## Reliability and limitations

Station readings support an estimate of grid availability. Missing readings and generator intervals are excluded from agreement. The [private collector](cloudflare/COLLECTOR.md) runs separately. The repository has no open-source license.

[Current priorities](docs/RELIABILITY.md) · [Recovery](docs/RESTORE.md) · [Security](SECURITY.md) · [Documentation](docs/README.md)

## Українською

[Наше Світло](https://epicman1997.github.io/nashe-svitlo/) зіставляє графік відключень зі спостереженнями станцій EcoFlow. Пропуски даних видно на графіку. На iPhone відкрийте сайт у Safari та виберіть «Поділитися» → «На початковий екран».
