"""Archive inferred EcoFlow supply observations independently of schedule history."""
import json
from copy import deepcopy
from snapshot_checks import validate_history
from history_quality import (delta2_intervals, dp3_contact_gaps, dp3_short_same_state,
                             dp3_short_transitions, weekly_quality)
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from functools import lru_cache

ROOT=Path(__file__).resolve().parents[1]
ARCHIVE=ROOT/'state'/'actual_history.json'
SEASON=ROOT/'site'/'season.json'
URL='https://nashe-svitlo-ecoflow.ssolovko.workers.dev/actual'
ORIGIN='https://epicman1997.github.io'
KYIV=ZoneInfo('Europe/Kyiv')
TRACKED={'dacha':'Дача','home':'Дім','solovky':'Соловки'}
MIN=timedelta(minutes=1)

def read_json(path,default):
    try:return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:return default

def utc_minute(day):
    return datetime.combine(day,datetime.min.time(),KYIV).astimezone(timezone.utc)

def valid_days(raw):
    if not isinstance(raw,dict):return {}
    result={}
    for k,v in raw.items():
        try:
            if date.fromisoformat(k).isoformat()==k and isinstance(v,str) and len(v)==1440 and not set(v)-set('012345'):
                result[k]=v
        except (ValueError,TypeError):pass
    return result

HOME_REFERENCE_DAY=date(2026,12,8)
HOME_REFERENCE=[(378,500,'5'),(500,816,'4'),(816,1031,'5'),(1031,1032,'4')]
HOME_REFERENCES={HOME_REFERENCE_DAY:HOME_REFERENCE,date(2026,12,11):[(368,536,'5'),(536,537,'4')]}

def apply_home_reference(days,day):
    if day not in HOME_REFERENCES:return days
    # Split only at UTC midnight. Preserve generator exclusions in each slice.
    result = dict(days)
    start = utc_minute(day)
    for a, b, mode in HOME_REFERENCES[day]:
        while a < b:
            moment = start + a * MIN
            key = moment.date().isoformat()
            left = moment.hour * 60 + moment.minute
            size = min(b - a, 1440 - left)
            raw = result.get(key, '0' * 1440)
            before = raw[left:left + size]
            corrected = before.translate(str.maketrans('01245', mode * 5))
            if corrected != before:
                result[key] = raw[:left] + corrected + raw[left + size:]
            a += size
    return result

def read_bins(days,start,count):
    chunks=[]
    while count:
        offset=start.hour*60+start.minute
        size=min(count,1440-offset)
        value=days.get(start.date().isoformat())
        chunks.append(value[offset:offset+size] if value else '0'*size)
        start+=size*MIN
        count-=size
    return ''.join(chunks)

def clock_minute(value):
    if value=='24:00':return 1440
    if not isinstance(value,str) or len(value)!=5 or value[2]!=':' or not value.isascii() or not (value[:2]+value[3:]).isdigit():
        raise ValueError('invalid time')
    h,m=int(value[:2]),int(value[3:])
    if h>=24 or m>=60:raise ValueError('invalid time')
    return h*60+m

@lru_cache(maxsize=16)
def local_minutes(start,count):
    if count==1440:return range(1440)
    local=((start+i*MIN).astimezone(KYIV) for i in range(count))
    return tuple(t.hour*60+t.minute for t in local)

def prior_minutes(days, start, previous, masks):
    """Use only the five minutes needed to identify a midnight transition."""
    tail = list(read_bins(days, start-5*MIN, 5))
    if not previous:
        return tail
    end = previous['day_minutes']
    flags = read_bins(masks or {}, start-5*MIN, 5)
    for a,b,mode in reversed(previous['segments']):
        if b <= end-5:
            break
        for i in range(max(a,end-5), b):
            pos = i - end + 5
            if mode == '3' or (tail[pos] == '0' and flags[pos] != '1'):
                tail[pos] = mode
    for a,b,mode in reversed(previous.get('confirmed', [])):
        if b <= end-5:
            break
        for i in range(max(a,end-5), b):
            pos = i - end + 5
            if tail[pos] in '012':
                tail[pos] = mode
    return tail


