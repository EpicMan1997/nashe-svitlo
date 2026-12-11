# Security policy

## Reporting a vulnerability

Please contact the repository maintainer privately or use GitHub's private vulnerability reporting if it is enabled. Do not publish credentials, device identifiers, private addresses or raw household telemetry in a public issue.

## Public and private boundaries

This is a public repository and a publicly accessible application. Published schedule and energy observations should be treated as public data. Use location aliases, minimize published fields, and do not assume that CORS is authentication.

Production secrets belong in GitHub Actions or Cloudflare secret storage, never in the browser, source code, fixtures, logs or screenshots. Do not upload local environment files, private keys or raw collector exports.

## Maintenance

Dependencies and actions are version-pinned; pins are not proof that dependencies are free of known vulnerabilities. Run regression tests and review dependency changes deliberately. See [security hardening notes](docs/SECURITY-HARDENING.md).

If credentials are accidentally committed, revoke and rotate them first; deleting the latest file alone does not remove a secret from Git history.
