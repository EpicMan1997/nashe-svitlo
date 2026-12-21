#!/usr/bin/env python3
"""Collect and publish date-scoped schedules for Kyiv and Kyiv region."""
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path

import requests
from season import update_season
from home_schedule import HOME_PLANS, address_entry, matching_rows

# Keep the historical import surface for the emergency feed and parser tests.
from schedule_parsers import (
    MONTHS, PAIR, minutes, pairs, normalize,
    plain, parse_bez, parse_mapasvitla,
    scoped, parse_kolysvitlo, parse_kolybude,
    parse_kyivshchyna, parse_kyivshchyna_article, parse_svitlolive,
    parse_alerts, parse_city_bez, city_scope,
    parse_city_koly, parse_city_bude, _strict_row_value,
    parse_bude_queue, parse_powercut_city, parse_gpv,
)
from schedule_decisions import (
    BEZ, guard_map_rollover, choose, change,
    record_source_observations, earliest_observed_source, preliminary_event,
    make_log_event,
)
from emergency_notices import (
    KYIV, MAP_REGION, KYIVSHCHYNA, GPV_REGION, DTEK_TELEGRAM,
    EMERGENCY_MAX_AGE, EMERGENCY_FALLBACK_AGE,
    parse_dtek_notice, parse_dtek_telegram, select_emergency,
    regional_emergency_notice, regional_emergency_fallback, select_regional_emergency,
)

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / 'state' / 'state.json'
OUTPUT = ROOT / 'site' / 'data.json'
BEZ_REGION = 'https://bezsvitla.com.ua/kyivska-oblast/grafik-na-'
MAP_CITY_PREFIX = 'https://mapasvitla.com.ua/kyiv/dtek-kem/'
KOLY = 'https://kolysvitlo.com/schedule/dtek_kyiv_oblast'
KOLBUDE = 'https://kolybude.com/kyiv-oblast'
DTEK = 'https://www.dtek-krem.com.ua/ua/shutdowns'
ALERTS_REGION = 'https://alerts.energy/kyivska-oblast'
ALERTS_CITY = 'https://alerts.energy/kyiv'
KYIVSHCHYNA_ARTICLE = 'https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivshchyna-'
MONTH_SLUGS = ('', 'sichnya','lyutoho','bereznya','kvitnya','travnya','chervnya',
               'lypnya','serpnya','veresnya','zhovtnya','lystopada','hrudnya')

def kyivshchyna_article_url(day):
    return (KYIVSHCHYNA_ARTICLE + str(day.day) + '-' +
            MONTH_SLUGS[day.month] + '-' + str(day.year) + '/')
SVITLOLIVE = 'https://svitlo.live/selo-vischa-dubechnya'
SVITLOLIVE_FALLBACK = 'https://svitlo.live/pirnivska-gromada'


def source_reports(result,bez,koly,bude,region,live,old,alerts=None,region_url=None):
    """Show what each distinct site actually reported, independently of consensus."""
    target = tuple(tuple(x) for x in result.get('outages',[]))
    raw = {
        'Карта світла': {
            'ranges':bez['candidates'][0] if len(bez['candidates'])==1 else None,
            'partial':[], 'url':bez.get('url',MAP_REGION)},
        'КолиСвітло':{'ranges':koly,'partial':[],'url':KOLY},
        'КолиБуде':{'ranges':bude,'partial':[],'url':KOLBUDE},
        'Київщина.info':{'ranges':region,'partial':[],'url':region_url or KYIVSHCHYNA},
        'Alerts Energy':{'ranges':alerts,'partial':[],'url':ALERTS_REGION},
    }
    output={}
    old_reports=old.get('source_reports',{})
    for name,entry in raw.items():
        ranges=entry['ranges']
        part=entry['partial']
        prev=old_reports.get(name,{})
        if ranges is None:
            output[name]={'status':'old' if prev.get('outages') is not None else 'unavailable',
                          'outages':prev.get('outages'), 'partial':prev.get('partial',[]),
                          'url':entry['url'], 'fetch_failed': False}
        else:
            outage_list=[list(x) for x in ranges]
            matches=(result['status'] in ('normal','preliminary') and target==ranges and not part)
            report_status=(('match' if result['status']=='normal' else 'preliminary') if matches
                           else 'partial' if part else 'unconfirmed'
                           if result['status']=='stale' and target==ranges else 'diff')
            output[name]={'status':report_status,
                          'outages':outage_list,'partial':part,'url':entry['url']}
    return output


