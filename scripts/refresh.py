#!/usr/bin/env python3
"""Conservative date-scoped power-outage schedule for Vyshcha Dubechnya group 3.1."""
import json
import re
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
from bs4 import BeautifulSoup
from season import update_season

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / 'state' / 'state.json'
OUTPUT = ROOT / 'site' / 'data.json'
KYIV = ZoneInfo('Europe/Kyiv')
BEZ = 'https://bezsvitla.com.ua/kyivska-oblast/pirnivska-hromada/visa-dubecna/grafik-na-'
BEZ_REGION = 'https://bezsvitla.com.ua/kyivska-oblast/grafik-na-'
MAP_REGION = 'https://mapasvitla.com.ua/kyivska-oblast/dtek-krem/3.1'
MAP_CITY_PREFIX = 'https://mapasvitla.com.ua/kyiv/dtek-kem/'
KOLY = 'https://kolysvitlo.com/schedule/dtek_kyiv_oblast'
KOLBUDE = 'https://kolybude.com/kyiv-oblast'
DTEK = 'https://www.dtek-krem.com.ua/ua/shutdowns'
ALERTS_REGION = 'https://alerts.energy/kyivska-oblast'
ALERTS_CITY = 'https://alerts.energy/kyiv'
KYIVSHCHYNA = 'https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivska-oblast/'
KYIVSHCHYNA_ARTICLE = 'https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivshchyna-'
MONTH_SLUGS = ('', 'sichnya','lyutoho','bereznya','kvitnya','travnya','chervnya',
               'lypnya','serpnya','veresnya','zhovtnya','lystopada','hrudnya')

def kyivshchyna_article_url(day):
    return (KYIVSHCHYNA_ARTICLE + str(day.day) + '-' +
            MONTH_SLUGS[day.month] + '-' + str(day.year) + '/')
SVITLOLIVE = 'https://svitlo.live/selo-vischa-dubechnya'
SVITLOLIVE_FALLBACK = 'https://svitlo.live/pirnivska-gromada'
MONTHS = ['', 'січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
          'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня']
PAIR = re.compile(r'(?<!\d)([01]\d|2[0-4]):([0-5]\d)\s*[–—-]\s*([01]\d|2[0-4]):([0-5]\d)(?!\d)')

def minutes(s):
    h, m = map(int, s.split(':'))
    if h > 24 or (h == 24 and m): raise ValueError('invalid time')
    return h * 60 + m

def pairs(s):
    output = []
    for a, b, c, d in PAIR.findall(s):
        start, end = a+':'+b, c+':'+d
        if minutes(start) < minutes(end): output.append([start, end])
    return output

def normalize(ranges):
    merged = []
    for a, b in sorted((minutes(a), minutes(b)) for a,b in ranges):
        if not 0 <= a < b <= 1440: raise ValueError('bad time range')
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
        else:
            merged.append([a,b])
    return tuple((f'{a//60:02d}:{a%60:02d}', f'{b//60:02d}:{b%60:02d}') for a,b in merged)

def plain(html):
    soup = BeautifulSoup(html, 'html.parser')
    for x in soup(['script', 'style', 'noscript']): x.decompose()
    return re.sub(r'\s+', ' ', soup.get_text(' ',strip=True))

def parse_bez(html, target):
    s = plain(html)
    label = target.strftime('%d.%m.%Y')
    if label not in s[:1100]: return {'candidates':[], 'updated':'', 'unpublished':False}
    if re.search(r'на\s*'+re.escape(label)+r'\s+ще\s+не\s+опублікован', s[:1100], re.I):
        return {'candidates':[], 'updated':'', 'unpublished':True}
    match = re.search(r'Графік\s+Черга\s+3\.1\b(.*?)(?:Зберегти підчергу|Історія змін|Графік\s+Черга\s+\d+\.\d+)', s, re.I|re.S)
    if not match: return {'candidates':[], 'updated':'', 'unpublished':False}
    blocks = pairs(match.group(1))
    if not blocks or blocks[0][0]!='00:00' or blocks[-1][1]!='24:00' or any(blocks[i][1]!=blocks[i+1][0] for i in range(len(blocks)-1)):
        return {'candidates':[], 'updated':'', 'unpublished':False}
    options = list(dict.fromkeys([normalize(blocks[::2]), normalize(blocks[1::2])]))
    after = s[match.end():match.end()+120]
    history = re.search(r'Історія змін\s*(\d{2}\.\d{2}\.\d{4}\s+\d\d:\d\d)', after)
    page_date = re.search(r'Оновлено:\s*(\d{2}\.\d{2}\.\d{4}\s+\d\d:\d\d)', s[:500])
    return {'candidates':options, 'updated': history.group(1) if history else page_date.group(1) if page_date else '', 'unpublished':False}


