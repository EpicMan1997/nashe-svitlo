"""Keep the public entry points navigable after documentation and code moves."""
import re
import unittest
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]


class ProjectLinks(unittest.TestCase):
    def test_public_documentation_points_to_existing_files(self):
        for name in ("README.md", "CONTRIBUTING.md", "docs/README.md", "docs/RELIABILITY.md", "AGENTS.md",
                     "docs/PERFORMANCE.md", "docs/TELEMETRY.md", "docs/ARCHITECTURE.md", "CHANGELOG.md"):
            doc = ROOT / name
            content = doc.read_text(encoding="utf-8")
            links = re.findall(r'\]\(([^)\s]+)\)|<img\s+src="([^"]+)"', content)
            for markdown, image in links:
                url = urlsplit(markdown or image)
                if url.scheme or url.netloc or not url.path:
                    continue
                with self.subTest(document=name, target=url.path):
                    target = (doc.parent / unquote(url.path)).resolve()
                    self.assertTrue(target.is_relative_to(ROOT) and target.exists(), url.path)