def day_record(days,day,plan=None,old=None,withdrawn=None,*,previous=None,masks=None):
    start,end=utc_minute(day),utc_minute(day+timedelta(days=1))
    count=int((end-start).total_seconds()/60)
    raw_bins=read_bins(days,start,count)
    if old and old.get('day_minutes')==count:
        raw_bins=merge_observations(old,raw_bins,start,withdrawn)
    bins=raw_bins.translate(str.maketrans('45','12'))
    if not any(v!='0' for v in bins) and not (old and withdrawn and '1' in withdrawn):return None
    runs=[]
    for i,mode in enumerate(bins):
        if mode=='0':continue
        if runs and runs[-1][2]==mode and runs[-1][1]==i:runs[-1][1]=i+1
        else:runs.append([i,i+1,mode])
    # Count transitions only when a preceding opposite observation is no more
    # than four minutes away. Beginning observation during an outage is not a
    # measured outage start. Generator/unknown gaps are not outage events.
    prev=None;prev_index=-999;off_starts=0;on_starts=0
    tail = prior_minutes(days, start, previous, masks)
    for i in range(-5,count):
        mode=tail[i] if i<0 else bins[i]
        mode={'4':'1','5':'2'}.get(mode,mode)
        if mode=='3':prev=None;prev_index=-999
        if mode not in ('1','2'):continue
        if i>=0 and prev is not None and mode!=prev and i-prev_index<=5:
            if mode=='2':off_starts+=1
            else:on_starts+=1
        prev=mode;prev_index=i
    on=bins.count('1');off=bins.count('2');generator=bins.count('3')
    record={'day_minutes':count,'on':on,'off':off,'generator':generator,
            'unknown':count-on-off-generator,'off_starts':off_starts,'recovered':raw_bins.count('4')+raw_bins.count('5'),
            'on_starts':on_starts,'segments':runs,'plan':None}
    if record['recovered']:
        confirmed=record['confirmed']=[]
        for i,v in enumerate(raw_bins):
            if v not in '45':continue
            if confirmed and confirmed[-1][1:]==[i,v]:confirmed[-1][1]+=1
            else:confirmed.append([i,i+1,v])
    if isinstance(plan,dict) and isinstance(plan.get('outages'),list):
        try:
            intervals=[]
            for a,b in plan['outages']:
                aa,bb=clock_minute(a),clock_minute(b)
                if not 0<=aa<bb<=1440:raise ValueError('invalid interval')
                intervals.append((aa,bb))
            planned=planned_covered=matched=0
            schedule=bytearray(1440)
            for a,b in intervals:schedule[a:b]=bytes([1])*(b-a)
            for m,mode in zip(local_minutes(start,count),bins):
                scheduled=bool(schedule[m])
                planned+=scheduled
                if mode in ('1','2'):
                    planned_covered+=scheduled
                    matched+=scheduled==(mode=='2')
            record['plan']={'total':planned,'covered_off':planned_covered,'matched':matched,'covered':on+off}
        except (ValueError,TypeError,IndexError):pass
    return record

def summarize(records):
    rows=sorted(records.items())
    observed=sum(r['on']+r['off'] for _,r in rows)
    off=sum(r['off'] for _,r in rows)
    starts=sum(r['off_starts'] for _,r in rows)
    comparable=[r for _,r in rows if r.get('plan') and r['plan']['covered']]
    compare_minutes=sum(r['plan']['covered'] for r in comparable)
    matched=sum(r['plan']['matched'] for r in comparable)
    return {'days':len(rows),'observed':observed,'off':off,
            'on':sum(r['on'] for _,r in rows),'generator':sum(r['generator'] for _,r in rows),
            'unknown':sum(r['unknown'] for _,r in rows),'off_starts':starts,'recovered':sum(r.get('recovered',0) for _,r in rows),
            'off_per_24h':round(off*1440/observed) if observed else None,
            'starts_per_24h':round(starts*1440/observed,2) if observed else None,
            'compare_minutes':compare_minutes,
            'agreement':round(matched*100/compare_minutes,1) if compare_minutes else None,
            'planned_covered_off':sum(r['plan']['covered_off'] for r in comparable),
            'observed_comparable_off':sum(r['off'] for r in comparable),
            'recent':[{'date':d,**{k:v for k,v in r.items() if k not in ('segments','confirmed')}} for d,r in rows[-7:][::-1]]}

