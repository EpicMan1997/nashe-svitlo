"""A dated DTEK building plan is evidence for one date, never a queue assignment."""
from datetime import date

from schedule_parsers import parse_gpv, parse_powercut_city, plain

# Only the time ranges on the operator's chart. No address or customer fields.
HOME_PLANS = {
    date(2026, 12, 21): (("00:00", "00:30"), ("07:30", "12:30"), ("16:00", "22:30")),
}


def matching_rows(target, today, gpv_page, powercut_page):
    """Intersect the two already downloaded daily tables without new requests."""
    expected = HOME_PLANS.get(target)
    if expected is None or not gpv_page or not powercut_page:
        return ()
    gpv, powercut = plain(gpv_page), plain(powercut_page)
    return tuple(row for row in (f"{i}.1" for i in range(1, 61))
                 if parse_gpv(gpv, target, today, row, True, text_only=True) == expected
                 and parse_powercut_city(powercut, target, today, row, text_only=True) == expected)


def address_entry(target, rows):
    # Cross-check the intervals, not the address. A matching row can be shared
    # by many buildings. Never borrow the other days from a matching row.
    plan = HOME_PLANS[target]
    return {
        "date": target.isoformat(), "status": "normal" if rows else "preliminary",
        "outages": [list(interval) for interval in plan],
        "address_plan": True, "source_updated": "",
        "url": "https://www.dtek-kem.com.ua/ua/shutdowns",
        "sources": ["GPV", "Powercut"] if rows else ["ДТЕК"],
        "detail": "Графік будинку" if rows else "Очікуємо незалежне підтвердження",
    }
