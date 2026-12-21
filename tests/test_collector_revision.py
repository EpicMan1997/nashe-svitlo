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

    def test_restore_uses_upload_format_without_writes_or_private_logs(self):
        from contextlib import redirect_stdout
        from io import StringIO
        import os
        from unittest.mock import patch
        from collector_revision import restore_drill
        with patch.dict(os.environ, CF_ACCOUNT="test", CF_TOKEN="test"):
            import inspect_po_dec11 as cf
        modules = {"secret.mjs": ("application/javascript", b"import './dep.js';\r\n"),
                   "dep.js": ("application/javascript+module", b"export const test = 1;\n"),
                   "data.bin": ("application/octet-stream", bytes(range(256))),
                   "secret.map": ("application/source-map", b"omitted")}
        log = StringIO()
        with patch.object(cf.opener, "open", side_effect=AssertionError) as network, redirect_stdout(log):
            name, restored = restore_drill(cf, "secret.mjs", modules)
            network.assert_not_called()
        self.assertEqual(log.getvalue(), "PRIVATE_RESTORE verified\n")
        self.assertEqual(name, "secret.mjs")
        self.assertNotIn("secret.map", restored)
        self.assertEqual(restored["data.bin"], modules["data.bin"])
        typ, body = cf.encode_content(name, modules)
        for bad in (body[:-60], body.replace(b"test = 1", b"test = 2"),
                    body.replace(b'"main_module": "secret.mjs"', b'"main_module": "dep.js"')):
            with patch.object(cf, "encode_content", return_value=(typ, bad)):
                with self.assertRaisesRegex(RuntimeError, "^collector_restore_mismatch$"):
                    restore_drill(cf, name, modules)