def parse_mapasvitla(html, target, today, group):
    """Read a dated queue page across old/new markup and summary wording.

    Two independent extraction paths: a tagged day panel or the dated
    visible-text heading. Never use a neighbouring day, queue, history or
    unscoped time ranges. A malformed summary is not a valid schedule.
    """
    empty = {'candidates': [], 'updated': '', 'unpublished': False}
    if not html or target not in (today, today + timedelta(days=1)):
        return empty
    soup = BeautifulSoup(html, 'html.parser')
    title = soup.title.get_text(' ', strip=True) if soup.title else ''
    heading_title = soup.h1.get_text(' ', strip=True) if soup.h1 else ''
    # Group verification is mandatory. Do not accidentally use another queue.
    group_label = r'Черга\s*' + re.escape(group) + r'(?![\d.])'
    if not (re.search(group_label, title, re.I) or
            re.search(group_label, heading_title, re.I)):
        return empty

    kind = 'today' if target == today else 'tomorrow'
    local_label = 'сьогодні' if kind == 'today' else 'завтра'
    section = soup.select_one('[data-day="' + kind + '"]')
    if section is not None:
        text = section.get_text(' ', strip=True)
    else:
        # If the site moves/removes data-day attributes, recover the exact
        # dated plan from visible text without reading the weekly history.
        page = plain(html)
        start = re.search(r'План\s+на\s+' + local_label +
                          r'\s*,?\s*(?:пн|вт|ср|чт|пт|сб|нд)?\s*'
                          r'\d{1,2}\.\d{1,2}(?!\d)', page, re.I)
        if start:
            text = page[start.start():]
        elif kind == 'tomorrow':
            # A missing tomorrow schedule is different from a failed parse.
            after_today = re.search(
                r'Всього\s+(?:планових\s+відключень|без\s+світла)'
                r'\s*\d+(?:[,.]\d+)?\s*(?:год|хв)', page, re.I)
            tail = page[after_today.end():] if after_today else page
            if re.search(r'Очікуємо графік|на завтра ще не опублікован|'
                         r'не опублікував графік на завтра', tail[:500], re.I):
                return {**empty, 'unpublished': True}
            return empty
        else:
            return empty

    # Check the specific day, even when the day panel has been reused.
    day = re.search(r'План\s+на\s+' + local_label +
                    r'\s*,?\s*(?:пн|вт|ср|чт|пт|сб|нд)?\s*'
                    r'(\d{1,2})\.(\d{1,2})(?!\d)', text[:220], re.I)
    if not day:
        if kind == 'tomorrow' and re.search(
                r'Очікуємо графік|ще не опублікован|'
                r'не опублікував графік на завтра', text[:300], re.I):
            return {**empty, 'unpublished': True}
        return empty
    if (int(day.group(1)), int(day.group(2))) != (target.day, target.month):
        return empty
    # The total marks the end of the interval list; never parse a second day's
    # intervals, explanatory SEO text or historical figures after this point.
    total = re.search(
        r'(?:Всього|Усього)\s+(?:планових\s+відключень|'
        r'без\s+світла|відключень)\s*'
        r'(\d+(?:[,.]\d+)?)\s*(год(?:ин[а-я]*)?|хв(?:илин[а-я]*)?)',
        text, re.I)
    if total is None:
        return empty
    intervals = pairs(text[day.end():total.start()])
    try:
        outages = normalize(intervals)
        declared = float(total.group(1).replace(',', '.'))
        expected_minutes = round(declared * (60 if total.group(2).lower().startswith('год') else 1))
        measured_minutes = sum(minutes(end) - minutes(start) for start, end in outages)
    except ValueError:
        return empty
    # Cross-check totals. This catches partial pages and accidental duplicate
    # intervals, rather than silently showing the wrong hours as confirmed.
    if expected_minutes != measured_minutes:
        return empty
    return {'candidates': [outages], 'updated': '', 'unpublished': False}

def scoped(html, target, today):
    s = plain(html)
    label = f'{target.day} {MONTHS[target.month]}'
    if target == today:
        m = re.search(r'(?:Сьогодні|на сьогодні)[,\s]+(\d{1,2}\s+\w+)(?:\s+(\d{4}))?', s, re.I)
        if not m or m.group(1).lower()!=label or (m.group(2) and int(m.group(2))!=target.year): return None
        tail = s[m.end():]
        end = re.search(r'(?:Завтра[,\s]+\d{1,2}\s+[А-Яа-яІіЇїЄєҐґ]{3,}|Графік на завтра)', tail, re.I)
        return tail[:end.start()] if end else tail
    m = re.search(r'(?:Завтра[,\s]+|на завтра[,\s]+)'+re.escape(f'{label} {target.year}'),s,re.I)
    if not m: return None
    tail = s[m.end():]
    end = re.search(r'(?:Сьогодні[,\s]+\d|Про графік|Часті запитання)',tail,re.I)
    return tail[:end.start()] if end else tail

def parse_kolysvitlo(html, target, today):
    text = scoped(html,target,today)
    if not text: return None
    row = re.search(r'(?<!\d)3\.1\b(.*?)(?<!\d)3\.2\b', text, re.S)
    if not row: return None
    if re.search(r'Без відключень|Відключень немає',row.group(1),re.I): return tuple()
    off = re.search(r'Немає світла:\s*(.*)', row.group(1), re.I)
    if not off: return None
    ranges = pairs(off.group(1))
    return normalize(ranges) if ranges else None

def parse_kolybude(html,target,today):
    return parse_bude_queue(html,target,today,'3.1')



def parse_kyivshchyna(html, target, today):
    """Read either dated section of the live DTEK KREM queue listing.

    The page displays TODAY and TOMORROW simultaneously, followed by unrelated
    historical articles. Never accept a row from the wrong date/queue.
    """
    if not html or target not in (today, today + timedelta(days=1)):
        return None
    page = plain(html)
    kind = 'сьогодні' if target == today else 'завтра'
    label = f'{target.day} {MONTHS[target.month]}'
    heading = re.search(
        r'Графік відключення світла в Київській області:\s*' +
        re.escape(kind) + r',\s*' + re.escape(label) + r'\b',
        page, re.I)
    if heading:
        tail = page[heading.end():]
        end = re.search(
            r'Графік відключення світла в Київській області:\s*(?:сьогодні|завтра)'
            r'|Новини про світло на Київщині|Графік для вашого міста', tail, re.I)
        scoped_page = tail[:end.start()] if end else tail
        # A visible placeholder is not evidence of no power cuts.
        if re.search(r'Графік на завтра ще не опублікован|Очікуємо графік', scoped_page, re.I):
            return None
        row = re.search(r'Черга\s*3\.1\b(.*?)(?:Черга\s*3\.2\b|$)',
                        scoped_page, re.I | re.S)
        if not row:
            return None
        block = row.group(1)
        if re.search(r'без відключень|відключень немає|світло весь день', block, re.I):
            return tuple()
        off = re.search(r'без світла:\s*(.*)', block, re.I)
        if not off:
            return None
        ranges = pairs(off.group(1))
        return normalize(ranges) if ranges else None

    # Compatibility with the older, today-only layout.
    if target != today:
        return None
    if (target.strftime('%d.%m.%Y') not in page and
            f'{target.day} {MONTHS[target.month]} {target.year}' not in page):
        return None
    row = re.search(r'Черга\s*3\.1\b(.*?)(?:Черга\s*3\.2\b|Черга\s*4\.1\b)',
                    page, re.I | re.S)
    if not row:
        return None
    block = row.group(1)
    if re.search(r'без відключень|відключень немає|світло весь день', block, re.I):
        return tuple()
    off = re.search(r'без світла:\s*(.*)', block, re.I)
    if not off:
        return None
    ranges = pairs(off.group(1))
    return normalize(ranges) if ranges else None


