# Mobile startup

The first useful milestone is a visible schedule status. It answers whether an outage is **scheduled** now. Actual supply and battery readings arrive independently.

## Visible status in 1.4.0

On 16 December 2026 we tested the existing 300 ms navigation fallback against a local control with a 3,000 ms timeout. Only the timeout changed in the control. Both used the same application, synthetic schedule and disabled station feed. Medians of five runs per configuration in Chromium 138 at 390 × 844 CSS pixels:

| Navigation | Control | Published policy | Menu response with published policy |
| --- | ---: | ---: | ---: |
| Cold | 400 ms | 394 ms | 7 ms |
| Warm | 313 ms | 305 ms | 7 ms |
| Warm, delayed HTML | 1,595 ms | 474 ms | 5 ms |

The delayed case saved 1,121 ms in this fixture. Small differences on normal loads can reflect host noise. To reproduce the control, copy the site outside the repository, change only the navigation race timer in the copied worker to 3,000 ms and pass that directory via `--site`.

`status_ms` measures the DOM update. `visible_ms` measures the first animation frame where the status has a layout box, passes visibility and opacity checks and the launch screen is gone. `menu_ms` measures click dispatch to the next animation frame with a separate assertion that the menu opens. These timings exclude final compositing and do not measure physical iPhone performance or live telemetry latency.

## Earlier results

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

The loopback server waits 120 ms before each HTML, schedule or station asset response. It writes HTML in 32 KiB chunks 25 ms apart. Each group of three loads uses a new browser context, synthetic schedules, disabled live telemetry and a real service worker. The second navigation follows worker activation. The third delays the document response by 1.4 seconds and changes the synthetic plan from continuous supply to an all-day outage. The test requires the new status on screen and counts schedule requests on the server as well as in the browser. CI checks that the service worker serves the installed shell without the delayed response header, while the schedule and configuration are fetched once per load. The harness counts server requests separately from browser resource entries.

CI checks one schedule request, three station assets, no repeat asset GETs, menu interaction and reduced motion. Absolute timings vary by host, so the suite does not enforce a millisecond threshold. The offline audit separately verifies recovery and the absence of cached schedules.

## Data transfer

Version 1.2.16 removes indentation from generated public JSON. The collector still writes readable state archives. The comparison uses identical objects retrieved on 13 December 2026, encoded as UTF-8 with a final newline. Parsed objects matched after serialization.

| File | Original bytes | Compact bytes | gzip before | gzip after |
| --- | ---: | ---: | ---: | ---: |
| Daily schedules | 168,597 | 82,690 | 7,311 | 4,169 |
| Seasonal history | 259,955 | 114,978 | 20,165 | 14,280 |

The gzip columns use Python compression level 6 for comparison. Actual transfers depend on HTTP compression, validators and new records. Seasonal history loads on demand. It is not part of the default schedule payload.

The release validator prints payload sizes without disclosing readings. The browser also shares one pending statistics request across rapid view changes. The first successful station response can update the UI while the check indicator and optional backup request are still running.

## EcoFlow configuration

In 1.2.20 a visible page starts one low-priority request for local configuration while the HTML streams. Only the validated configuration can start gateway traffic. The early request has an eight-second timeout including body parsing. On failure the normal startup path makes one bounded retry.

Seven-run mobile medians with a 120 ms delay also applied to configuration. Configuration time ends at the browser's responseEnd. Actual station readings depend on the gateway.

| Metric | 1.2.19 | 1.2.20 |
| --- | ---: | ---: |
| First visit, configuration received | 470 ms | 254 ms |
| Repeat visit, configuration received | 384 ms | 262 ms |
| First visit, schedule status in DOM | 341 ms | 333 ms |
| Repeat visit, schedule status in DOM | 265 ms | 276 ms |

The audit checks one configuration request and one schedule request per successful navigation. Small differences in schedule timing are sensitive to the 32 KiB chunk boundary in this simulation.

## Station stylesheet in 1.2.21

The publication step removes standalone CSS comment lines while preserving line numbers. Source documentation stays in Git. Chromium and WebKit compare the serialized CSS rules in their original order before testing the packaged stylesheet.

The file fell from 146,382 to 139,151 bytes. Local gzip compression at level 9 produced 29,219 and 25,529 bytes respectively, a 12.6% reduction. Actual transfer size depends on the server. Five-run Chromium medians for schedule status were 321 to 324 ms cold and 274 to 272 ms warm. These small differences do not demonstrate a startup speedup.

## Reading a day of observations in 1.2.22