def merge_observations(old, fresh, start, withdrawn=None):
    """Unknown bins are gaps, not explicit retractions. Require overlapping evidence."""
    previous=['0']*len(fresh)
    for a,b,mode in old['segments']:
        previous[a:b]=[mode]*(b-a)
    for a,b,mode in old.get('confirmed',[]):
        previous[a:b]=[mode]*(b-a)
    removed=set()
    if withdrawn:
        for i,flag in enumerate(withdrawn):
            if flag=='1' and fresh[i]=='0' and previous[i] in '12':
                removed.add(i)
                previous[i]='0'
    # A missing UTC block must not be replaced by unrelated observations
    # from the other side of midnight. Require overlap in each populated block.
    split=1440-start.hour*60-start.minute
    for lo,hi in ((0,split),(split,len(fresh))):
        if any(lo<=i<hi for i in removed):continue
        if any(v!='0' for v in previous[lo:hi]) and not any(
                previous[i]!='0' and fresh[i]!='0' for i in range(lo,hi)):
            return fresh  # coverage guard below rejects this frame
    # A generator exclusion can only be cleared by an explicit correction.
    return ''.join(prior if prior=='3' or new=='0' or (prior in '45' and new in '12') else new
                   for prior,new in zip(previous,fresh))


def keeps_evidence(old, record, withdrawn=None):
    """UTC blocks can be present but contain holes after a partial replay."""
    if old.get('day_minutes') != record['day_minutes']:
        return False
    if record['recovered'] < old.get('recovered', 0):
        return False
    if not withdrawn and record['unknown'] > old['unknown']:
        return False
    covered=bytearray(record['day_minutes'])
    for a,b,_ in record['segments']:
        covered[a:b]=bytes([1])*(b-a)
    for a,b,mode in old.get('segments',[]):
        if 0 in covered[a:b] and (not withdrawn or mode not in '12' or
                any(not covered[i] and withdrawn[i]!='1' for i in range(a,b))):
            return False
    return True


def archive_frame(archive,frame,plans,season_archive,today):
    if not isinstance(frame,dict) or frame.get('version')!=1 or not isinstance(frame.get('locations'),dict):
        return archive
    for key in TRACKED:
        loc=frame['locations'].get(key,{})
        if not isinstance(loc,dict):continue
        days=valid_days(loc.get('days'))
        masks={k:v for k,v in valid_days(loc.get('withdrawn')).items()
               if key=='home' and k in days and set(v)<=set('01')}
        records=archive.setdefault('locations',{}).setdefault(key,{})
        for offset in range(7,0,-1):
            day=today-timedelta(days=offset);iso=day.isoformat()
            local=plans.get('days',{}) if key=='dacha' else plans.get('locations',{}).get(key,{}).get('days',{})
            plan=local.get(iso)
            if not isinstance(plan,dict) or plan.get('status')!='normal':
                plan=None
                for season in season_archive.get('seasons',{}).values():
                    candidate=season.get('locations',{}).get(key,{}).get(iso)
                    if candidate:plan=candidate;break
            old=records.get(iso)
            if old and not days:continue
            withdrawn=None
            if masks and old:
                start=utc_minute(day)
                count=int((utc_minute(day+timedelta(days=1))-start).total_seconds()/60)
                mask=read_bins(masks,start,count)
                if '1' in mask:withdrawn=mask
            record=day_record(apply_home_reference(days,day) if key=='home' else days,day,plan,old,withdrawn,
                              previous=records.get(str(day-timedelta(days=1))),masks=masks)
            if record:
                if key=='home' and day in HOME_REFERENCES:
                    record['reference_source']='building_bot_owner_confirmed'
                if old:
                    if not keeps_evidence(old,record,withdrawn):
                        continue
                    # Only reuse agreement when the compared minutes and states
                    # are identical. A correction can flip a whole interval.
                    if record['segments']==old.get('segments') and not record['plan']:
                        record['plan']=old.get('plan')
                records[iso]=record
    return archive