def parse_kyivshchyna_article(html, target):
    """Date-scoped article fallback, with 3.1 isolated before historical changes.

    Editorial DTEK quotations count as only ONE Kyivshchyna.info source, not
    independent corroboration of the live table.
    """
    if not html:
        return None
    soup = BeautifulSoup(html, 'html.parser')
    title = soup.h1.get_text(' ', strip=True) if soup.h1 else ''
    label = f'{target.day} {MONTHS[target.month]}'
    if not re.search(r'на\s+' + re.escape(label) + r'\b', title, re.I):
        return None
    page = plain(html)
    # Require the correct publication year and a dated, queue-specific table.
    if str(target.year) not in page[:2000]:
        return None
    start = re.search(r'Графік відключень на\s+' + re.escape(label) +
                      r'\s+за чергами', page, re.I)
    if not start:
        return None
    tail = page[start.end():]
    end = re.search(r'\bОновлення\b|\bДе перевірити свою чергу\b', tail, re.I)
    if end:
        tail = tail[:end.start()]
    row = re.search(r'Черга\s*3\.1\s*:\s*(.*?)(?:Черга\s*3\.2\s*:|$)',
                    tail, re.I | re.S)
    if not row:
        return None
    text = row.group(1)
    if re.search(r'без відключень|відключень немає', text, re.I):
        return tuple()
    found = re.findall(
        r'з\s+([01]\d|2[0-4]):([0-5]\d)\s+до\s+([01]\d|2[0-4]):([0-5]\d)',
        text, re.I)
    ranges = []
    for a, b, c, d in found:
        start_time, end_time = a + ':' + b, c + ':' + d
        if minutes(start_time) < minutes(end_time):
            ranges.append((start_time, end_time))
    return normalize(ranges) if ranges else None

def parse_svitlolive(html, target, today):
    """An hour-resolution reading only; half-hour cells are *not* guessed."""
    page = plain(html)
    heading = 'сьогодні' if target == today else 'завтра'
    row = re.search(
        r'Графік на '+heading+r'\s*[-–]\s*черга\s*3\.1\s*(.*?)'
        r'(?=Графік на (?:сьогодні|завтра)\s*[-–]\s*черга\s*\d+\.\d+|Усі населені пункти|$)',
        page,re.I|re.S)
    if not row or target.strftime('%d.%m.%Y') not in row.group(1)[:110]:
        return None
    marks = re.search(r'Черга\s*3\.1\s*((?:[●✕×%±\-]\s*){24})',row.group(1))
    if not marks: return None
    cells = re.findall(r'[●✕×%±\-]',marks.group(1))
    if len(cells)!=24 or all(x=='-' for x in cells):return None
    if any(x not in {'●','✕','×','%','±','-'} for x in cells):return None
    ranges = [(f'{i:02d}:00',f'{i+1:02d}:00') for i,c in enumerate(cells) if c in ('✕','×')]
    partial = [f'{i:02d}:00–{i+1:02d}:00' for i,c in enumerate(cells) if c in ('%','±')]
    if '-' in cells: return None
    return {'outages':normalize(ranges),'partial':partial,'hourly':True}


def parse_alerts(html, target, group, operator):
    """Read only Angular SSR transfer-state rows for the exact DTEK queue and date.

    Hour codes: 0=power, 1=full outage, 2=first 30m, 3=last 30m.
    Do not infer values from summaries, change logs, other operators or stale dates.
    """
    if not html:
        return None
    tag=BeautifulSoup(html,'html.parser').find('script',id='ng-state')
    if not tag:
        return None
    try: state=json.loads(tag.get_text())
    except (ValueError, TypeError):return None
    outcomes=set()
    def scan(node):
        if isinstance(node,dict):
            if node.get('queue')==group and node.get('initiator')==operator:
                for field in ('today','tomorrow'):
                    if node.get(field+'Date')!=target.isoformat():continue
                    if node.get(field+'Status')!='ScheduleApplies':continue
                    slots=node.get(field)
                    maybe=node.get(field+'Possible',[])
                    if not isinstance(slots,list) or len(slots)!=24 or any(type(v) is not int or v not in (0,1,2,3) for v in slots):
                        continue
                    if isinstance(maybe,list) and any(v!=0 for v in maybe):
                        continue # possible outages cannot be labeled firm
                    ranges=[]
                    for hour,code in enumerate(slots):
                        a=f'{hour:02d}:00'; half=f'{hour:02d}:30'; b=f'{hour+1:02d}:00'
                        if code==1:ranges.append((a,b))
                        elif code==2:ranges.append((a,half))
                        elif code==3:ranges.append((half,b))
                    outcomes.add(normalize(ranges))
            for value in node.values():scan(value)
        elif isinstance(node,list):
            for value in node:scan(value)
    scan(state)
    return next(iter(outcomes)) if len(outcomes)==1 else None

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

DTEK_TELEGRAM = 'https://t.me/s/dtek_ua'
EMERGENCY_MAX_AGE = timedelta(hours=36)
EMERGENCY_FALLBACK_AGE = timedelta(hours=8)