def provider_update_label(name, html, now):
    """Best-effort source's OWN update label; never used to infer outages."""
    if not html or now is None:
        return ''
    visible = plain(html)[:7000]
    patterns = {
        'Карта світла': r'Оновлено\s+(\d{1,2}:\d{2})\s+за київським часом',
        'КолиСвітло': r'Дані від\s+(\d{1,2}\s+[^\s]+\s+о\s+\d{1,2}:\d{2})',
        'КолиБуде': r'Оновлено\s+(\d{1,2}\s+[^\s]+\s+о\s+\d{1,2}:\d{2})',
        'Київщина.info': r'ДТЕК оновив\s+(\d{2}\.\d{2}\.\d{4}\s+\d{1,2}:\d{2})',
        'GPV': r'оператор оновив графік\s+(\d{1,2}:\d{2},\s*\d{1,2}\s+[А-Яа-яІіЇїЄєҐґ.]+)',
        'Powercut': r'Оператор оновив графік\s+((?:сьогодні|вчора)\s+о\s+\d{1,2}:\d{2})',
        'Alerts Energy': r'Оновлення джерела:\s+(\d{1,2}\s+[^\s]+\s+\d{4}\s+р\.,?\s+\d{1,2}:\d{2})',
    }
    pattern = patterns.get(name)
    found = re.search(pattern, visible, re.I) if pattern else None
    if not found:
        return ''
    label = found.group(1).strip()
    return now.strftime('%d.%m') + ' ' + label if name == 'Карта світла' else label


def annotate_source_health(reports, fetched_pages, target, today, unpublished=(),
                           now=None, previous=None):
    """Separate last fetch, last parsed data, and actual recent success rate."""
    unpublished=set(unpublished)
    previous=previous or {}
    stamp=now.isoformat(timespec='minutes') if now is not None else None
    for name,report in reports.items():
        past=previous.get(name,{})
        page=fetched_pages.get(name)
        label=provider_update_label(name,page,now)
        if label:report['provider_updated_label']=label
        elif past.get('provider_updated_label'):report['provider_updated_label']=past['provider_updated_label']
        parsed=report.get('status') in ('match','preliminary','unconfirmed','diff','partial')
        if stamp:report['attempted_at']=stamp
        if stamp and page is not None:report['checked_at']=stamp
        elif past.get('checked_at'):report['checked_at']=past['checked_at']
        if parsed and stamp:report['data_seen_at']=stamp
        elif past.get('data_seen_at'):report['data_seen_at']=past['data_seen_at']
        if not parsed:
            report['fetch_failed']=page is None
            explicit_unpublished=False
            if page is not None and target>today:
                raw=plain(page)
                if name=='GPV':
                    explicit_unpublished=bool(re.search(r'Графік на\s+'+str(target.day)+r'\s+'+MONTHS[target.month]+r'\s+ще не опубліковано',raw,re.I))
                elif name=='Powercut':
                    explicit_unpublished=bool(re.search(r'Графік на завтра\b.{0,300}Оператор ще не оприлюднив графік',raw,re.I))
                else:
                    explicit_unpublished=bool(re.search(r'Графік на завтра ще не опубліковано|Оператор ще не опублікував графік на завтра|Оператор ще не оприлюднив графік',raw[:3500],re.I))
            if name in unpublished or explicit_unpublished:
                report['status']='unpublished'
                report['outages']=None
            elif report.get('outages') is not None:
                report['status']='old'
            else:
                report['status']='fetch_error' if page is None else 'unreadable'
        report_recent_health(report,past,stamp,target,today)


