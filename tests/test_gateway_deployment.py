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

    def test_invalid_version_never_activates(self):
        with patch.object(deploy, "api") as api:
            with self.assertRaisesRegex(RuntimeError, "invalid_version_identifier"):
                deploy.activate("not-a-version")
            api.assert_not_called()


if __name__ == "__main__":
    unittest.main()
