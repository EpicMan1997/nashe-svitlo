from unittest.mock import call, patch
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1]/"scripts"/"persist_state.py"


class ConcurrentStateTests(unittest.TestCase):
    def test_final_transplant_is_tried_once_then_recovered_if_needed(self):
        sys.path.insert(0, str(SCRIPT.parent))
        try:
            import persist_state as state
        finally:
            sys.path.pop(0)
        for succeeds in (True, False):
            with self.subTest(succeeds=succeeds), patch.object(state.time, "sleep"), \
                    patch.object(state, "git", side_effect=["new", "base", "state/state.json"] +
                                 ["", "remote"] * 3), \
                    patch.object(state, "transplant", side_effect=["a", "b", "c"]), \
                    patch.object(state, "push", side_effect=[False] * 3 + [succeeds, True]) as push:
                self.assertEqual(state.main(), int(not succeeds))
                expected = [call(candidate, "main") for candidate in ("new", "a", "b", "c")]
                if not succeeds:
                    expected.append(call("new", "archive-recovery/new"))
                self.assertEqual(push.call_args_list, expected)

    def test_parallel_updates(self):
        for kind in ("code", "identical", "conflict", "different_state"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                def git(*args):
                    return subprocess.check_output(["git", *args],cwd=root,text=True,stderr=subprocess.PIPE).strip()
                git("init","-b","main")
                git("config","user.name","Test")
                git("config","user.email","test@example.invalid")
                git("init","--bare","remote.git")
                git("remote","add","origin","remote.git")
                (root/"state").mkdir()
                path=root/"state/state.json"
                path.write_text("old")
                git("add","state")
                git("commit","-m","base")
                git("switch","-c","other")
                other=root/{"code":"app.js","different_state":"state/season.json"}.get(kind,"state/state.json")
                other.write_text("new" if kind=="identical" else "parallel")
                git("add",str(other))
                git("commit","-m","concurrent")
                git("push","origin","HEAD:main")
                git("switch","main")
                path.write_text("new")
                git("commit","-am","generated")
                run=subprocess.run([sys.executable,str(SCRIPT)],cwd=root,capture_output=True,text=True)
                self.assertEqual(run.returncode, int(kind=="conflict"),run.stderr)
                def remote(ref,p):
                    return git("--git-dir=remote.git","show",ref+":"+str(p.relative_to(root)))
                self.assertEqual(remote("main",other),"new" if kind=="identical" else "parallel")
                ref="archive-recovery/"+git("rev-parse","HEAD") if kind=="conflict" else "main"
                self.assertEqual(remote(ref,path),"new")