def fetch(url, label, errors, optional=False):
    """Retry brief network/5xx failures; never hammer a provider returning 429."""
    from time import sleep
    for attempt in range(2):
        try:
            r=requests.get(url,timeout=(8,15),headers={
                'User-Agent':'Mozilla/5.0 (compatible; SvitloDubechnya/1.0)',
                'Accept-Language':'uk-UA,uk;q=0.9','Cache-Control':'no-cache'})
            r.raise_for_status()
            return r.text
        except requests.RequestException as exc:
            code=exc.response.status_code if getattr(exc,'response',None) is not None else None
            if optional and code == 404:
                return None
            retryable = isinstance(exc, (requests.ConnectionError, requests.Timeout)) or code in (500, 502, 503, 504)
            if attempt == 0 and retryable:
                sleep(0.8)
                continue
            errors.append(label+': '+type(exc).__name__+(f' HTTP {code}' if code is not None else ''))
            return None

CITY_KOLY = 'https://kolysvitlo.com/schedule/dtek_kyiv'
CITY_BUDE = 'https://kolybude.com/kyiv'
POWERCUT_CITY = 'https://powercut.io/ua/kyiv/'
GPV_CITY = 'https://gpv-ua.com/kyiv'
# Date-scoped building report supplied by the resident; never changes other dates or locations.
HOME_REPORTED_PLAN = {'date':'2026-11-25','outages':[['12:30','17:00']],
                      'observed_off_at':'12:38'}
CITY_LOCATIONS = {
    'home': {'name':'Дім','group':'4.1','address_verified':False},
    'solovky': {'name':'Соловки','group':'4.1','address_verified':False},
    'naumenky': {'name':'Науменки','group':'10.1','address_verified':False}
}

def safe_read(parser, fallback, errors, label, *args):
    """One changed provider must never prevent the other locations publishing."""
    try:
        return parser(*args)
    except Exception as exc:
        errors.append(label+': parse '+type(exc).__name__)
        return fallback


def report_recent_health(report,past,stamp,target,today):
    """Bounded actual collection history, not a guessed uptime percentage."""
    if stamp is None or target!=today:return
    samples=list(past.get('recent_checks',[]))[-24:]
    verdict=report.get('status')
    outcome=('parsed' if verdict in ('match','preliminary','unconfirmed','diff') else
             'unpublished' if verdict=='unpublished' else
             'network' if report.get('fetch_failed') or verdict=='fetch_error' else 'parse')
    if past.get('attempted_at')==stamp and samples:
        samples[-1]=outcome
    else:
        samples.append(outcome)
    report['recent_checks']=samples[-24:]


def bude_fallback_page(page,url,group,today,errors):
    # One extra request only for a reachable page whose dated group could not be read.
    # No retries or alternative URLs after a denied/rate-limited request.
    if page is None or parse_bude_queue(page,today,today,group) is not None:return None
    return fetch(url+'?group='+group,'КолиБуде, черга '+group,errors,True)


def bude_read(page,fallback,target,today,group,url):
    value=parse_bude_queue(page,target,today,group)
    if value is not None:return value,page,url
    value=parse_bude_queue(fallback,target,today,group)
    if value is not None:return value,fallback,url+'?group='+group
    return None,page if page is not None else fallback,url


def active_source_reports(entry, readings, previous):
    """Only configured active sources participate; cached intervals never vote."""
    output={}
    target=tuple(tuple(x) for x in entry.get('outages',[]))
    for name,(value,url) in readings.items():
        if value is None:
            prior=previous.get('source_reports',{}).get(name,{})
            previous_hours=prior.get('outages')
            output[name]={'status':'old' if previous_hours is not None else 'unavailable',
                          'outages':previous_hours,'partial':[],'url':url}
        else:
            verdict=(('match' if entry['status']=='normal' else 'preliminary') if value==target and entry['status'] in ('normal','preliminary')
                     else 'unconfirmed' if value==target else 'diff')
            output[name]={'status':verdict,'outages':[list(x) for x in value],'partial':[],'url':url}
    return output


def apply_home_report(entry,key,target,today):
    if key!='home' or target!=today or target.isoformat()!=HOME_REPORTED_PLAN['date']:
        return entry
    # Building-specific plan is better scoped than the unverified city queue.
    # It is NOT a new independent website vote or proof of the current voltage.
    return {**entry,'status':'preliminary','outages':HOME_REPORTED_PLAN['outages'],
            'sources':['Повідомлення будинку'],'alternatives':[],
            'detail':'Графік будинку надано вручну; міська черга потребує перевірки.',
            'local_report':{'observed_off_at':HOME_REPORTED_PLAN['observed_off_at']}}



