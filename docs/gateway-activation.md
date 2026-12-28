# Gateway activation

A healthy schema version can describe several different builds. Deployment checks require the exact Cloudflare version to be active, the expected inference schema and a nonempty device list. A degraded response still indicates partial telemetry coverage.

After 12 five-second checks with the original deployment unchanged, the publisher can repeat activation once. It first checks the deployment ID, latest upload, bundled content, bindings and cron schedule. A new deployment, even one pointing back to the old version, blocks the retry. Six final checks allow propagation before failure. The existing rollback guards remain in effect.

For a failed release, compare its gateway files with current main before rerunning the failed job. Never replay a superseded gateway. The local agent checks the original push run again on its next cycle. Verify both GATEWAY_ACTIVE (or GATEWAY_ALREADY_ACTIVE) and the Pages verification step.
