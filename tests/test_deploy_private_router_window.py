import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
import deploy_private_router_window as deploy
from collector_revision import revision


class PinnedRouterDeploymentTest(unittest.TestCase):
    def setUp(self):
        self.before = {"main.mjs": ("application/javascript+module", b"before")}
        self.after = {"main.mjs": ("application/javascript+module", b"after")}
        self.cf = Mock()
        self.cf.download.return_value = ("main.mjs", self.before)
        self.dep = Mock()
        self.dep.active_version.return_value = self.dep.latest_version.return_value = "old"
        self.dep.bindings.return_value = [("PRIVATE_SNAPSHOT_DO", "durable_object_namespace")]
        self.dep.schedules.return_value = ["*/2 * * * *"]
        self.dep.await_uploaded_content.return_value = "new"
        self.candidate = Mock(return_value=self.after)
        self.configure = Mock()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.lock, self.manifest = root/"lock.json", root/"manifest.json"
        self.target = revision("main.mjs", self.after)
        self.old = revision("main.mjs", self.before)
        self.lock.write_text(json.dumps(self.target))
        self.manifest.write_text(json.dumps({"previous":self.old,"target":self.target}))

    def execute(self, healthy=(True, False)):
        with patch.dict(sys.modules, {
            "inspect_po_dec11":self.cf, "deploy_po_evidence":self.dep,
            "collector_router_window":Mock(candidate_v2=self.candidate),
            "repair_private_soc_clock":Mock(configure=self.configure),
        }), patch.object(deploy,"LOCK",self.lock), patch.object(deploy,"MANIFEST",self.manifest), \
                patch("collector_revision.restore_drill",side_effect=lambda _,n,m:(n,m)), \
                patch.object(deploy,"health",return_value=healthy):
            deploy.main()

    def test_wrong_candidate_never_uploads(self):
        self.candidate.return_value=self.before
        with self.assertRaisesRegex(RuntimeError,"candidate_digest_mismatch"):
            self.execute()
        self.cf.put.assert_not_called()

    def test_already_active_no_upload(self):
        self.cf.download.return_value=("main.mjs",self.after)
        self.execute((True,True))
        self.cf.put.assert_not_called()
        self.candidate.assert_not_called()

    def test_race_never_uploads(self):
        self.dep.active_version.side_effect=["old","different"]
        with self.assertRaisesRegex(RuntimeError,"concurrent_private_deployment"):
            self.execute()
        self.cf.put.assert_not_called()

    def test_verified_content_activation(self):
        def put(_, modules):
            self.assertEqual(modules,self.after)
            self.cf.download.return_value=("main.mjs",self.after)
            self.dep.active_version.return_value=self.dep.latest_version.return_value="new"
        self.cf.put.side_effect=put
        self.execute((True,True))
        self.cf.put.assert_called_once()
        self.dep.activate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