def city_sources(entry,bez,koly,bude,street,prev,alerts=None):
    """Only independently parsed schedules count; DTEK uses address-level AJAX, not public page HTML."""
    targets={'Карта світла':street,'КолиСвітло':CITY_KOLY,'КолиБуде':CITY_BUDE,'Alerts Energy':ALERTS_CITY}
    data={'Карта світла':bez['candidates'][0] if len(bez['candidates'])==1 else None,
          'КолиСвітло':koly,'КолиБуде':bude,'Alerts Energy':alerts}
    previous=prev.get('source_reports',{})
    compare=tuple(tuple(x) for x in entry.get('outages',[]))
    out={}
    for name,url in targets.items():
        value=data[name]
        if value is not None:
            matches = value == compare
            verdict = (('match' if entry['status']=='normal' else 'preliminary')
                       if entry['status'] in ('normal','preliminary') and matches
                       else 'unconfirmed' if entry['status']=='stale' and matches
                       else 'diff')
            out[name]={'status':verdict,
                       'outages':[list(x) for x in value],'url':url,'partial':[]}
        else:
            older=previous.get(name,{})
            out[name]={'status':'old' if older.get('outages') is not None else 'unavailable',
                       'outages':older.get('outages'),'url':url,'partial':[]}
    return out

def update_city_locations(now,today,old,errors):
    """Separate city operator, street address, queue, and history; never reuse dacha data."""
    groups={config['group'] for config in CITY_LOCATIONS.values()}
    urls={'gpv':(GPV_CITY,'GPV Київ'),
          'powercut':(POWERCUT_CITY,'Powercut Київ')}
    urls.update({group:(MAP_CITY_PREFIX+group,'Карта світла Київ '+group) for group in groups})
    with ThreadPoolExecutor(max_workers=len(urls)) as pool:
        jobs={key:pool.submit(fetch,url,label,errors) for key,(url,label) in urls.items()}
        pages={key:job.result() for key,job in jobs.items()}
    city_gpv,city_powercut=pages['gpv'],pages['powercut']
    city_map_pages={group:pages[group] for group in groups}
    result={}
    old_locations=old.get('locations',{})
    for key,config in CITY_LOCATIONS.items():
        old_loc=old_locations.get(key,{})
        days={k:v for k,v in old_loc.get('days',{}).items()
              if k>=(today-timedelta(days=2)).isoformat()}
        logs=list(old_loc.get('logs',[]))
        for target in (today,today+timedelta(days=1)):
            url=MAP_CITY_PREFIX+config['group']
            bez=safe_read(parse_mapasvitla,{'candidates':[],'updated':'','unpublished':False},errors,'Карта світла '+config['group'],city_map_pages[config['group']],target,today,config['group'])
            bez['url']=url
            gpv=safe_read(parse_gpv,None,errors,'GPV Київ '+config['group'],city_gpv,target,today,config['group'],True)
            powercut=safe_read(parse_powercut_city,None,errors,'Powercut '+config['group'],city_powercut,target,today,config['group'])
            prev=old_loc.get('days',{}).get(target.isoformat(),{})
            adjacent=(target-timedelta(days=1)).isoformat()
            bez,prev,logs=guard_map_rollover(target,bez,{'Powercut':powercut,'GPV':gpv},prev,
                [old_loc.get('days',{}).get(adjacent,{}),days.get(adjacent,{})],logs)
            entry=choose(target,bez,None,None,prev,{'Powercut':powercut,'GPV':gpv},
                         primary_source='Карта світла',allow_early=True)
            entry['url']=url
            entry=apply_home_report(entry,key,target,today)
            if key=='home' and target in HOME_PLANS:
                rows=safe_read(matching_rows,(),errors,'ДТЕК Київ',target,today,city_gpv,city_powercut)
                entry=address_entry(target,rows)
                if rows:
                    gpv=powercut=HOME_PLANS[target]
                print('HOME_PLAN_CHECK',target.isoformat(),'matching_rows',len(rows))
            elif key=='home' and not entry.get('local_report'):
                entry['address_conflict']=True
            entry['source_reports']=active_source_reports(entry,{
                'Карта світла':(bez['candidates'][0] if len(bez['candidates'])==1 else None,url),
                'GPV':(gpv,GPV_CITY),'Powercut':(powercut,POWERCUT_CITY)},prev)
            annotate_source_health(
                entry['source_reports'],
                {'Карта світла':city_map_pages[config['group']],
                 'GPV':city_gpv,'Powercut':city_powercut},
                target,today,{'Карта світла'} if bez['unpublished'] else (),
                now,prev.get('source_reports',{}))
            record_source_observations(now,prev,entry)
            if not entry.get('address_plan'):
                entry['group']=config['group']
            days[target.isoformat()]=entry
            msg=change(prev,entry)
            if msg:logs.insert(0,make_log_event(now,target,prev,entry,msg))
            elif entry['status']=='preliminary' and not entry.get('previously_confirmed') and (prev.get('status')!='preliminary' or prev.get('outages')!=entry['outages']):
                logs.insert(0,preliminary_event(now,target,entry))
        logs=[x for x in logs if x.get('date','0000')>=(today-timedelta(days=6)).isoformat()][:60]
        result[key]={'name':config['name'],'group':config['group'],'address_verified':config['address_verified'],
                     'days':days,'logs':logs,'operator':'ДТЕК Київські електромережі'}
    return result

