"""Read-only production check: distinguish collector failure from gateway suppression.
Never log actual watts, battery percentage, credentials or payloads.
"""
from datetime import datetime, timezone
import json
import urllib.request
import urllib.error

HOST='ssolovko.workers.dev'
HEADERS={'Cache-Control':'no-cache','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'}
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
def fetch(worker,path):
    with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(
        'https://'+worker+'.'+HOST+'/'+path,headers=HEADERS),timeout=12) as r:
        return json.loads(r.read(2000000))
def age(stamp,now):
    try:return (now-datetime.fromisoformat(stamp.replace('Z','+00:00'))).total_seconds()
    except (AttributeError,ValueError,TypeError):return None
def numeric(v):return type(v) in (int,float)
def assess(private,public,frame,now):
    fields=(private.get('fieldCacheStatus') or {}).get('home:po') or {}
    fresh=lambda k:numeric(fields.get(k)) and 0<=fields[k]<=240
    collector=fresh('batteryW') or (fresh('gridW') and fresh('homeW') and fresh('solarW'))
    po=(frame.get('devices') or {}).get('home:po') or {}
    stamp=age(po.get('updatedAt'),now)
    cache=age(public.get('powerOceanCachedAt'),now)
    power=numeric(po.get('batteryW')) or (numeric(po.get('inputW')) and numeric(po.get('outputW')) and numeric(po.get('solarW')))
    good=power and stamp is not None and 0<=stamp<=240 and po.get('operation') in ('charging','holding','discharging')
    if good:return 'ok',stamp
    if not collector:return 'upstream_no_fresh_power',stamp
    if stamp is not None and stamp>480:return 'gateway_gap',stamp
    if stamp is None and (cache is None or cache>480):return 'gateway_gap',stamp
    return 'awaiting_fresh_gateway_sample',stamp
def main():
    try:
        private=fetch('nashe-svitlo-private','health')
        public=fetch('nashe-svitlo-ecoflow','health')
        frame=fetch('nashe-svitlo-ecoflow','snapshot')
        status,seconds=assess(private,public,frame,datetime.now(timezone.utc))
        print('PowerOcean health:',status,'sample_age_seconds:',round(seconds) if seconds is not None else 'missing')
        if status=='gateway_gap':
            print('::error::Fresh PowerOcean collector data has not reached the public gateway.')
            return 1
        if status!='ok': print('::warning::PowerOcean sample delayed; do not infer supply from missing readings.')
        return 0
    except Exception:
        print('::warning::PowerOcean health check unavailable.')
        return 0
if __name__=='__main__':raise SystemExit(main())
