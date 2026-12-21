import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
from collector_router_window import ANCHOR, MARKER, VERSION, REPLACEMENT, patch, test_policy


class RouterWindowTest(unittest.TestCase):
    def test_only_early_exit_and_revision_change(self):
        source = ("const deadline=normalDeadline+45000,next=readerFor(reader,deadline);\n"
                  + ANCHOR + "\n" + MARKER + "\nconst TTL_MS=240000;")
        self.assertEqual(patch(source), source.replace(ANCHOR, REPLACEMENT).replace(MARKER, VERSION))
        self.assertIn("results['dacha:d2']", REPLACEMENT)
        self.assertIn("completeRiver", REPLACEMENT)
        self.assertIn("TTL_MS=240000", patch(source))
        for bad in (source.replace(ANCHOR, ""), source+ANCHOR, source.replace("45000", "60000")):
            with self.assertRaisesRegex(RuntimeError, "anchor"):
                patch(bad)

    def test_policy(self):
        test_policy()
