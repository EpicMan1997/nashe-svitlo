# Security policy

## Reporting a vulnerability

Please contact the repository maintainer privately or use GitHub's private vulnerability reporting if it is enabled. Do not publish credentials, device identifiers, private addresses or raw household telemetry in a public issue.

## Public and private boundaries

This is a public repository and a publicly accessible application. Published schedule and energy observations should be treated as public data. Use location aliases, minimize published fields, and do not assume that CORS is authentication.

Production secrets belong in GitHub Actions or Cloudflare secret storage, never in the browser, source code, fixtures, logs or screenshots. Do not upload local environment files, private keys or raw collector exports.

## Maintenance

Dependencies and actions are version-pinned; pins are not proof that dependencies are free of known vulnerabilities. Run regression tests and review dependency changes deliberately. See [security hardening notes](docs/SECURITY-HARDENING.md).

If credentials are accidentally committed, revoke and rotate them first; deleting the latest file alone does not remove a secret from Git history.

## Privacy review, 12 December 2026

This service publishes schedules, device observations and inferred supply history. Treat location aliases, time series and device combinations as potentially identifying. A public plan can be combined with observations to infer routines. The scheduled snapshot and generated season data are public assets. Historical observations in public Git commits may outlive the site's display window.

The gateway restricts browser origins for reads. This does not authenticate a viewer. Generator changes require a separate authorization check. Aggregate health metadata is public. The web app retains recent readings in browser storage, which is shared by people using that browser profile. Clearing site data removes that device's copy only.

The release check rejects selected identifier and credential keys in structured data. It cannot establish anonymity or detect arbitrary sensitive text. Keep raw consumption and device histories behind authenticated access if confidentiality is required. Changing access for existing viewers requires a product decision.
