"""Resolve conflicting plans, retain evidence and record transitions."""
from collections import defaultdict
from datetime import timedelta
import json

from schedule_parsers import normalize

BEZ = 'https://bezsvitla.com.ua/kyivska-oblast/pirnivska-hromada/visa-dubecna/grafik-na-'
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
