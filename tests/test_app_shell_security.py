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

    def test_actual_app_has_four_hashed_inline_scripts(self):
        raw = (Path(__file__).resolve().parents[1] / "site" / "index.html").read_text(encoding="utf-8")
        output = harden_html(raw)
        inline = re.findall(r"<script>(.*?)</script>", output, re.S)
        for name in ("help.js", "dashboard.js", "language.js"):
            self.assertIn(f'src="./{name}"', raw)
            self.assertNotIn(f'src="./{name}"', output)
            self.assertIn((Path(__file__).resolve().parents[1] / "site" / name).read_text(), inline)
        self.assertEqual(harden_html(output), output)
        self.assertEqual(len(inline), 4)
        expected = [base64.b64encode(hashlib.sha256(body.encode()).digest()).decode() for body in inline]
        self.assertEqual(re.findall(r"'sha256-([^']+)'", output), expected)
        self.assertIn('name="referrer" content="no-referrer"', output)


class StylesheetBuildTests(unittest.TestCase):
    def test_only_standalone_comment_lines_are_removed(self):
        from harden_app_shell import published_css
        keep = '/*! License */\n.a/**/.b { content: "/* visible */" }\n/* one */ .c {} /* two */'
        css = '  /* source note */\n' + keep
        self.assertEqual(published_css(css), '\n' + keep)
        self.assertEqual(published_css(published_css(css)), published_css(css))

    def test_escaped_newline_disables_filter(self):
        from harden_app_shell import published_css
        css = '.a { content: "abc' + chr(92) + '\n/* literal */\n" }'
        self.assertEqual(published_css(css), css)

    def test_station_css_gets_smaller_without_changing_line_numbers(self):
        from harden_app_shell import published_css
        css = (Path(__file__).resolve().parents[1] / 'site/ecoflow.css').read_text()
        built = published_css(css)
        self.assertLess(len(built), len(css))
        self.assertEqual(built.count('\n'), css.count('\n'))
