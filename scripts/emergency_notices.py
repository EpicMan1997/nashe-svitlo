"""Evaluate dated DTEK notices and the regional fallback independently."""
from datetime import datetime, timedelta
import re
from zoneinfo import ZoneInfo

from bs4 import BeautifulSoup

from schedule_parsers import MONTHS, parse_kyivshchyna, parse_mapasvitla, plain

KYIV = ZoneInfo('Europe/Kyiv')
MAP_REGION = 'https://mapasvitla.com.ua/kyivska-oblast/dtek-krem/3.1'
KYIVSHCHYNA = 'https://kyivshchyna.info/hrafik-vidkliuchen-svitla-kyivska-oblast/'
GPV_REGION = 'https://gpv-ua.com/kyivska-oblast'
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


def scheduled_again(alert, now, pages):
    """Only supersede an old partial incident with explicit, dated queue evidence."""
    if alert.get('level') != 'partial' or alert.get('source_type') == 'regional_pages':
        return False
    try:
        published = datetime.fromisoformat(alert['published_at'])
        if published.tzinfo is None or now - published <= EMERGENCY_FALLBACK_AGE:
            return False
        today = now.astimezone(KYIV).date()
        if published.astimezone(KYIV).date() >= today:
            return False
        region = pages.get('Київщина.info')
        if not region or any(regional_emergency_notice(v, k) for k, v in pages.items()):
            return False
        heading = (f'Графік відключення світла в Київській області: сьогодні, '
                   f'{today.day} {MONTHS[today.month]} Відключення за графіком діють')
        if heading.casefold() not in plain(region).casefold():
            return False
        plan = parse_kyivshchyna(region, today, today)
        other = parse_mapasvitla(pages.get('Карта світла'), today, today, '3.1')
        return plan is not None and other['candidates'] == [plan]
    except (KeyError, TypeError, ValueError):
        return False


def select_regional_emergency(parsed, previous, now, fetched, pages):
    official = select_emergency(parsed, 'dacha', previous, now, fetched)
    # A location-specific explicit official cancellation takes precedence.
    if 'dacha' in parsed and parsed['dacha'] is None:
        return None
    if official and scheduled_again(official, now, pages):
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
