"""High-confidence credential scan of tracked files and reachable Git blobs.
Reports rule and object ID only; never prints matches or source lines.
"""
import re
import subprocess

RULES = {
    "github_token": rb"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b",
    "aws_access_key": rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    "private_key": rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----",
    "telegram_bot_token": rb"\b[0-9]{8,12}:[A-Za-z0-9_-]{35}\b",
    "openai_project_key": rb"\bsk-proj-[A-Za-z0-9_-]{40,}\b",
}
COMPILED = {k:re.compile(v) for k,v in RULES.items()}

def findings(data):
    if b"\x00" in data[:8192]: return []
    return [name for name, pattern in COMPILED.items() if pattern.search(data)]

def main():
    objects = subprocess.check_output(["git","rev-list","--objects","--all"], text=True)
    ids = list(dict.fromkeys(line.split(" ",1)[0] for line in objects.splitlines()))
    proc = subprocess.Popen(["git","cat-file","--batch"],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
    hits, scanned = 0,0
    try:
        for oid in ids:
            proc.stdin.write((oid+"\n").encode());proc.stdin.flush()
            header=proc.stdout.readline().split()
            if len(header)!=3: continue
            size=int(header[2])
            data=proc.stdout.read(size)
            proc.stdout.read(1)
            if header[1]!=b"blob":continue
            scanned+=1
            for rule in findings(data):
                hits+=1
                print(f"CREDENTIAL_PATTERN rule={rule} object={oid}",flush=True)
    finally:
        proc.stdin.close()
        proc.wait()
    print(f"SECRET_SCAN blobs={scanned} findings={hits}")
    return int(hits>0)
if __name__=="__main__":
    raise SystemExit(main())