def parse_dtek_notice(text):
    """Classify explicit official operator notices, never generic news or forecasts."""
    line = re.sub(r'^[^\wА-Яа-яІіЇїЄєҐґ]*', '', text.strip().lower())
    # Telegram uses emoji headings. Only a notice headed with a location is actionable.
    combined = bool(re.match(r'київ\s+(?:та|і)\s+київськ(?:а область|ій області)', line))
    oblast = combined or bool(re.match(r'(?:київщина|київська область)\s*[:–,\s]', line))
    city = combined or bool(re.match(r'київ\s*[:–,]', line)) or bool(
        re.match(r'(?:правий|лівий)\s+берег\s+києва\s*[:–,]', line))
    if not city and not oblast:
        return None
    # An explicit cancellation is stronger than generic mentions of past emergencies.
    cancelled = bool(re.search(
        r'(?:екстрен\w*\s+відключенн\w*\s+скасован|'
        r'поверта[єй]мось\s+до\s+графік|повертаємось\s+до\s+графік|'
        r'графіки\s+відновлен|відновлен[оі]\s+графік)', line))
    emergency = bool(re.search(
        r'екстрен\w*\s+відключ|аварійн\w*\s+відключ|аварія\s+на\s+'
        r'|графіки\s+(?:тимчасово\s+|наразі\s+)?не\s+діють'
        r'|графіки\s+відключень\s+.+?\s+не\s+діють', line))
    if not cancelled and not emergency:
        return None
    city_partial = city and bool(re.search(
        r'правий\s+берег|лівий\s+берег|(?:частин\w*\s+)?'
        r'(?:оболонськ|дарницьк|деснянськ|подільськ|голосіївськ|'
        r'шевченківськ|печерськ|солом.?янськ|святошинськ|дніпровськ)'
        r'|(?:окремих|цих|деяких)\s+район', line))
    oblast_partial = oblast and bool(re.search(
        r'(?:у|в|по)\s+[\w,\s–-]{0,120}район(?:і|ах)|'
        r'вишгородськ|бучанськ|броварськ|бориспільськ|'
        r'обухівськ|фастівськ|білоцерківськ', line))
    return {
        'kind': 'clear' if cancelled else 'emergency',
        'city': city, 'oblast': oblast,
        'city_partial': city_partial,
        'oblast_partial': oblast_partial,
        # The dacha is in Vyshhorod district. Don't apply notices naming other
        # oblast districts to this location.
        'dacha_affected': not oblast_partial or 'вишгородськ' in line,
    }


def parse_dtek_telegram(html, now):
    """Read timestamped original DTEK Telegram posts; prefer latest per geography."""
    if not html:
        return {}
    soup = BeautifulSoup(html, 'html.parser')
    messages = []
    for post in soup.select('.tgme_widget_message[data-post]'):
        text_node = post.select_one('.tgme_widget_message_text')
        time_node = post.select_one('time[datetime]')
        identifier = post.get('data-post', '')
        if not text_node or not time_node or not re.fullmatch(r'dtek_ua/\d+', identifier):
            continue
        try:
            published = datetime.fromisoformat(time_node['datetime'].replace('Z', '+00:00'))
            if published.tzinfo is None:
                continue
            published = published.astimezone(KYIV)
        except (ValueError, KeyError, TypeError):
            continue
        if not -timedelta(minutes=5) <= now - published <= EMERGENCY_MAX_AGE:
            continue
        body = text_node.get_text(' ', strip=True)
        classification = parse_dtek_notice(body)
        if classification:
            messages.append((published, int(identifier.split('/')[1]), body, classification, identifier))
    messages.sort(key=lambda item: (item[0], item[1]), reverse=True)
    result = {}
    for loc in ('city', 'dacha'):
        for published, post_id, body, notice, identifier in messages:
            if loc == 'city' and not notice['city']:
                continue
            if loc == 'dacha' and (not notice['oblast'] or not notice['dacha_affected']):
                continue
            if notice['kind'] == 'clear':
                result[loc] = None
            else:
                partial = notice['city_partial'] if loc == 'city' else notice['oblast_partial']
                result[loc] = {
                    'level': 'partial' if partial else 'active',
                    'text': body[:300],
                    'url': 'https://t.me/' + identifier,
                    'published_at': published.isoformat(timespec='minutes'),
                    'source': 'ДТЕК, офіційний Telegram',
                    'source_checked': True
                }
            break
    return result


def select_emergency(parsed, key, previous, now, fetched):
    """Keep an unverified recent operator notice through a transient fetch failure."""
    # A recent explicit cancellation clears the alert. If the Telegram page
    # is truncated or unavailable, preserve a recent alert as unverified.
    if key in parsed:
        return parsed[key]
    if not isinstance(previous, dict):
        return None
    try:
        published = datetime.fromisoformat(previous['published_at']).astimezone(KYIV)
    except (KeyError, TypeError, ValueError):
        return None
    if now - published > EMERGENCY_FALLBACK_AGE:
        return None
    return {**previous, 'source_checked': False}



# Current warnings from the same regional pages we already fetch for schedules.
# Restrict matching to explicit present-tense banners, not generic FAQ text.
def regional_emergency_notice(html, source):
    if not html:
        return None
    body = plain(html)[:10000].lower()
    if source == 'Київщина.info':
        match = re.search(r'діють\s+екстрені\s+відключення\s*:\s*(.{0,260}?)(?:\s+там\s+графік|\s+графік\s+зараз|\s+перевірено|$)', body)
        if not match:
            return None
        districts = match.group(1)
        if re.search(r'район', districts):
            return 'district' if 'вишгородськ' in districts else 'other'
        return 'regional'
    if source == 'GPV':
        if re.search(r'укренерго\s+повідомляє\s+про\s+аварійні\s+відключення', body) and re.search(r'київськ\w*\s+(?:та\s+чернігівськ\w*\s+)?област', body):
            return 'regional'
    if source == 'Карта світла':
        if re.search(r'діють\s+екстрені\s+відключення', body) and re.search(r'київськ\w*\s+обл', body):
            # A regional alert is not proof that the entire district is off.
            return 'regional'
    return None


