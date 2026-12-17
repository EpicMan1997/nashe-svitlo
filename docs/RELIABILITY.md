# Пріоритети розвитку від 17.12.26

1. Телеметрія за пріоритетом DELTA Pro 3 (Дача ≥99%), PowerOcean (Дім ≥95%), RIVER 2 (свіжість потужності), DELTA 2 (Соловки ≥90%). Покриття рахувати за 7 завершених діб.
2. Відмовостійкість і відтворюваність приватного колектора, резервні джерела.
3. Щоденна повна копія v2 і автоматична перевірка відновлення.
4. Точність визначення стану мережі при перемиканнях, малому навантаженні й повному заряді.
5. Моніторинг деградації кожної станції та перевірка доставки сповіщень.
6. Відображення повноти спостережень поруч із відповідністю плану.
7. Затримки публікації графіків, перевірка відповідності групи Дому.
8. Стійкість архіву до конфліктів, збоїв і тривалого накопичення.
9. Швидкість першого відкриття без кешу.
10. Відновлення PWA після фону на фізичному iPhone.
11. Обсяг історії та кількість запитів API.
12. Рефакторинг великих серверних модулів.
13. Інтеграційні тести.
14. Оформлення репозиторію для портфоліо.
15. Приватність історії після стабілізації мережі зі збереженням погодженого публічного доступу до того часу.

## Діагностика пропусків

Кожна успішна перевірка знімка в Live availability and freshness виводить шість рядків `HISTORY_QUALITY`. Для кожної локації є попередня доба за Києвом і завершені хвилини поточної. Поле `gap_boundaries` групує невідомі хвилини між однаковими станами, між різними та без однозначних меж. `with_contact` враховує лише позитивні свідчення зв’язку. Нуль можливий і за відсутності даних про зв’язок. Нових запитів до станцій немає.

## Закладка 17.12.26, пункт 1

Перевірено 36 записів локацій за добу. За 10–16 грудня на Дачі 142 невідомі хвилини між різними станами і 125 між однаковими. З останніх 113 припали на 13 грудня. За 16 грудня всі 27 хвилин лежать між різними станами.

Далі зіставити сім проміжків за 16 грудня з часовими позначками вимірів та логікою cloudflare/ecoflow/actual.mjs. Окремо перевірити 13 грудня. Межі проміжку не доводять причини втрати вимірів. Не відновлювати стан лише за сусідніми значеннями.

## Відтворення перевірки

Запустити Python 3 з кореня репозиторію. Розрахунок використовує сім послідовних архівних дат для кожної локації. Пропущена дата перериває перевірку.

```python
import json
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

def gaps(row):
    counts = Counter()
    end, previous = 0, None
    for start, stop, state in row["segments"]:
        assert end <= start < stop <= row["day_minutes"]
        if previous is None:
            kind = "edge"
        elif "3" in (previous, state):
            kind = "generator"
        elif previous == state:
            kind = "same"
        else:
            kind = "transition"
        if start > end:
            counts[kind] += start - end
        end, previous = stop, state
    counts["edge"] += row["day_minutes"] - end
    assert sum(counts.values()) == row["unknown"]
    return counts

archive = json.loads(Path("state/actual_history.json").read_text())
for location, rows in archive["locations"].items():
    last = date.fromisoformat(max(rows))
    week = [rows[(last - timedelta(days=i)).isoformat()] for i in range(7)]
    totals = sum((gaps(row) for row in week), Counter())
    minutes = sum(row["day_minutes"] for row in week)
    print(location, last, round(100 * (1 - sum(totals.values()) / minutes), 2),
          dict(totals), dict(gaps(week[0])))
```
