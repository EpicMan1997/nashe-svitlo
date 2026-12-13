from pathlib import Path
import unittest


class StartupTests(unittest.TestCase):
    def test_station_scripts_are_early_deferred_and_unique(self):
        page = (Path(__file__).resolve().parents[1] / "site/index.html").read_text()
        head = page.split("<style>", 1)[0]
        for name in ("ecoflow-live.js", "ecoflow.js"):
            self.assertEqual(page.count(f'src="./{name}?'), 1)
            self.assertRegex(head, rf'<script src="./{name}\?v=\d+" defer></script>')
        self.assertLess(head.index("ecoflow-live.js"), head.index("ecoflow.js"))
