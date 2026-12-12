import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
from collector_revision import inspect_active, revision, verify


class CollectorTest(unittest.TestCase):
    def test_source_maps_and_order_ignored_but_not_module_changes(self):
        module = ("application/javascript+module", b"private-test-data")
        pair = {"primary": module, "dependency": module}
        pin = revision("primary", pair)
        self.assertNotIn("private-test-data", json.dumps(pin))
        self.assertNotIn("primary", json.dumps(pin))
        other = dict(reversed(list(pair.items())))
        other["extra"] = ("application/source-map", b"not executable")
        self.assertEqual(pin, revision("primary", other))
        self.assertNotEqual(pin, revision("dependency", pair))
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp)/"lock"
            with self.assertRaisesRegex(RuntimeError, "missing_collector_lock"):
                verify(pin, lock)
            lock.write_text(json.dumps(pin))
            self.assertEqual(verify(pin, lock), "verified")
            other["dependency"] = (module[0], b"changed")
            with self.assertRaisesRegex(RuntimeError, "unreviewed"):
                verify(revision("primary", other), lock)

    def test_race_has_no_validated_digest(self):
        dep, cf = Mock(), Mock()
        dep.active_version.side_effect = ["a", "b"]
        dep.latest_version.return_value = "a"
        cf.download.return_value = ("main", {})
        with self.assertRaisesRegex(RuntimeError, "during_read"):
            inspect_active(cf, dep)