def regional_emergency_fallback(pages, now):
    """Require corroboration; keep the affected scope and source provenance."""
    signals = {name: regional_emergency_notice(html, name) for name, html in pages.items()}
    # An explicit list excluding Vyshhorod beats generic regional warnings.
    if signals.get('Київщина.info') == 'other':
        return None
    sources = [name for name, signal in signals.items() if signal in ('district', 'regional')]
    district = signals.get('Київщина.info') == 'district'
    if len(sources) < 2 and not district:
        return None
    urls = {'Київщина.info': KYIVSHCHYNA, 'GPV': GPV_REGION, 'Карта світла': MAP_REGION}
    preferred = 'Київщина.info' if district else 'Карта світла' if 'Карта світла' in sources else sources[0]
    return {
        'level': 'partial', 'source': preferred, 'sources': sources,
        'source_checked': len(sources) >= 2, 'source_type': 'regional_pages',
        'url': urls[preferred], 'published_at': now.isoformat(timespec='minutes'),
        'text': 'Екстрені відключення у Вишгородському районі' if district else 'Екстрені відключення в області; адреса не підтверджена',
        'district_affected': district,
    }


def select_regional_emergency(parsed, previous, now, fetched, pages):
    official = select_emergency(parsed, 'dacha', previous, now, fetched)
    # A location-specific explicit official cancellation takes precedence.
    if 'dacha' in parsed and parsed['dacha'] is None:
        return None
    fallback = regional_emergency_fallback(pages, now)
    if official and official.get('source_type') != 'regional_pages' and official.get('source_checked'):
        return official
    if fallback:
        return fallback
    # Don't retain a superseded website banner when the relevant pages are readable.
    if official and official.get('source_type') == 'regional_pages' and sum(bool(html) for html in pages.values()) >= 2 and pages.get('Київщина.info') and pages.get('Карта світла'):
        return None
    return official


def guard_map_rollover(target, primary, independent, previous, adjacent, logs):
    """Quarantine single-source copies of the preceding day's plan.

    Mapasvitla has returned relabelled yesterday/today panels around midnight.
    Compare exact dated interval sets, including earlier revisions (the copied
    plan may differ from the latest corrected schedule). Never reject a genuinely
    identical day if a separate current source agrees, or the target was already
    confirmed with the same hours. Do not let suspect cached reports vote again.
    """
    source = 'Карта світла'
    day = target.isoformat()
    preceding = (target - timedelta(days=1)).isoformat()
    def fingerprint(value):
        if not isinstance(value, (list, tuple)):
            return None
        try:
            return normalize(value)
        except (TypeError, ValueError):
            return None
    known = set()
    for entry in adjacent:
        if entry.get('date') == preceding and entry.get('status') in ('normal','preliminary','stale'):
            fp = fingerprint(entry.get('outages'))
            if fp is not None:
                known.add(fp)
            for report in entry.get('source_reports', {}).values():
                if report.get('status') in ('match','preliminary','diff','unconfirmed'):
                    fp = fingerprint(report.get('outages'))
                    if fp is not None:
                        known.add(fp)
    for event in logs:
        if event.get('date') == preceding:
            for field in ('before','after'):
                fp = fingerprint(event.get(field))
                if fp is not None:
                    known.add(fp)
    corroborated = {fp for value in independent.values()
                    if (fp := fingerprint(value)) is not None}
    # Preserve a previously verified target date even during source outages.
    if previous.get('date') == day and (previous.get('status') == 'normal' or
                                       previous.get('previously_confirmed')):
        fp = fingerprint(previous.get('outages'))
        if fp is not None:
            corroborated.add(fp)
    # Retain explicitly confirmed historical revisions for the target as well.
    for event in logs:
        if event.get('date') == day and len(set(event.get('sources_confirmed', []))) >= 2:
            for field in ('before','after'):
                fp = fingerprint(event.get(field))
                if fp is not None:
                    corroborated.add(fp)
    def suspect(fp):
        return fp is not None and fp in known and fp not in corroborated
    candidates = primary.get('candidates', [])
    rejected = any(suspect(fingerprint(value)) for value in candidates)
    if rejected:
        primary = {**primary, 'candidates': [value for value in candidates
                                            if not suspect(fingerprint(value))],
                   'rollover_suspected': True}
    old_fp = fingerprint(previous.get('outages'))
    old_map_only = (previous.get('date') == day and
                    previous.get('status') in ('preliminary','stale') and
                    not previous.get('previously_confirmed') and
                    set(previous.get('sources', [])) == {source} and suspect(old_fp))
    prior_report = previous.get('source_reports', {}).get(source, {})
    bad_report = suspect(fingerprint(prior_report.get('outages')))
    if old_map_only or bad_report or rejected:
        # Clear quarantined intervals from both the main fallback and source
        # display, while preserving other providers' health/history.
        previous = dict(previous)
        for field in ('source_reports','source_observations'):
            previous[field] = {k:v for k,v in previous.get(field, {}).items() if k != source}
        if old_map_only:
            for field in ('outages','sources','previously_confirmed','alternatives','local_report'):
                previous.pop(field, None)
            previous['status'] = 'unknown'
    if old_map_only or rejected:
        primary = {**primary, 'rollover_suspected': True}
    # Remove only unsupported Map-only preliminary observations of a copied
    # plan, never confirmed publications or other dates' history.
    logs = [event for event in logs if not (
        event.get('date') == day and event.get('kind') == 'preliminary' and
        event.get('first_observed_source') == source and
        not event.get('sources_confirmed') and suspect(fingerprint(event.get('after'))))]
    return primary, previous, logs


