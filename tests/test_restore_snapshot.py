import hashlib
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
from restore_snapshot import restore


class RestoreTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.target = Path(tmp.name)/"verified"
        self.zip = Path(tmp.name)/"test.zip"
        self.data = dict(state=dict(days={},locations={},logs=[]),
                         actual_history=dict(version=1,locations={}),
                         season=dict(daily_plans={},seasons={}))

    def pack(self, broken=False, extra=False):
        body = json.dumps(dict(version=1,source="f"*40,data=self.data)).encode()
        with zipfile.ZipFile(self.zip,"w") as z:
            z.writestr("snapshot.json",body)
            z.writestr("SHA256SUMS",hashlib.sha256(b"wrong" if broken else body).hexdigest()+"  snapshot.json\n")
            if extra:
                z.writestr("../outside","ignored")

    def test_roundtrip_refuses_overwrite(self):
        self.pack()
        self.assertEqual(restore(self.zip,self.target),"f"*40)
        for key, value in self.data.items():
            self.assertEqual(json.loads((self.target/"state"/(key+".json")).read_text()),value)
        with self.assertRaises(FileExistsError):
            restore(self.zip,self.target)

    def test_checksum_members_and_completeness(self):
        for options in ({"broken":True},{"extra":True},{}):
            if not options:
                del self.data["season"]
            self.pack(**options)
            with self.assertRaises(ValueError):
                restore(self.zip,self.target)
            self.assertFalse(self.target.exists())

    def test_different_reference_leaves_no_partial_output(self):
        self.pack()
        ref = self.target.parent
        for key in self.data:
            (ref/(key+".json")).write_text("{}")
        with self.assertRaisesRegex(ValueError,"Source differs"):
            restore(self.zip,self.target,ref)
        self.assertFalse(self.target.exists())
