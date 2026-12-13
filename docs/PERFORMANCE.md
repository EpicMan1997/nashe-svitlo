# Mobile startup

The first useful milestone is a visible schedule status. It answers whether an outage is **scheduled** now. Actual supply and battery readings arrive independently.

## Results

Medians of seven runs per version on the same host, Chromium 138 at 390 × 844 CSS pixels. Times start at navigation and end at the first DOM update containing the expected status. They exclude display compositing. These are synthetic measurements, not production percentiles or iPhone timings.

| Metric | 1.2.13 | 1.2.14 |
| --- | ---: | ---: |
| First visit, schedule request starts | 316 ms | 130 ms |
| First visit, status in DOM | 447 ms | 325 ms |
| Repeat visit, status in DOM | 417 ms | 270 ms |
| Repeat visit, last CSS or JS response | 276 ms | 151 ms |
| Repeat visit, server requests for station CSS and JS | 3 | 0 |
| Schedule requests per visit | 1 | 1 |

The first schedule request now overlaps HTML transfer. A controlled second visit reuses only the installed version of station assets. The service worker fetches HTML from the network and keeps a complete offline shell until its replacement installs. This avoids mixing releases if a connection fails during an upgrade. Schedules and readings stay out of Cache Storage.

## Reproduce

Use Python 3.12 and Chrome or Chromium on PATH. Run from the repository root in a virtual environment.

```bash
python -m pip install playwright==1.56.0
python scripts/startup_audit.py --runs 7
python scripts/offline_audit.py
```

For a comparison, point the current harness at a separate checkout with `--site ../baseline/site`. The baseline must support the location menu and reduced motion introduced in 1.2.13.

The loopback server waits 120 ms before each HTML, schedule or station asset response. It writes HTML in 32 KiB chunks 25 ms apart. Each pair uses a new browser context, synthetic schedules, disabled live telemetry and a real service worker. The second navigation follows worker activation. The harness counts server requests separately from browser resource entries.

CI checks one schedule request, three station assets, no repeat asset GETs, menu interaction and reduced motion. Absolute timings vary by host, so the suite does not enforce a millisecond threshold. The offline audit separately verifies recovery and the absence of cached schedules.
