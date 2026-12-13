import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_live_release import ASSETS, validate_base, verify_once


class LiveReleaseVerificationTests(unittest.TestCase):
    def test_base_requires_https_and_no_credentials(self):
        self.assertEqual(validate_base("https://example.com/app"), "https://example.com/app/")
        for bad in ("http://example.com", "https://a:b@example.com", "https://example.com/?x=1", ""):
            with self.assertRaises(ValueError):
                validate_base(bad)

    def test_full_build_is_verified_and_mismatch_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ASSETS:
                (root / name).parent.mkdir(exist_ok=True)
                (root / name).write_bytes(name.encode())
            (root / "ecoflow-snapshot.json").write_bytes(b"snapshot")
            def fetch(url):
                return (root / urlsplit(url).path.lstrip("/")).read_bytes()
            self.assertEqual(verify_once("https://example.com/", root, "test", fetch), [])
            def mismatch(url):
                return b"old" if "/ecoflow.js?" in url else fetch(url)
            self.assertEqual(verify_once("https://example.com/", root, "test", mismatch), ["ecoflow.js"])
            def unavailable(url):
                if "/data.json?" in url:
                    raise OSError("offline")
                return fetch(url)
            self.assertEqual(verify_once("https://example.com/", root, "test", unavailable), ["data.json"])
            (root / "sw.js").unlink()
            self.assertIn("sw.js", verify_once("https://example.com/", root, "test", fetch))


if __name__ == "__main__":
    unittest.main()
