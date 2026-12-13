import base64
import hashlib
import re
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from harden_app_shell import harden_html

class AppShellSecurityTests(unittest.TestCase):
    def test_hash_policy_is_idempotent_and_disallows_inline_injection(self):
        raw = '<meta charset="utf-8"><script>alert(1)</script><script src="app.js"></script>'
        output = harden_html(raw)
        self.assertIn("script-src 'self' 'sha256-", output)
        self.assertNotIn("script-src 'self' 'unsafe-inline'", output)
        self.assertNotIn("'unsafe-eval'", output)
        self.assertIn("base-uri 'none'", output)
        self.assertIn("object-src 'none'", output)
        self.assertEqual(harden_html(output), output)
        self.assertNotEqual(output, harden_html(raw.replace("alert(1)", "alert(2)")))

    def test_actual_app_has_three_hashed_inline_scripts(self):
        raw = (Path(__file__).resolve().parents[1] / "site" / "index.html").read_text(encoding="utf-8")
        output = harden_html(raw)
        inline = re.findall(r"<script>(.*?)</script>", raw, re.S)
        self.assertEqual(len(inline), 3)
        expected = [base64.b64encode(hashlib.sha256(body.encode()).digest()).decode() for body in inline]
        self.assertEqual(re.findall(r"'sha256-([^']+)'", output), expected)
        self.assertIn('name="referrer" content="no-referrer"', output)
