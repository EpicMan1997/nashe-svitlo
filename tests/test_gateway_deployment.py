import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
# Import the deployment module without real credentials. All API calls are mocked.
with patch.dict(os.environ, {"CF_ACCOUNT": "test", "CF_TOKEN": "test"}):
    import deploy_po_evidence as deploy

FIRST = "11111111-1111-4111-8111-111111111111"
SECOND = "22222222-2222-4222-8222-222222222222"


class GatewayDeploymentTests(unittest.TestCase):
    def test_active_version_not_latest_uploaded_version(self):
        def api(path):
            if path == "/deployments":
                return {"deployments": [{"versions": [{"version_id": FIRST, "percentage": 100}]}]}
            return {"items": [{"id": SECOND}, {"id": FIRST}]}
        with patch.object(deploy, "api", side_effect=api):
            self.assertEqual(deploy.active_version(), FIRST)
            self.assertEqual(deploy.latest_version(), SECOND)

    def test_split_deployment_is_not_overwritten(self):
        response = {"deployments": [{"versions": [
            {"version_id": FIRST, "percentage": 90},
            {"version_id": SECOND, "percentage": 10},
        ]}]}
        with patch.object(deploy, "api", return_value=response):
            with self.assertRaisesRegex(RuntimeError, "unexpected_split_deployment"):
                deploy.active_version()

    def test_activation_requests_immediate_update_for_verified_version(self):
        with patch.object(deploy, "api") as api:
            deploy.activate(SECOND)
            api.assert_called_once_with("/deployments", {
                "strategy": "percentage",
                "versions": [{"version_id": SECOND, "percentage": 100}],
                "code_update_strategy": {"mode": "immediate"},
            })

    def test_read_only_verification_does_not_upload_or_activate(self):
        with patch.object(deploy, "health", return_value={"version": 21, "status": "ok", "healthy": True, "devices": 8}), \
             patch.object(deploy, "active_version", return_value=FIRST), \
             patch.object(deploy, "latest_version", return_value=FIRST), \
             patch.object(deploy, "bindings", return_value=[("TELEMETRY", "durable_object_namespace")]), \
             patch.object(deploy, "schedules", return_value=["* * * * *"]), \
             patch.object(deploy, "put") as put, patch.object(deploy, "activate") as activate:
            deploy.verify_current(21)
            put.assert_not_called()
            activate.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, "live_gateway_version_or_health_mismatch"):
                deploy.verify_current(22)

    def test_upload_verification_waits_for_content_consistency(self):
        original={"worker.mjs": ("application/javascript+module", b"old")}
        updated={"worker.mjs": ("application/javascript+module", b"new")}
        with patch.object(deploy, "latest_version", side_effect=[FIRST, SECOND, SECOND]), \
             patch.object(deploy, "download", side_effect=[("worker.mjs", original), ("worker.mjs", updated)]), \
             patch.object(deploy.time, "sleep"):
            self.assertEqual(deploy.await_uploaded_content(FIRST, updated, 3), SECOND)

    def test_invalid_version_never_activates(self):
        with patch.object(deploy, "api") as api:
            with self.assertRaisesRegex(RuntimeError, "invalid_version_identifier"):
                deploy.activate("not-a-version")
            api.assert_not_called()


if __name__ == "__main__":
    unittest.main()
