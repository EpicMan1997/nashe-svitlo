#!/usr/bin/env python3
"""Independent emergency status; no deployment, schedule parsing or EcoFlow dependency."""
import json
import sys
from pathlib import Path
from datetime import datetime, timedelta
from concurrent.futures import ThreadPoolExecutor
from refresh import (KYIV, KYIVSHCHYNA, MAP_REGION, GPV_REGION, DTEK_TELEGRAM,
                     fetch, parse_dtek_telegram, select_regional_emergency,
                     regional_emergency_notice, plain)

def build_feed(pages, previous, now):
    parsed = parse_dtek_telegram(pages.get('telegram'), now)
    old = previous.get('locations', {})
    stamp = now.isoformat(timespec='seconds')
    regional = {k: pages.get(k) for k in ('Київщина.info','GPV','Карта світла')}
    prior = old.get('dacha', {}).get('alert')
    alert = select_regional_emergency(parsed, prior, now, bool(pages.get('telegram')), regional)
    # Validate page content, rather than treating a successful HTTP challenge as a clear.
    verified = sum(bool(regional.get(k)) and any(t in plain(regional[k]).lower()[:10000]
                      for t in ('моя черга','черга 3.1','графік відключень'))
                   for k in ('Київщина.info','Карта світла'))
    district_excluded = regional_emergency_notice(regional.get('Київщина.info'), 'Київщина.info') == 'other'
    explicit_clear = 'dacha' in parsed and parsed['dacha'] is None
    def row(status, alert=None, checked_at=stamp):
        return {'status':status,'alert':alert,'checked_at':checked_at}
    if alert:
        dacha = row('active', alert)
    elif explicit_clear or district_excluded or (verified==2 and not any(regional_emergency_notice(v,k) for k,v in regional.items())):
        dacha = row('clear')
    else:
        dacha = old.get('dacha', row('unknown'))
    if 'city' in parsed:
        city = row('active', parsed['city']) if parsed['city'] else row('clear')
    else:
        city = old.get('city', row('unknown'))
    return {'version':1,'checked_at':stamp,'locations':{'dacha':dacha,'city':city}}

def main():
    prev=Path(sys.argv[1]); output=Path(sys.argv[2])
    try: old=json.loads(prev.read_text())
    except (OSError,ValueError): old={}
    errors=[]
    urls={'telegram':DTEK_TELEGRAM,'Київщина.info':KYIVSHCHYNA,'GPV':GPV_REGION,'Карта світла':MAP_REGION}
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs={key:pool.submit(fetch,url,key,errors) for key,url in urls.items()}
        pages={key:job.result() for key,job in jobs.items()}
    result=build_feed(pages,old,datetime.now(KYIV))
    output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('Emergency feed:', {k:v['status'] for k,v in result['locations'].items()},'failed sources:',len(errors))

if __name__=='__main__': main()