def main(*, restore_checks=False):
    now=datetime.now(KYIV);today=now.date();tomorrow=today+timedelta(days=1)
    try: old=json.loads(STATE.read_text(encoding='utf-8'))
    except (FileNotFoundError,ValueError): old={'days':{},'logs':[]}
    if restore_checks:
        from refresh_checkpoints import restore
        old = restore(old)
    errors=[]
    sources={
        'gpv':(GPV_REGION,'GPV Київська область'),
        'official':(DTEK,'ДТЕК'),
        'region_html':(KYIVSHCHYNA,'Київщина.info'),
        'map_region_html':(MAP_REGION,'Карта світла Київська область 3.1'),
        'dtek_telegram':(DTEK_TELEGRAM,'ДТЕК оперативні повідомлення'),
    }
    with ThreadPoolExecutor(max_workers=len(sources)+1) as pool:
        jobs={key:pool.submit(fetch,url,label,errors) for key,(url,label) in sources.items()}
        # Fetch a date-scoped editorial fallback in parallel, without treating
        # an expected 404 before publication as an outage-source failure.
        article_url = kyivshchyna_article_url(tomorrow)
        article_job=pool.submit(fetch,article_url,'Київщина.info архівний графік',errors,True)
        city_job=pool.submit(update_city_locations,now,today,old,errors)
        results={key:job.result() for key,job in jobs.items()}
        article_html=article_job.result()
        city=city_job.result()
    gpv_page,official=results['gpv'],results['official']
    region_html=results['region_html']
    map_region_html=results['map_region_html']
    telegram_html=results['dtek_telegram']
    emergency_posts=parse_dtek_telegram(telegram_html,now)
    old_dacha=old.get('emergency')
    dacha_emergency=select_regional_emergency(emergency_posts,old_dacha,now,telegram_html is not None,{
        'Київщина.info':region_html,'GPV':gpv_page,'Карта світла':map_region_html})
    old_city_locations=old.get('locations',{})
    for city_key,city_location in city.items():
        previous=old_city_locations.get(city_key,{}).get('emergency')
        city_location['emergency']=select_emergency(
            emergency_posts,'city',previous,now,telegram_html is not None)

    days={};logs=list(old.get('logs',[]))
    for target in (today,tomorrow):
        bez=safe_read(parse_mapasvitla,{'candidates':[],'updated':'','unpublished':False},errors,'Карта світла область',map_region_html,target,today,'3.1')
        bez['url']=MAP_REGION
        gpv=safe_read(parse_gpv,None,errors,'GPV область',gpv_page,target,today,'3.1',False)
        region=safe_read(parse_kyivshchyna,None,errors,'Київщина.info',region_html,target,today) if region_html else None
        region_url=KYIVSHCHYNA
        region_page=region_html
        if region is None and target==tomorrow:
            region=safe_read(parse_kyivshchyna_article,None,errors,'Київщина.info архів',article_html,target)
            if region is not None:
                region_url=article_url
                region_page=article_html
        previous=old.get('days',{}).get(target.isoformat(),{})
        adjacent=(target-timedelta(days=1)).isoformat()
        bez,previous,logs=guard_map_rollover(target,bez,{'Київщина.info':region,'GPV':gpv},previous,
            [old.get('days',{}).get(adjacent,{}),days.get(adjacent,{})],logs)
        entry=choose(target,bez,None,None,previous,{'Київщина.info':region,'GPV':gpv},
                     primary_source='Карта світла',allow_early=True)
        entry['source_reports']=active_source_reports(entry,{
            'Карта світла':(bez['candidates'][0] if len(bez['candidates'])==1 else None,MAP_REGION),
            'GPV':(gpv,GPV_REGION),'Київщина.info':(region,region_url)},previous)
        annotate_source_health(
            entry['source_reports'],
            {'Карта світла':map_region_html,'GPV':gpv_page,'Київщина.info':region_page},
            target,today,{'Карта світла'} if bez['unpublished'] else (),
            now,previous.get('source_reports',{}))
        record_source_observations(now,previous,entry)
        days[target.isoformat()]=entry
        event=change(previous,entry)
        if event:logs.insert(0,make_log_event(now,target,previous,entry,event))
        elif entry['status']=='preliminary' and not entry.get('previously_confirmed') and (previous.get('status')!='preliminary' or previous.get('outages')!=entry['outages']):
            logs.insert(0,preliminary_event(now,target,entry))
    logs=[x for x in logs if x.get('date','0000')>=(today-timedelta(days=6)).isoformat()][:60]
    save={'days':{k:v for k,v in old.get('days',{}).items() if k>=(today-timedelta(days=2)).isoformat()},'logs':logs}
    save['days'].update(days)
    save['locations']=city
    save['emergency']=dacha_emergency
    hb=old.get('last_heartbeat','')
    save['last_heartbeat']=today.isoformat() if not hb or hb<=(today-timedelta(days=7)).isoformat() else hb
    STATE.parent.mkdir(exist_ok=True,parents=True)
    content=json.dumps(save,ensure_ascii=False,indent=2,sort_keys=True)+'\n'
    if not STATE.exists() or STATE.read_text(encoding='utf-8')!=content:STATE.write_text(content,encoding='utf-8')
    update_season(save, today)
    # Publish an archived yesterday snapshot for the historic summary card.
    # The front end never treats yesterday's stored prediction as a live sensor.
    visible_days={k:v for k,v in old.get('days',{}).items()
                  if k==(today-timedelta(days=1)).isoformat()}
    visible_days.update(days)
    payload={'updated_at':now.isoformat(timespec='seconds'),'today_date':today.isoformat(),'tomorrow_date':tomorrow.isoformat(),'days':visible_days,'logs':logs,'locations':{'dacha':{'name':'Дача','group':'3.1','address_verified':True,'days':visible_days,'logs':logs,'emergency':dacha_emergency,'operator':'ДТЕК Київські регіональні електромережі'},**city},'source_health':{'dtek_reachable':official is not None,'issues':errors}}
    OUTPUT.parent.mkdir(exist_ok=True,parents=True)
    OUTPUT.write_text(json.dumps(payload,ensure_ascii=False,separators=(",", ":"),allow_nan=False)+'\n',encoding='utf-8')
    print('Checked:',now.isoformat(timespec='minutes'),[(d,e['status'],e['outages']) for d,e in days.items()])
    for key,loc in payload['locations'].items():
        for target in (today,tomorrow):
            e=loc['days'][target.isoformat()]
            print('SOURCE_AUDIT',key,target.isoformat(),e['status'],json.dumps(
                {name:{'status':r['status'],'outages':r.get('outages'),'recent_checks':r.get('recent_checks',[])}
                 for name,r in e['source_reports'].items()},ensure_ascii=False))
    if errors:print('Warnings:',errors,file=sys.stderr)
if __name__=='__main__':main(restore_checks=True)
