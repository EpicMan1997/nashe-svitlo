# Contributing

## Development

Use Python 3.12 and a modern Node.js release with the built-in test runner. Install pinned Python dependencies in a virtual environment. Serve the static site locally as described in the [README](README.md).

Make focused changes, preserve existing data formats, and add regression tests for new behavior. Do not copy production credentials or private device details into fixtures.

## Code conventions

Use the repository [EditorConfig](.editorconfig) for new code. Avoid unrelated formatting changes in existing files. The [pull request template](.github/pull_request_template.md) covers testing, release dependencies and recovery.

- Match the surrounding style. Keep data collection in Python, gateway logic in the Worker and rendering in the static client.
- Keep missing readings distinct from zero. Preserve measurement times across retries and cached responses. Cover stale and partial payloads in tests.
- Keep startup independent of live telemetry. Use deferred scripts for optional features and respect reduced motion for interface transitions.
- For a client release, update the changelog and version manifest. Keep asset URLs and the service worker cache version in sync. Verify both fresh and cached launches.

## Required checks

```bash
python -m pip check
python -m unittest discover -s tests -v
node --check site/ecoflow.js
node --check site/ecoflow-live.js
node --test tests/*.test.cjs cloudflare/ecoflow/worker.test.mjs
```

The automated preflight runs without deployment credentials. The production pipeline separately validates generated data and verifies published files.

## Browser checks

Follow the [mobile benchmark guide](docs/PERFORMANCE.md) for the local Chrome setup. For WebKit, install the browser with `python -m playwright install webkit` and run `python scripts/mobile_webkit.py`. Native installation and background behavior still require an iPhone.

## Releases

- Use clear commit messages describing the change.
- Keep documentation current and preserve historical engineering decisions in [docs/PROJECT-HISTORY.md](docs/PROJECT-HISTORY.md).
- Update the service worker cache and all frontend asset version references together when changing the PWA shell.
- Do not modify machine-generated archive files manually unless a documented, bounded recovery is required.
- Report publication as successful only after the actual deployment and live verification succeed. For gateway changes, confirm the live inference version as well.

See [AGENTS.md](AGENTS.md) for the full release policy.
