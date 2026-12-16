<div align="center">

[![Nashe Svitlo dashboard showing sample schedules and power history](docs/screenshots/cover.jpg)](https://epicman1997.github.io/nashe-svitlo/case-study/)

# Nashe Svitlo · Наше Світло

A personal, AI-assisted project built to answer a practical question during outages in Ukraine. When does the schedule disagree with the evidence from a backup power station?

[![Production deployment](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/refresh.yml/badge.svg?branch=main)](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/refresh.yml)
[![Quality checks](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/security-check.yml/badge.svg?branch=main)](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/security-check.yml)
[![Live availability and freshness](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/live-status.yml/badge.svg?branch=main)](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/live-status.yml)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB)
[![Release](https://img.shields.io/github/v/release/EpicMan1997/nashe-svitlo)](https://github.com/EpicMan1997/nashe-svitlo/releases)
![PWA](https://img.shields.io/badge/PWA-installable-5A0FC8)

[**Interactive case study**](https://epicman1997.github.io/nashe-svitlo/case-study/) · [Live application](https://epicman1997.github.io/nashe-svitlo/) · [Architecture](docs/ARCHITECTURE.md) · [Performance](docs/PERFORMANCE.md) · [Changelog](CHANGELOG.md) · [Developer guide](CONTRIBUTING.md)

</div>

<p align="center">
  <img src="docs/screenshots/schedule.png" width="310" alt="Daily schedule compared with EcoFlow observations and current battery state">
  <img src="docs/screenshots/history.png" width="310" alt="Historical comparison with outage totals, missing observations and agreement">
</p>

The [interactive example](https://epicman1997.github.io/nashe-svitlo/case-study/) lets you simulate a 33-minute gap or total signal loss. It runs entirely in the browser with synthetic data.

Both screenshots use [synthetic data](scripts/portfolio.py). In the first, **97%** of observed minutes match the schedule. The desktop view also compares durations. Rounded outages total 4 h 30 min against 5 h scheduled so far, so the duration is **10% shorter**. Equal durations can still occur at different times. In the second, the station recorded at least **43 extra minutes** without power. The grey gap covers 33 minutes with no measurements and is excluded from the agreement calculation.

## Engineering highlights

| Challenge | Implementation | Evidence |
| --- | --- | --- |
| Slow repeat visits on mobile | Use the installed shell when HTML stalls and request fresh schedule data | [Mobile benchmark](docs/PERFORMANCE.md#visible-status-in-140) · visible status in 474 ms vs 1,595 ms with a delayed document in local Chromium |
| Station data arrives late | Show the schedule after a bounded wait and reveal the battery once its reading arrives | [Browser checks](scripts/portfolio.py) cover initial load, reload, a held response and reduced motion |
| Conflicting schedules | Reconcile provider reports by date and supply group | [Decision rules](scripts/schedule_decisions.py) · [Regression tests](tests/test_refresh.py) |
| Incomplete battery reports | Track missing measurements separately from zero and keep unknown periods visible | [Freshness rules](docs/TELEMETRY.md) · [Gateway tests](cloudflare/ecoflow/worker.test.mjs) |

### Follow one incident

A user sees a charge percentage but no power reading. How can you tell whether the site is broken?

1. Inspect the [freshness rules](docs/TELEMETRY.md). Charge and wattage can arrive at different times.
2. Compare the [collector and gateway cycles](scripts/audit_telemetry_health.py). A repeated response is not an independent sample.
3. Check the [client tests](tests/ecoflow-live.test.cjs) for partial packets. An absent measurement must never become a measured zero.

## Overview

Nashe Svitlo is a Ukrainian-language progressive web application built to make electricity outage schedules and backup power information easier to understand. It combines independent schedule sources with EcoFlow telemetry, compares planned and observed supply, and keeps a daily and seasonal history.

The project addresses a real reliability problem: outage schedules can change without notice, external data sources can disagree, and backup power telemetry is not a direct measurement of grid voltage. The application distinguishes these cases rather than presenting a schedule as a guaranteed supply state.

### Features

| Capability | Description |
| --- | --- |
| Outage schedules | Today and tomorrow, source agreement, preliminary schedules, revision history and emergency warnings |
| Energy dashboard | EcoFlow battery state, input/output power, energy reserve and estimated runtime |
| Plan vs. actual | Independent location-specific supply inference with 15-minute chart labels |
| Historical analytics | Daily timelines, archived schedule revisions and seasonal statistics |
| Progressive web app | Installable interface, responsive layouts and network-first application updates |
| Automated delivery | Source collection, validation, regression tests, GitHub Pages deployment and live verification |

## Architecture

```mermaid
flowchart LR
    S[Independent schedule sources] --> P[Python collector]
    P --> V[Validate and archive]
    V --> G[GitHub Pages]
    E[EcoFlow telemetry] --> W[Cloudflare gateway]
    W --> D[(Durable Object)]
    W --> B[Browser PWA]
    G --> B
    D --> W
```

- **Frontend:** HTML, CSS and JavaScript; service worker and web app manifest.
- **Data pipeline:** Python, Requests and Beautiful Soup; multi-source reconciliation and schema validation.
- **Telemetry:** Cloudflare Workers and Durable Objects; server-side API credentials, timestamped observations and supply inference.
- **Delivery:** GitHub Actions and GitHub Pages, with pinned actions and Python dependencies.

See the [technical architecture](docs/ARCHITECTURE.md) for boundaries, data flow and reliability trade-offs.

## Run locally

Prerequisites: Python 3.12 and a modern Node.js version with the built-in test runner (Node.js 22 recommended).

```bash
git clone https://github.com/EpicMan1997/nashe-svitlo.git
cd nashe-svitlo
python -m venv .venv
# macOS / Linux
source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m http.server 8000 --directory site
```

Open [http://localhost:8000](http://localhost:8000). The repository contains a bootstrap schedule; current production data is generated by the refresh workflow. Some telemetry requires the configured production origin or a separately configured backend. Local tests do not require production credentials.

## Quality and testing

```bash
python -m pip check
python -m unittest discover -s tests -v
node --check site/ecoflow.js
node --check site/ecoflow-live.js
node --test tests/*.test.cjs cloudflare/ecoflow/worker.test.mjs
```

Regression tests cover source conflicts, stale data, schedule boundaries, battery telemetry, inference rules, historical statistics, PWA behavior and UI rendering. Deployment verifies the generated files against the public website. A successful Pages deployment does not by itself establish the health of every upstream source.

See the [documentation index](docs/README.md) for operations, recovery and integration details.

## Repository layout

| Directory | Purpose |
| --- | --- |
| [site/](site/) | Browser application, PWA assets and bootstrap data |
| [scripts/](scripts/) | Collection, validation, archiving and operational tools |
| [cloudflare/ecoflow/](cloudflare/ecoflow/) | Public telemetry gateway and supply inference |
| [tests/](tests/) | Python unit tests and JavaScript regression tests |
| [state/](state/) | Machine-generated schedule and observation archives |
| [.github/workflows/](.github/workflows/) | CI, deployment and operational checks |
| [docs/](docs/) | Architecture, integration guides and historical engineering notes |

### Code map

- [Schedule refresh](scripts/refresh.py) coordinates collection. [Provider parsers](scripts/schedule_parsers.py) scope readings to a queue and date. [Decision rules](scripts/schedule_decisions.py) reconcile conflicting reports and preserve change history. [Emergency notices](scripts/emergency_notices.py) evaluate operator warnings.
- [Telemetry gateway](cloudflare/ecoflow/worker.mjs) handles requests and storage. [Provider](cloudflare/ecoflow/provider.mjs), [readings](cloudflare/ecoflow/readings.mjs), [supply inference](cloudflare/ecoflow/actual.mjs) and [notifications](cloudflare/ecoflow/notifications.mjs) can be tested independently of production. Run `python scripts/bundle_gateway.py` to test the single-module deployment build.
- [Mobile regression tests](scripts/mobile_webkit.py) exercise WebKit touch controls in portrait and landscape using synthetic data. Native iOS installation and background behavior require a physical device.

## Reliability and limitations

[Project progress](docs/PROGRESS.md) · [Restore a daily backup](docs/RESTORE.md) into an isolated directory and compare all three data sets with the source commit.

The [independent monitor](.github/workflows/live-status.yml) runs twice an hour. It checks the site, schedule, gateway, collector timestamp and individual measurements. A stopped collector, a complete loss of fresh readings or loss of both DELTA Pro 3 signals fails the job after a retry. Its charge and watt pair are checked independently, even when other devices respond. Missing PowerOcean charge or RIVER 2 power produces a separate warning while other stations remain available. Alert delivery depends on GitHub Actions notification settings.

- The application provides information, not an official electricity supply guarantee.
- Observed supply is inferred from telemetry. Missing measurements may be displayed as clearly documented estimates; raw observations and confirmed statistics remain separate.
- Matching outage groups do not prove that two addresses have identical actual outages.
- Schedule and telemetry freshness depend on external providers and scheduled jobs. No hard real-time SLA is promised.
- The PWA caches its application shell; current outage data is requested from the network.

See [Security](SECURITY.md), [Contributing](CONTRIBUTING.md) and [operational history](docs/PROJECT-HISTORY.md).

## Українською

**Наше Світло** допомагає відстежувати графіки відключень, стан резервного живлення та історію електропостачання в одному інтерфейсі. Сайт зіставляє незалежні джерела, показує попередні графіки та відокремлює прогноз від спостережень.

[Відкрити застосунок](https://epicman1997.github.io/nashe-svitlo/). На iPhone у Safari оберіть «Поділитися» → «На початковий екран». На Android скористайтеся пунктом встановлення застосунку в браузері, якщо він доступний.

Проєкт незалежний від ДТЕК та EcoFlow. Детальні інструкції з підтримки й розвитку зібрано в [документації](docs/README.md).