def choose(day,bez,koly,bude,old,additional=None,primary_source='БезСвітла',allow_early=False):
    votes=defaultdict(set)
    if koly is not None:votes[koly].add('КолиСвітло')
    if bude is not None:votes[bude].add('КолиБуде')
    for source,intervals in (additional or {}).items():
        if intervals is not None:
            votes[intervals].add(source)
    for option in bez['candidates']: votes[option].add(primary_source)
    confirmed=sorted(((len(s),off,s) for off,s in votes.items() if len(s)>=2),key=lambda x:x[0],reverse=True)
    base={'date':day.isoformat(),'url':bez.get('url',BEZ+day.isoformat()),'source_updated':bez['updated']}
    if confirmed and (len(confirmed)==1 or confirmed[0][0]>confirmed[1][0]):
        _,ranges,sources=confirmed[0]
        return {**base,'status':'normal','outages':[list(x) for x in ranges],'sources':sorted(sources),'detail':'Зіставлено незалежні джерела'}
    why='Очікуємо підтвердження дати графіка' if bez.get('rollover_suspected') and not votes else 'Графік ще не опубліковано' if bez['unpublished'] else 'Суперечливі джерела' if confirmed else 'Очікуємо незалежне підтвердження' if votes else 'Немає підтверджених даних'
    # A date-scoped fresh correction can supersede an old confirmed plan as
    # PRELIMINARY when rate-limited sources prevent a two-source quorum.
    # Never call one source confirmed.
    # Show fresh, date-scoped first reports for tomorrow instead of hiding them
    # while a second independent provider has not caught up.
    # An ambiguous alternating BeZ/map page must not be trusted on its own.
    provisional_votes={off:set(srcs) for off,srcs in votes.items()}
    if len(bez.get('candidates',[]))!=1:
        for srcs in provisional_votes.values():srcs.discard(primary_source)
    provisional_votes={off:srcs for off,srcs in provisional_votes.items() if srcs}
    if allow_early and provisional_votes:
        # This site exposes tomorrow's operator-derived rows earlier than the
        # delayed aggregators. Still provisional until an independent source agrees.
        preferred=['Київщина.info','Alerts Energy','Карта світла','Powercut','GPV','КолиСвітло','КолиБуде','БезСвітла']
        def rank(item):
            off,srcs=item
            first=min((preferred.index(src) if src in preferred else len(preferred)) for src in srcs)
            return (-len(srcs),first,str(off))
        ordered=sorted(provisional_votes.items(),key=rank)
        selected,sources=ordered[0]
        if (old.get('date')==day.isoformat() and (old.get('status') in ('normal','stale') or old.get('previously_confirmed'))
                and old.get('outages') == [list(x) for x in selected]):
            return {**base,'status':'preliminary','outages':old['outages'],
                    'sources':sorted(sources),'detail':'Години щойно зчитано з одного джерела; очікуємо друге.',
                    'alternatives':[{'sources':sorted(srcs),'outages':[list(x) for x in off]} for off,srcs in ordered[1:]],
                    'previously_confirmed':True}
        alternatives=[{'sources':sorted(srcs),'outages':[list(x) for x in off]}
                      for off,srcs in ordered[1:]]
        detail=('Джерела показують різні години. Потрібне підтвердження.'
                if alternatives else 'Перші дані з одного джерела. Потрібне підтвердження.')
        return {**base,'status':'preliminary','outages':[list(x) for x in selected],
                'sources':sorted(sources),'alternatives':alternatives,'detail':detail}
    if old.get('date')==day.isoformat() and (old.get('status') in ('normal','stale') or old.get('previously_confirmed')) and 'outages' in old:
        return {**base,'status':'stale','outages':old['outages'],'sources':old.get('sources',[]),'detail':why}
    if old.get('date')==day.isoformat() and old.get('status') in ('preliminary','stale') and old.get('outages') and not old.get('local_report'):
        return {**base,'status':'stale','outages':old['outages'],'sources':old.get('sources',[]),'detail':'Останній непідтверджений графік; нових годин не отримано.'}
    return {**base,'status':'unknown','outages':[],'sources':[],'detail':why}

def change(old,new):
    if new['status']!='normal': return None
    if (old.get('status') in ('normal','stale') or old.get('previously_confirmed')) and old.get('outages')==new['outages']: return None
    def fmt(r): return ', '.join(a+'–'+b for a,b in r) if r else 'відключень немає'
    if 'outages' not in old or old.get('status')=='unknown': return 'Опубліковано графік: '+fmt(new['outages'])
    return 'Змінено графік: '+fmt(old['outages'])+' → '+fmt(new['outages'])


def record_source_observations(now, previous, entry):
    """Persist first observation of each source's currently published interval set."""
    seen=previous.get('source_observations',{})
    observed={}
    stamp=now.isoformat(timespec='minutes')
    for name,report in entry.get('source_reports',{}).items():
        # A carried-over 'old' value is NOT a newly checked source report.
        if report.get('status') in ('old','unavailable') or not isinstance(report.get('outages'),list):
            continue
        fingerprint=json.dumps(report['outages'],ensure_ascii=False,sort_keys=True)
        prior=seen.get(name,{})
        observed[name]={'fingerprint':fingerprint,
                         'first_seen':prior['first_seen'] if prior.get('fingerprint')==fingerprint and prior.get('first_seen') else stamp}
    entry['source_observations']=observed
    return entry

def earliest_observed_source(entry):
    """A single first observed signal, only if there was no timestamp tie."""
    target=json.dumps(entry.get('outages',[]),ensure_ascii=False,sort_keys=True)
    candidates=[(x['first_seen'],name) for name,x in entry.get('source_observations',{}).items()
                if x.get('fingerprint')==target and name in entry.get('sources',[])]
    if not candidates:return None
    best=min(t for t,_ in candidates)
    leaders=[name for stamp,name in candidates if stamp==best]
    return leaders[0] if len(leaders)==1 else None

