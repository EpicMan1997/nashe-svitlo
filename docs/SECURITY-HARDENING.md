# Security hardening (03.12.2026)

- Signed Python EcoFlow HTTP requests and MQTT certificate requests now reject all redirects. The public outage schedule fetchers retain their existing redirect behavior.
- First-party GitHub Actions are pinned to the exact commit SHAs observed in successful production refresh run 47146375412. The refresh Python dependencies, including transitive dependencies, are pinned to the versions installed in that run. The manual MQTT audit pins paho-mqtt 2.1.0.
- Read-only diagnostic checkouts no longer persist Git credentials. The old one-time DELTA 2 diagnostic remains manually available but no longer auto-runs on workflow maintenance.
- Security preflight runs without secrets or deployment rights. Production refresh retains the current write, Pages, OIDC and artifact-read permissions because its single job publishes Pages and saves history; splitting the job is deferred to avoid changing deployment semantics.
- No Worker, Telegram, frontend, schedule parser, credential or account setting changes. Version pins require deliberate maintenance; they do not imply a dependency vulnerability scan or package hash verification.

## Browser and security review (11.12.26)

- External provider links accept HTTPS only and reject embedded credentials; invalid links use a known provider fallback. Link text is still escaped.
- The production build generates a CSP with exact SHA-256 hashes of inline JavaScript, no unsafe-inline scripts or eval, restricted network origins, disabled objects, base changes and form submission. Inline styles remain required by the current UI. Meta CSP cannot enforce frame-ancestors or replace HTTP security headers.
- Referrer policy is no-referrer. Browser audit uses real Chromium, tests 320/390/768/1440 px widths, location and statistics navigation, console errors, PWA registration, link protocols and overflow.
- The separate audit workflow scans reachable Git blobs for high-confidence credential patterns and runs pip-audit against pinned requirements. Pattern scans do not prove absence of all secrets, and public telemetry is not access-controlled by CORS.
