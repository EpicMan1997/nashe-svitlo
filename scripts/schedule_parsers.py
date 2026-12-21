"""Date- and queue-scoped parsers shared by regional and city schedules."""
import json
import re
from datetime import timedelta

from bs4 import BeautifulSoup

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


def parse_powercut_city(html,target,today,group,*,text_only=False):
    """Public dated schedule table; reject wrong operator, group, date or ambiguity."""
    if not html or target not in (today,today+timedelta(days=1)):return None
    page=html if text_only else plain(html)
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


def parse_gpv(html,target,today,group,city,*,text_only=False):
    """GPV's dated city/region table with a per-row duration checksum."""
    if not html or target not in (today,today+timedelta(days=1)):return None
    page=html if text_only else plain(html)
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