def read_frame(response):
    """Cap decoded bytes before parsing, even for compressed/chunked replies."""
    if response.status_code!=200:raise ValueError('actual unavailable')
    data=bytearray()
    for chunk in response.iter_content(chunk_size=8192):
        if len(data)+len(chunk)>100000:raise ValueError('actual too large')
        data.extend(chunk)
    return json.loads(data)

def verified_merge(archive,frame,plans,season_archive,today):
    # A later location can fail after earlier records have already been updated.
    # Commit the new days only when the complete result passes validation.
    candidate=archive_frame(deepcopy(archive),frame,plans,season_archive,today)
    validate_history(candidate)
    return candidate


def main():
    import requests
    today=datetime.now(KYIV).date()
    archive=read_json(ARCHIVE,{'version':1,'locations':{}})
    if archive.get('version')!=1 or not isinstance(archive.get('locations'),dict):raise ValueError('invalid actual history')
    try:
        with requests.get(URL,headers={'Origin':ORIGIN},timeout=(4,12),allow_redirects=False,stream=True) as response:
            frame=read_frame(response)
        archive=verified_merge(archive,frame,read_json(ROOT/'state'/'state.json',{}),
                      read_json(ROOT/'state'/'season.json',{}),today)
    except (requests.RequestException,ValueError,TypeError,KeyError,AttributeError):
        print('::warning::Actual history unavailable or inconsistent. Existing archive retained.')
    else:
        # Audit the original UTC bins, never a merged day or a schedule.
        try:
            gaps = dp3_contact_gaps(frame)
            if gaps is not None:
                print('DP3_CONTACT_GAPS_24H ' + json.dumps(gaps, sort_keys=True))
            short = dp3_short_transitions(frame)
            if short is not None:
                print('DP3_SHORT_TRANSITIONS_24H ' + json.dumps(short, sort_keys=True))
            same = dp3_short_same_state(frame)
            if same is not None:
                print('DP3_SHORT_SAME_STATE_24H ' + json.dumps(same, sort_keys=True))
            intervals = delta2_intervals(frame)
            if intervals is not None:
                print('DELTA2_INTERVALS ' + json.dumps(intervals, sort_keys=True))
            print('WEEKLY_QUALITY ' + json.dumps(weekly_quality(frame, today), sort_keys=True))
        except (ValueError, TypeError, KeyError, AttributeError):
            print('::warning::Weekly gateway coverage unavailable.')
    ARCHIVE.write_text(json.dumps(archive,ensure_ascii=False,indent=2,sort_keys=True)+'\n',encoding='utf-8')
    payload=read_json(SEASON,{})
    start=payload.get('start','0000');end=payload.get('end','9999')
    payload['actual']={'basis':'inferred_supply_not_grid_voltage','locations':{
        key:summarize({d:r for d,r in archive['locations'].get(key,{}).items() if start<=d<=end})
        for key in TRACKED}}
    # Publish the full archive for date selection, independently of the season totals.
    history = payload.setdefault('history', {})
    for key in TRACKED:
        for iso, record in archive['locations'].get(key, {}).items():
            if iso < today.isoformat():
                history.setdefault(key, {}).setdefault(iso, {})['actual'] = record
    SEASON.write_text(json.dumps(payload,ensure_ascii=False,separators=(",", ":"),allow_nan=False)+'\n',encoding='utf-8')
    print('Actual history: completed day counts', {k:v['days'] for k,v in payload['actual']['locations'].items()})
if __name__=='__main__':main()