def preliminary_event(now,target,entry):
    """Record that tomorrow's first date-scoped report was seen, not confirmed."""
    ranges=', '.join(a+'–'+b for a,b in entry.get('outages',[])) or 'без відключень'
    return {'at':now.isoformat(timespec='minutes'),'date':target.isoformat(),
            'kind':'preliminary','before':None,'after':entry['outages'],
            'message':'Попередній графік: '+ranges,
            'sources_confirmed':[],
            'first_observed_source':earliest_observed_source(entry)}

def make_log_event(now,target,old,new,message):
    """Log the time this checker DETECTED a change, not an inferred source publish time."""
    changed=(old.get('status') in ('normal','stale') and 'outages' in old
             and old.get('outages') != new.get('outages'))
    return {
        'at':now.isoformat(timespec='minutes'),
        'date':target.isoformat(),
        'kind':'changed' if changed else 'published',
        'before':old.get('outages') if changed else None,
        'after':new.get('outages',[]),
        'message':message,
        'sources_confirmed':new.get('sources',[]),
        'first_observed_source':earliest_observed_source(new)
    }


CITY_KOLY = 'https://kolysvitlo.com/schedule/dtek_kyiv'
CITY_BUDE = 'https://kolybude.com/kyiv'
POWERCUT_CITY = 'https://powercut.io/ua/kyiv/'
GPV_CITY = 'https://gpv-ua.com/kyiv'
GPV_REGION = 'https://gpv-ua.com/kyivska-oblast'
# Date-scoped building report supplied by the resident; never changes other dates or locations.
HOME_REPORTED_PLAN = {'date':'2026-11-25','outages':[['12:30','17:00']],
                      'observed_off_at':'12:38'}
CITY_LOCATIONS = {
    'home': {'name':'Дім','group':'4.1','address_verified':False},
    'solovky': {'name':'Соловки','group':'4.1','address_verified':False},
    'naumenky': {'name':'Науменки','group':'10.1','address_verified':False}
}

def parse_city_bez(html, target, group):
    """Adapt the alternating, full-day BeZ light/off block to any Kyiv queue."""
    raw = plain(html)
    if target.strftime('%d.%m.%Y') not in raw[:1300]:
        return {'candidates':[], 'updated':'', 'unpublished':False}
    if re.search(r'Графік відключень на\s*'+re.escape(target.strftime('%d.%m.%Y'))+r'\s+ще не опублікован',raw[:2000],re.I):
        return {'candidates':[], 'updated':'', 'unpublished':True}
    section=re.search(r'Графік\s+Черга\s+'+re.escape(group)+r'\b(.*?)(?:Зберегти підчергу|Історія змін|Графік\s+Черга\s+\d+\.\d+)',raw,re.I|re.S)
    if not section:
        return {'candidates':[], 'updated':'', 'unpublished':False}
    blocks=pairs(section.group(1))
    if not blocks or blocks[0][0]!='00:00' or blocks[-1][1]!='24:00' or any(blocks[i][1]!=blocks[i+1][0] for i in range(len(blocks)-1)):
        return {'candidates':[],'updated':'','unpublished':False}
    # Alternation direction is not documented; corroboration chooses between candidates.
    options=list(dict.fromkeys([normalize(blocks[::2]),normalize(blocks[1::2])]))
    return {'candidates':options,'updated':'','unpublished':False}

def city_scope(html,target,today):
    page=plain(html)
    label=f'{target.day} {MONTHS[target.month]}'
    if target==today:
        match=re.search(r'Сьогодні[, ]+(\d{1,2}\s+[А-Яа-яІіЇїЄєҐґ]+)(?:\s+(\d{4}))?',page,re.I)
        if not match or match.group(1).lower()!=label or (match.group(2) and int(match.group(2))!=target.year):return None
        rest=page[match.end():]
        # The tab label "Завтра" is NOT a date section boundary.
        finish=re.search(r'Завтра[, ]+\d{1,2}\s+[А-Яа-яІіЇїЄєҐґ]+|Графік на завтра ще',rest,re.I)
        return rest[:finish.start()] if finish else rest
    match=re.search(r'Завтра[, ]+'+re.escape(label)+r'\s+'+str(target.year),page,re.I)
    if not match:return None
    rest=page[match.end():]
    finish=re.search(r'Про графік|Часті запитання|Сьогодні[, ]+\d',rest,re.I)
    return rest[:finish.start()] if finish else rest

def parse_city_koly(html,target,today,group):
    portion=city_scope(html,target,today)
    if not portion:return None
    row=re.search(r'(?<![\d.])'+re.escape(group)+r'\b(.*?)(?=\s+\d{1,2}\.\d\b|$)',portion,re.S)
    if not row:return None
    content=row.group(1)
    if re.search('Без відключень|Відключень немає',content,re.I):return tuple()
    part=re.search(r'Немає світла:\s*(.*)',content,re.I)
    if not part:return None
    found=pairs(part.group(1))
    return normalize(found) if found else None

def parse_city_bude(html,target,today,group):
    return parse_bude_queue(html,target,today,group)


def _strict_row_value(text):
    """Only parse the leading outage list; never consume status or history times."""
    text=text.lstrip(' :')
    if re.match(r'(?:Без відключень|Відключень немає|Немає планових відключень|Світло весь день)',text,re.I):
        return ()
    one=r'\d{2}:\d{2}\s*[–—-]\s*\d{2}:\d{2}'
    found=re.match(r'('+one+r'(?:\s*[,;]\s*'+one+r')*)',text)
    if not found:return None
    try:
        ranges=pairs(found.group(1))
        # Reject invalid or dropped intervals rather than treating them as zero.
        if len(ranges)!=len(re.findall(one,found.group(1))):return None
        return normalize(ranges) if ranges else None
    except ValueError:return None


