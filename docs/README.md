# Documentation

Try the [interactive case study](https://epicman1997.github.io/nashe-svitlo/case-study/) with synthetic data. For technical details, start with the [project overview](../README.md) and [architecture](ARCHITECTURE.md).

## Development and operations

| Document | Scope |
| --- | --- |
| [Architecture](ARCHITECTURE.md) | Components, data flow, reliability and release boundaries |
| [Mobile performance](PERFORMANCE.md) | Reproducible cold and repeat startup measurements |
| [Changelog](../CHANGELOG.md) | User-facing releases and version history |
| [Reliability priorities](RELIABILITY.md) | Current work, closure evidence and outstanding checks |
| [Engineering history](PROGRESS.md) | Previous audits and release notes |
| [Recovery](RESTORE.md) | Backup verification and restore procedure |
| [Contributing](../CONTRIBUTING.md) | Local development and quality gates |
| [Release instructions](../AGENTS.md) | Required verification before reporting completion |
| [Reliable updates](RELIABLE-UPDATES.md) | Scheduler and operational recovery |
| [Security policy](../SECURITY.md) | Reporting and public/private data boundaries |
| [Security hardening](SECURITY-HARDENING.md) | Previous security changes and limitations |
| [Edge-case audit](EDGE-CASE-AUDIT.md) | Regression scenarios |

## EcoFlow integration

- [Current data flow, freshness rules and diagnostics](TELEMETRY.md)
- [Gateway implementation and deployment](../cloudflare/ecoflow/README.md)
- [Collector verification](../cloudflare/COLLECTOR.md)
- [Historical telemetry engineering notes](ECOFLOW-LIVE.md)
- [Original integration plan](ECOFLOW-COMPLETE-INTEGRATION.md)
- [API field inventory](ECOFLOW-API-FIELD-INVENTORY.md)

## Engineering history

[Project history](PROJECT-HISTORY.md) retains the previous README, including version-specific changes, incidents, experiments and past decisions. Some details are historical rather than current operating instructions.

## Browser and security audit

Run the [Browser and security audit](https://github.com/EpicMan1997/nashe-svitlo/actions/workflows/browser-security-audit.yml) after publishing changes, or manually. It uses no production secrets. See [security hardening](SECURITY-HARDENING.md) for scope and limitations.
