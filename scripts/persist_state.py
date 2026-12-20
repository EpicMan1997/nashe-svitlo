"""Publish generated state without replacing a concurrent update to main."""
import os
import subprocess
import tempfile
import time
import refresh_checkpoints


def git(*args, env=None, check=True):
    return subprocess.run(["git", *args], check=check, env=env,
                          stdout=subprocess.PIPE, text=True).stdout.strip()


def push(commit, branch):
    return subprocess.run(["git", "push", "origin", f"{commit}:refs/heads/{branch}"]).returncode == 0


def transplant(base, generated, remote, paths):
    # Only transplant state blobs whose original versions are still current.
    # Never check out or execute code from a concurrent commit.
    with tempfile.TemporaryDirectory() as folder:
        env = dict(os.environ, GIT_INDEX_FILE=os.path.join(folder, "index"))
        git("read-tree", remote, env=env)
        changed = False
        for path in paths:
            def entry(rev):
                return git("ls-tree", rev, "--", path)
            previous, candidate, latest = map(entry, (base, generated, remote))
            if latest == candidate:
                continue
            if latest != previous or not candidate.startswith("100644 blob "):
                return None
            blob = candidate.split()[2]
            git("update-index", "--add", "--cacheinfo", "100644", blob, path, env=env)
            changed = True
        if not changed:
            return remote
        return git("commit-tree", git("write-tree", env=env), "-p", remote,
                   "-m", "chore(data): persist state after concurrent update")


def main():
    generated = git("rev-parse", "HEAD")
    base = git("rev-parse", "HEAD^")
    paths = git("diff", "--name-only", base, generated).splitlines()
    allowed = {"state/"+n+".json" for n in ("state","season","actual_history",
                                             "workflow_health","ecoflow_compatibility")}
    if not paths or not set(paths) <= allowed:
        raise ValueError("unexpected generated commit")
    if refresh_checkpoints.save(base, generated, paths):
        return 0
    candidate = generated
    for attempt in range(3):
        if push(candidate, "main"):
            return 0
        time.sleep(attempt + 1)
        try:
            git("fetch", "--no-tags", "--depth=1", "origin", "refs/heads/main")
            remote = git("rev-parse", "FETCH_HEAD")
            candidate = transplant(base, generated, remote, paths)
            if candidate == remote:
                return 0
            if candidate is None:
                break
        except subprocess.CalledProcessError:
            candidate = generated
    else:
        # The last fetch can produce a safe transplant that has never been pushed.
        # One final fast-forward attempt, then preserve the original for recovery.
        if candidate != generated and push(candidate, "main"):
            return 0
    branch = "archive-recovery/" + generated
    if push(generated, branch):
        print(f"::error::Generated state preserved on {branch}. Reconcile with main.")
    else:
        print("::error::Cannot push state. Retrieve the recovery artifact from this run.")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