def parse_bude_queue(html,target,today,group):
    """Read dated KolyBude text even when the introduction or heading is relocated."""
    if not html or target not in (today,today+timedelta(days=1)):return None
    page=plain(html)
    label='сьогодні' if target==today else 'завтра'
    other='завтра' if target==today else 'сьогодні'
    date_pattern=r'\b'+label+r'[\s,:]+(?:пн|вт|ср|чт|пт|сб|нд|понеділок|вівторок|середа|четвер|п’ятниця|субота|неділя)?[\s,]*(\d{1,2})\s+([А-Яа-яІіЇїЄєҐґ]+)(?:\s+(\d{4}))?'
    boundary=r'(?:Графік(?:\s+по\s+чергах)?\s+на\s+'+other+r'\b|'+other+r'[\s,]+\d{1,2}\s+[А-Яа-яІіЇїЄєҐґ]+|Пошук черги за адресою|Часті запитання|Про графік)'
    row=r'Черга\s+'+re.escape(group)+r'(?![\d.])\s*:?\s*'
    outcomes=set()
    for stamp in re.finditer(date_pattern,page,re.I):
        if int(stamp.group(1))!=target.day or stamp.group(2).lower()!=MONTHS[target.month] or (stamp.group(3) and int(stamp.group(3))!=target.year):
            continue
        section=page[stamp.end():]
        finish=re.search(boundary,section,re.I)
        if finish:section=section[:finish.start()]
        for match in re.finditer(row,section,re.I):
            value=_strict_row_value(section[match.end():])
            if value is not None:outcomes.add(value)
    return next(iter(outcomes)) if len(outcomes)==1 else None


def parse_powercut_city(html,target,today,group):
    """Public dated schedule table; reject wrong operator, group, date or ambiguity."""
    if not html or target not in (today,today+timedelta(days=1)):return None
    page=plain(html)
    label='сьогодні' if target==today else 'завтра'
    sections=re.split(r'Графік на (сьогодні|завтра)\b',page,flags=re.I)
    outcomes=set()
    for i in range(1,len(sections),2):
        if sections[i].lower()!=label:continue
        section=sections[i+1]
        stamp=re.search(r'(?<!\d)(\d{1,2})\s+([А-Яа-яІіЇїЄєҐґ]+)(?:\s+(\d{4}))?',section[:180],re.I)
        if not stamp or int(stamp.group(1))!=target.day or stamp.group(2).lower()!=MONTHS[target.month] or (stamp.group(3) and int(stamp.group(3))!=target.year):continue
        if 'ДТЕК Київські електромережі' not in section[:350]:continue
        section=re.split(r'Ваша черга|Питання та відповіді',section,maxsplit=1,flags=re.I)[0]
        for row in re.finditer(r'(?<![\d.])'+re.escape(group)+r'(?![\d.])\s+',section):
            value=_strict_row_value(section[row.end():])
            if value is not None:outcomes.add(value)
    return next(iter(outcomes)) if len(outcomes)==1 else None


def parse_gpv(html,target,today,group,city):
    """GPV's dated city/region table with a per-row duration checksum."""
    if not html or target not in (today,today+timedelta(days=1)):return None
    page=plain(html)
    locality='у Києві' if city else 'у Київській області'
    heading=r'Графік відключень\s+'+locality+r'\s+на\s+(сьогодні|завтра)\s*,\s*(\d{1,2})\s+([А-Яа-яІіЇїЄєҐґ]+)(?:\s+(\d{4}))?'
    label='сьогодні' if target==today else 'завтра'
    outcomes=set()
    for stamp in re.finditer(heading,page,re.I):
        if stamp.group(1).lower()!=label or int(stamp.group(2))!=target.day or stamp.group(3).lower()!=MONTHS[target.month] or (stamp.group(4) and int(stamp.group(4))!=target.year):continue
        section=page[stamp.end():]
        finish=re.search(heading+r'|Останні зміни|Інший оператор|Питання та відповіді',section,re.I)
        if finish:section=section[:finish.start()]
        # A visible queue row has a time list followed by its total, not the
        # similarly named address links, clock, or historical change cards.
        row=r'(?<![\d.])'+re.escape(group)+r'(?![\d.])\s+'
        period=r'\d{2}:\d{2}\s*[–—-]\s*\d{2}:\d{2}'
        value_pattern=r'('+period+r'(?:\s*[,;]\s*'+period+r')*|Без відключень|Відключень немає|Світло весь день)\s*·?\s*(\d+)\s*год(?:\s+(\d+)\s*хв)?'
        for m in re.finditer(row+value_pattern,section,re.I):
            value=_strict_row_value(m.group(1))
            if value is None:continue
            declared=int(m.group(2))*60+int(m.group(3) or 0)
            if declared==sum(minutes(b)-minutes(a) for a,b in value):
                outcomes.add(value)
    return next(iter(outcomes)) if len(outcomes)==1 else None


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
            if key=='home' and not entry.get('local_report'):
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

def main():
    now=datetime.now(KYIV);today=now.date();tomorrow=today+timedelta(days=1)
    try: old=json.loads(STATE.read_text(encoding='utf-8'))
    except (FileNotFoundError,ValueError): old={'days':{},'logs':[]}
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
    OUTPUT.write_text(json.dumps(payload,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('Checked:',now.isoformat(timespec='minutes'),[(d,e['status'],e['outages']) for d,e in days.items()])
    for key,loc in payload['locations'].items():
        for target in (today,tomorrow):
            e=loc['days'][target.isoformat()]
            print('SOURCE_AUDIT',key,target.isoformat(),e['status'],json.dumps(
                {name:{'status':r['status'],'outages':r.get('outages'),'recent_checks':r.get('recent_checks',[])}
                 for name,r in e['source_reports'].items()},ensure_ascii=False))
    if errors:print('Warnings:',errors,file=sys.stderr)
if __name__=='__main__':main()