The chart now slices UTC day strings at day boundaries. A normal local day takes two UTC date conversions per series instead of 1,440. A missing or malformed day still produces unknown minutes. The regression test compares the minute order across 23, 24 and 25 hours. This improves chart processing after telemetry arrives. The synthetic startup benchmark disables telemetry, so it cannot measure this change.

## Fact graph updates in 1.3.6

The synthetic schedule in `scripts/portfolio.py` has five segments and four boundaries. After the first render, a browser probe dispatched 50 identical `svitlo:actual-flow-update` events synchronously. A child-list observer counted changes on the two graph layers. Version 1.3.5 replaced their contents 100 times. Version 1.3.6 made zero replacements. One Chromium run took 148 ms and 37 ms respectively. The Node regression test enforces the write count and checks that changed intervals, missing telemetry and recovery still repaint. Timing depends on the host.

Five cold and warm samples per build with `python scripts/startup_audit.py --runs 5` at 390 × 844 gave median status times of 366/310 ms before and 381/307 ms after. These samples do not establish a startup speedup. Repeat loads made zero server requests for the three versioned UI assets. Both builds exercised reduced motion.

## First DELTA Pro 3 charge in the page

Version 1.3.7 adds a timed observation to `python scripts/portfolio.py`. The timer starts at navigation and stops when the first DELTA Pro 3 charge appears in the DOM. Five new Chromium contexts at 402 × 820 produced 253, 218, 224, 332 and 249 ms (median 249 ms). This local fixture intercepts the gateway request and supplies a synthetic snapshot. Real network latency, device freshness and the time to finish animation are outside this measurement.

## Coordinated opening in 1.4.1

The deferred transport starts as soon as it can validate the requested configuration. The card renderer can subscribe later and read the first frame from memory. In a mobile Chromium fixture with a 350 ms delay on the card script and a 400 ms delay on the station response, the median reveal moved from 785 to 462 ms across three navigations and three reloads per version. This measures overlap after the document starts executing, with no service worker. It does not predict gateway latency on a phone.

The regular startup audit also runs the synthetic station and schedule together with the real service worker. It verifies one snapshot request per opening, a controlled reload, a late station, and reduced motion. A held response must not block the schedule indefinitely. Once released it must update the charge without a second reveal. These checks use a fixed clock and are separate from the timing medians.

## Conditional stylesheet requests on 17 December 2026

The mobile Chromium test now separates CSS responses carrying a file (200) from
conditional validations (304). Compare the default server with an optional
600-second freshness lifetime on the three versioned assets. GitHub Pages
returned this lifetime for the published stylesheet. The fixture leaves live
data and HTML unchanged.

```sh
python scripts/startup_audit.py --runs 3
python scripts/startup_audit.py --runs 3 --pages-cache
```

| Median of three runs | CSS 200 / 304 on cold start | Cold visible status | Warm visible status | Warm asset requests |
| --- | --- | ---: | ---: | ---: |
| Default local server | 1 / 1 | 374 ms | 294 ms | 0 |
| Modeled Pages cache | 1 / 0 | 354 ms | 303 ms | 0 |

Both configurations transferred the stylesheet once. The extra GET in the
default fixture validated the cached copy during installation. These are two
server configurations of the same app, so timing differences do not establish
a production speedup. The service worker and offline asset list are unchanged.

## Dashboard requests in 1.4.12

A foreground visit lasting 120 seconds, including navigation and excluding the
tick at 120 seconds, makes the following data requests with prompt replies,
no interaction and no reconnects. These are browser requests, not calls from
the collector to upstream providers.

| Resource | Complete primary | Missing official station |
| --- | ---: | ---: |
| Schedule | 8 | 8 |
| Emergency feed | 2 | 2 |
| Configuration | 1 | 1 |
| Gateway | 6 | 6 |
| Scheduled backup | 0 | 6 |
| Season history | 0 | 0 |
| Total | 17 | 23 |

Reproduce the counts with the two-minute cases in
[dashboard tests](../tests/page-runtime-smoke.test.cjs) and
[transport tests](../tests/ecoflow-live.test.cjs), plus the single configuration
request in [startup checks](../scripts/startup_audit.py). Network delay and
backgrounding can reduce these counts. The backup is checked separately when
an official station needs it. With an unchanged ETag, the six checks transfer
one body. A 304 still counts as a request and retains the original sample time.

On 20 December 2026, Pages returned 148,155 bytes of seasonal history
(21,078 gzip) on demand and 984 bytes of backup (355 gzip). Both conditional
GETs with their respective validators and new query timestamps returned 304
with zero body bytes. A changed schedule returned 200. No archive was trimmed.
[History tests](../tests/season-cache.test.cjs) cover sharing a pending
request, loss of a validator and failed updates.
