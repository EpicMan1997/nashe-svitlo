import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import refresh_checkpoints as cp
sys.path.pop(0)


def health(clock):
    return dict.fromkeys(cp.STEPS, "success") | {
        "run_id": "123", "run_attempt": "1", "checked_at": f"2026-12-20T{clock}:00+02:00"}


def state(clock):
    return {"days": [{"source_reports": {"provider": {
        "checked_at": health(clock)["checked_at"], "status": "ok"}}}]}


class CheckpointTests(unittest.TestCase):
    def test_keep_important_changes(self):
        for a, b in [("12:00", "13:00"), ("12:00", "11:59"), ("23:59", "00:00")]:
            end = health(b)
            if b == "00:00":
                end["checked_at"] = end["checked_at"].replace("12-20", "12-21")
            self.assertFalse(cp.eligible(health(a), end, {}, {}))
        failed = health("12:10") | {"deployment": "failure"}
        self.assertFalse(cp.eligible(health("12:00"), failed, {}, {}))
        self.assertFalse(cp.eligible(failed, health("12:15"), {}, {}))
        self.assertFalse(cp.clocks_only(state("12:10"), state("12:00")))
        self.assertFalse(cp.clocks_only({"checked_at": 1}, {"checked_at": 2}))
        self.assertFalse(cp.clocks_only({"status": 1}, {"status": True}))
        self.assertFalse(cp.save("base", "new", [cp.HEALTH, "state/actual_history.json"]))

    def test_two_refreshes_and_recovery(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {
                "GITHUB_WORKFLOW_REF": "owner/repo/.github/workflows/refresh.yml@refs/heads/main"}):
            self.addCleanup(os.chdir, os.getcwd())
            os.chdir(temp)
            git = cp.git
            git("init", "-b", "main")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.invalid")
            git("init", "--bare", "remote.git")
            git("remote", "add", "origin", "remote.git")
            Path("state").mkdir()

            def record(clock, extra=None):
                Path(cp.STATE).write_text(json.dumps(state(clock) | (extra or {})))
                Path(cp.HEALTH).write_text(json.dumps(health(clock)))
                git("add", "state")
                git("commit", "-m", "test")
                return git("rev-parse", "HEAD")

            base = record("12:00")
            git("push", "origin", "main")
            for clock in ("12:10", "12:20"):
                generated = record(clock)
                self.assertTrue(cp.save(base, generated, [cp.STATE, cp.HEALTH]))
                git("switch", "--detach", base)
                self.assertEqual(cp.restore(state("12:00")), state(clock))
                self.assertEqual(git("--git-dir=remote.git", "rev-parse", "main"), base)
                self.assertEqual(git("ls-tree", "--name-only", cp.latest()).splitlines(),
                                 ["state.json", "workflow_health.json"])
            changed = record("12:30", {"outages": []})
            self.assertFalse(cp.save(base, changed, [cp.STATE, cp.HEALTH]))
            self.assertEqual(cp.restore(state("12:00")), state("12:00"))
            git("remote", "remove", "origin")
            self.assertFalse(cp.save(base, generated, [cp.STATE, cp.HEALTH]))
