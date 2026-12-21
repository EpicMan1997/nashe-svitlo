"""Create a verified export from one Git commit and the public minute history."""
import argparse
import hashlib
import json
import os
import subprocess
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler

from actual_history import ORIGIN, ROOT, URL
from restore_snapshot import FILES, check_daily_name, restore, unique_object, reject_constant
from snapshot_checks import LOCATIONS, validate_minutes


class Direct(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


def project(frame, now):
    if not isinstance(frame,dict) or type(frame.get("version")) is not int or frame["version"]!=1:
        raise ValueError("Unexpected gateway format")
    locations=frame.get("locations")
    if not isinstance(locations,dict) or not LOCATIONS <= locations.keys():
        raise ValueError("Location missing")
    return validate_minutes({"captured_at":now.isoformat(), "locations":{
        key:{field:locations[key][field] for field in ("days","coverage","withdrawn") if field in locations[key]}
        for key in sorted(LOCATIONS)}})


def fetch_minutes():
    req=Request(URL+"?archive="+str(time.time_ns()),headers={
        "Origin":ORIGIN,"Cache-Control":"no-cache","User-Agent":"NasheSvitloDiagnostics/1.0"})
    with build_opener(Direct).open(req, timeout=15) as response:
        raw=response.read(100001)
        if response.status!=200 or len(raw)>100000:
            raise ValueError("Unexpected response")
    return project(json.loads(raw,object_pairs_hook=unique_object,parse_constant=reject_constant),
                   datetime.now(timezone.utc))


def commit_data():
    def git(*args):
        return subprocess.check_output(["git","-C",str(ROOT),*args])
    source=git("rev-parse","HEAD").decode().strip()
    data={name:json.loads(git("show",source+":state/"+name+".json"),
                          object_pairs_hook=unique_object,parse_constant=reject_constant) for name in FILES}
    return source,data


def create(destination, source, data, minutes):
    destination=Path(destination)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("Choose a new file")
    payload={"version":2,"source":source,"data":data,"public_actual":minutes}
    raw=json.dumps(payload,allow_nan=False,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        tmp=Path(tmp)
        path=tmp/"backup.zip"
        with zipfile.ZipFile(path,"x",compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("snapshot.json",raw)
            z.writestr("SHA256SUMS",hashlib.sha256(raw).hexdigest()+"  snapshot.json\n")
            z.writestr("README.txt","Наше Світло. Копія v2. Відновлення у нову папку через scripts/restore_snapshot.py. "
                       "Стан Git і поточні хвилини шлюзу збережені окремо. Приватні виміри не входять у копію.\n")
        restore(path,tmp/"test")
        check_daily_name(destination, payload)
        for key,value in {**{"state/"+k:v for k,v in data.items()},"public_actual":minutes}.items():
            if json.loads((tmp/"test"/(key+".json")).read_text()) != value:
                raise ValueError("Snapshot roundtrip failed")
        path.chmod(0o600)
        os.link(path,destination)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination",type=Path)
    args=parser.parse_args()
    source,data=commit_data()
    create(args.destination,source,data,fetch_minutes())
    print("Verified snapshot",source)
