# Reading the energy dashboard

The dashboard answers three separate questions. What does the utility schedule say? What has a battery actually reported? What can be inferred about supply at this location? Only the last two depend on the telemetry gateway.

## Request path

1. The [browser configuration](../site/ecoflow-live-config.json) selects worker polling. The [transport](../site/ecoflow-live.js) requests a shared snapshot. If an eligible station is unavailable it can also read the scheduled Pages snapshot. A first usable response can reach the dashboard before the backup request finishes.
2. The [gateway](../cloudflare/ecoflow/worker.mjs) coordinates upstream reads and storage. Its [source selection](../cloudflare/ecoflow/readings.mjs) prefers a complete MQTT sample, then a complete eligible official API sample. A private collector handles MQTT outside this repository. The [collector notes](../cloudflare/COLLECTOR.md) describe how the deployed version is checked.
3. The [inference rules](../cloudflare/ecoflow/actual.mjs) classify intervals by location. Gaps are retained. The [history exporter](../scripts/actual_history.py) archives observations separately from forecasts.

The browser does not open an MQTT session. Older notes describe an experimental event stream. The production configuration has no stream URL.

## Freshness and confidence

| Signal | Rule | What the user sees |
| --- | --- | --- |
| DELTA Pro 3 | Check charge and the input/output pair independently. Compare duplicates only at the same measurement time. | A matching incomplete duplicate cannot erase a complete packet. A new measurement cannot borrow earlier watts. |
| PowerOcean | Charge has its own observation time. A verified separate reading may be displayed for up to four minutes. | “Заряд · окремий вимір” accompanies independent power. “Тільки заряд” means power is missing. A historical charge alone cannot enable a forecast. |
| RIVER 2 | A retained watt pair keeps its original timestamp. A newer charge may outlive that pair. | “Попередній вимір” includes the original time. Missing watts are distinct from zero. Incomplete power disables runtime estimates. |

The gateway limits MQTT readings to 240 seconds and official API readings to 150 seconds. A published fallback is separately labeled and may be displayed for up to 25 minutes. Its age does not establish a current grid state. The [UI renderer](../site/ecoflow.js) distinguishes readings, temporary delays and historical values.

## Comparing outage durations

«Збіг із графіком» compares the states of the Plan and Fact bars for each elapsed quarter of an hour. Sampling minute 7 of each 15-minute interval is equivalent to rounding both switching times and the current cursor to the nearest quarter. The percentage turns red below 90% only when the displayed difference also shows less light than planned. An outage that starts and ends one quarter late changes two slots, even when its duration is unchanged.

The signed difference is scheduled outage time minus displayed outage time. Green means more time with power and red means less. Equal totals have no extra label. For a single differing quarter, the 10-minute noise threshold still applies. Multiple shifted edges can cancel in minute-level data, so the visible quarters determine the result. At 21:25 on December 17 the example with three differing quarters gives 97% agreement and 15 minutes more with power.

Bounded estimates drawn on the timeline count as displayed. Default green backgrounds without evidence, unknown time and generator use do not count toward agreement. For gaps, the duration label reports only the minimum gain or loss guaranteed even if every missing slot had the opposite state. Generator use disables the difference. Unconfirmed schedules, emergency restrictions, address conflicts and clock changes disable both comparisons.

Labels, details and history use quarter-hour durations. Historical segment boundaries are rounded on a copy for display. The minute archive, live status countdown and telemetry timestamps are unchanged.

## Diagnosing a gap

- [Live availability](../.github/workflows/live-status.yml) retries a missing DELTA Pro 3 when neither charge nor power is current. Other stations cannot conceal this failure.
- [Signal summaries](../scripts/check_powerocean_health.py) compare the collector and gateway only for matching collection cycles. An unverified pair provides no evidence that the gateway dropped data.
- [Telemetry audits](../scripts/audit_telemetry_health.py) distinguish HTTP responses, collection cycles and distinct measurement timestamps. For example, four requests with the same clock are evidence of one measurement. The three endpoints are read concurrently. When collector and gateway clocks diverge, the audit retains the paired RIVER 2 evidence and checks PowerOcean charge against its own latest reading.
- [Regression tests](../tests/ecoflow-live.test.cjs) simulate missing and conflicting fields. The [interactive case study](../site/case-study/) demonstrates how a gap affects agreement using synthetic data.

The audit counts consecutive unknown minutes within each Kyiv day. A gap may cross UTC midnight. Generator use ends a gap. For gaps of at least 30 minutes, the report shows their combined duration and how many of those minutes had confirmed device contact. High contact suggests checking classification first. Missing contact evidence can also mean missing coverage records. These counts never change the archive or extend freshness limits.

Public diagnostics must never contain credentials, identifiers or raw household readings. See the [security policy](../SECURITY.md) for the public data boundary.

## Release boundaries

The [Pages workflow](../.github/workflows/refresh.yml) publishes the application. The [gateway deployment](../.github/workflows/deploy-supply-inference.yml) is separate. Confirm the active gateway version and deployment metadata after a gateway change. Never infer gateway activation from a successful Pages build.

## PowerOcean health signals

The scheduled health report lists charge and power separately. For power the collector can report a recent battery field or a complete grid, home and solar group. The gateway check accepts signed battery watts or the complete input, output and solar balance with a known operating state. Estimated and charge-only packets are excluded. MQTT expires after 240 seconds and the official API after 150 seconds. A retained packet keeps its original timestamp. Different collection cycles remain unverified. Logs contain aggregated states.

## Solovky history diagnostics

A contact minute means the gateway recorded station coverage. It does not establish mains supply. The audit counts uninterrupted contact runs inside unknown intervals separately from total contact minutes. A missing contact flag, a recorded supply minute or Kyiv midnight ends a run.

The live probe counts retained responses separately. For distinct fresh DELTA 2 samples, `current_evidence` groups only observations whose timestamp matches the latest history cursor. `history_caught_up` requires seeing that exact timestamp after a lag. A cursor that skips past it does not prove ingestion. These short observations cannot explain earlier gaps or authorize backfilling.

## Independent measurement clocks

`MEASUREMENT_PROGRESS` counts the first direct observation as a baseline, then compares each device timestamp to the latest direct observation for that field. An older packet cannot move the reference clock backwards. Repeated clocks, cached responses, separate SOC readings, fallback data and missing fields are counted separately. A baseline establishes availability only. It cannot prove that a sensor is updating.

The report orders cycles by collector time. DELTA Pro 3 charge and power have separate clocks. RIVER 2 power needs a matching collector report with both fields. A cycle missing either side of the audit is counted under `unpaired`. No additional network requests are made.

### Межі прогалин

У звіті ACTUAL_HISTORY_QUALITY поле gap_boundaries розподіляє невідомі хвилини за станами перед і після прогалини. Однакові стани дають same_state, різні дають between_changes, межа доби або генератор дають unresolved. Кожна група містить загальну кількість хвилин і підмножину зі зв’язком. Навіть однакові сусідні стани не виключають короткого перемикання. Звіт не змінює історію.

### Час формування відповіді шлюзу

Моніторинг PowerOcean звіряє час заряду з часом формування пакета, якщо шлюз передав emittedAt. Пізніший вимір не може підтвердити заряд у попередньому пакеті. За наявності окремого придатного виміру він лишається доступним. Пакет із позначкою retained та прямий показ із резервного API отримують окремі категорії й не просувають лічильник нових MQTT-вимірів.

Для RIVER 2 моніторинг окремо попереджає про збережену пару потужностей у межах строку свіжості. Підтвердити нову пару від збирача можна лише після звірки циклів. Журнал не містить значень заряду, потужності або ідентифікаторів пристроїв.

## PowerOcean contact in gateway v32

The gateway derives the home contact mask from stored power and charge observations. It uses their measurement times, including an independently timed charge, and joins consecutive observations up to four minutes apart. A repeated timestamp cannot extend coverage. The first pass uses the available UTC days already read for replay. Later passes include 23 minutes to accommodate delayed observations. A missing mask before rollout provides no evidence of a disconnect.

Only the contact mask and the latest contact timestamp are added to the public history. Supply, generator exclusions, withdrawn inferences and confidence thresholds stay independent. The scheduled monitor compares unknown minutes with this mask under `HISTORY_QUALITY`. A measurement can establish contact even if the available signals cannot establish the supply state.

## Діагностика за циклами збору

`CYCLE_DIAGNOSTICS` використовує ті самі цикли, що й `COLLECTOR_GATEWAY_PATHS`. Для кожного часу збору береться остання узгоджена пара відповідей збирача і шлюзу. Коли пари немає, використовується остання відповідь шлюзу, а шлях RIVER 2 позначається як `unverified`. Різні цикли можуть містити той самий вимір. Просування часу вимірів перевіряйте в `MEASUREMENT_PROGRESS`.

Для PowerOcean знаменник `po_unknown` включає лише свіжі пакети MQTT з полями потужності та явним `supplyMode=0`. Оцінки, збережені пакети й записи без потужності виключено. `po_stuck_pct_of_unknown` показує частку позначок шлюзу `power-stuck` у цій вибірці. За порожньої вибірки результат дорівнює `null`. До v32 включно цю позначку міг спричинити збій читання історії. З v33 збої історії мають позначку `history-unavailable`, відсутність виміру з відповідним часом отримує `no-matching-sample`. Обидва випадки входять до знаменника, але не до кількості `power-stuck`. `po_unknown_by_soc` групує ті самі цикли за причиною та незалежною перевіркою свіжості заряду. Ці частки не можна переносити на хвилини архіву.

Ключі `river_pair_age` містять стан полів збирача, стан пари на шлюзі, вік старшого поля збирача на час звіту та стан пакета шлюзу. Наприклад, `present/missing/0-120s/expired` означає, що обидва поля збирача мали вік до двох хвилин, а пакет шлюзу вже перевищив 240 секунд. Відсутній пакет, неповна пара та прострочений пакет обліковуються окремо.

### Перевірка кешу RIVER 2

Крок `Verify PowerOcean telemetry pipeline` у [регулярній перевірці](../.github/workflows/emergency-monitor.yml) також виводить `CYCLE_DIAGNOSTICS` з уже отриманих відповідей. Він бачить один цикл. Детальний аудит об’єднує повторні читання за часом збору. Для порівняння окремих запусків вибирайте перевірки з неперетинними вікнами збору. Граничний вік циклу становить 360 секунд. Не додавайте до вибірки детальний аудит, який охоплює ті самі цикли.

У `river_delivery` після станів збирача і шлюзу йдуть три ознаки.

1. Поля потужності в поточному звіті збирача за списком `river2.missing`. `both` означає обидва поля, `partial` одне, `neither` жодного. Звіт без списку має позначку `unreported`.
2. Оцінка віку старшого поля на час перевірки. До віку з `fieldCacheStatus` додається час від `lastAttemptAt`. Межа становить 240 секунд. Це діагностична оцінка, яка не впливає на строк дії пакета.
3. Порівняння часу повного кешу збирача `cachedUpdatedAt` та пакета MQTT на шлюзі. Збіг часу позначається як `same-clock`. Він сам по собі не доводить надходження нової пари.

Наприклад, `present/available/neither/within-ttl/same-clock` означає, що пара доступна в межах TTL, її час збігається з кешем і збирач не підтвердив жодного нового поля. За різних циклів уся комбінація позначається як `unverified`.

### Додаткова перевірка під час оновлення графіків

Після обробки архіву в `refresh` крок `Sample telemetry after archive handling` запускає `scripts/refresh_telemetry.py`. Це дає додаткову вибірку під час зовнішніх запусків `workflow_dispatch`, навіть якщо GitHub затримує власний розклад. Затримка зовнішнього запуску теж можлива.

Скрипт одночасно читає знімок шлюзу та звіт збирача, по одному запиту без повторів. `SIGNAL_STATES` і `CYCLE_DIAGNOSTICS` використовують спільні правила моніторингу. `SOLOVKY_SAMPLE` показує тип спостереження DELTA 2 та його положення відносно останнього запису історії. При недоступності збирача оцінки шлюзу залишаються, а порівняння позначаються як `unverified`. Застарілий знімок дає попередження без нового циклу. Крок не пише файлів і не змінює результат публікації. Для підрахунку незалежних циклів беріть одиночні звіти з інтервалом понад шість хвилин і не додавайте паралельні аудити за той самий час.

### Тривалі пропуски DELTA Pro 3

Починаючи з v33, у відповіді `/actual` є зведення `dp3ContactGaps24h`. У журналі refresh його видно як `DP3_CONTACT_GAPS_24H`. Вікно охоплює останні 1 440 завершених хвилин. Сусідні звіти перекриваються, їх не можна додавати. Рахуються серії від десяти хвилин поспіль, у яких є зв’язок та явно невідомий стан мережі. Пропущений блок історії не є такою серією.

Приватна історія зберігає лише категорію виміру за хвилину UTC для поточної та попередньої дати UTC. Повторна часова позначка ігнорується. У зведенні `classified` означає рішення для одного виміру, яке ще не дало підтвердженої хвилини. `idle` і `low_load` розрізняють неоднозначні виміри у спокої та за малого навантаження. `partial` означає неповну або невалідну пару, `other` решту неоднозначних вимірів, `mixed` різні категорії за одну хвилину. `untagged` включає хвилини між вимірами і час до розгортання. Цю категорію не можна зараховувати до жодної причини.

Зведення перераховується за поточною історією із виключеннями генератора. Подальше підтвердження стану може скоротити пропуск. Категорії не визначають живлення, не входять до `/snapshot` і не копіюються у v2.

## Контроль деградації після публікації

`refresh_telemetry.py` використовує наявний знімок для восьми станцій. У попередженнях Actions окремо видно пропущені поля, повторно використані дані та розбіжності. Для PowerOcean ознака `power-stuck` незалежна від наявності заряду. Для DELTA 2 на Соловках опитування резервного API не підтверджує час спостереження мережі. Попередження не змінюють архів і не блокують публікацію графіка.

Аудит телеметрії перевіряє журнал шлюзу за останні 24 години. `TELEGRAM_EVIDENCE` містить лише перелік знайдених статусів та кількість недоступних запитів. Вибірка обмежена 100 подіями на запит. `sent` підтверджує прийняття штатного повідомлення API Telegram. `edited` стосується попереднього допису. Жоден статус не доводить отримання сповіщення на телефоні. Відсутність запису не доводить збій. Перевірка не надсилає повідомлень.

### Потужність DELTA Pro 3 без заряду

У v34 для Дачі, як і для Соловків, шлюз може передати в історію два поля потужності з одного приватного пакета, коли немає заряду. Пакет мусить мати власний час і хоча б одне додатне значення. Оцінки, повторно використані показники та часткові пари відхиляються. Резервна картка не надає заряду або часу для цього рішення. Для Дачі збережено п’ятихвилинне підтвердження, перевірку віку, виключення генератора й чинні правила малого навантаження. Відсутні виміри не заповнюються планом.

У `SIGNAL_STATES` для `po_watts` позначка `frozen` означає, що шлюз отримав коректні поля в межах TTL, але не може підтвердити стан через `power-stuck`. Це окреме попередження. Час виміру не поновлюється. Після закінчення TTL діє звичайна перевірка відсутніх даних.

### Короткі пропуски DELTA Pro 3 під час перемикань

З v35 шлюз у відповіді `/actual` повертає `dp3ShortTransitions24h`. Журнал refresh виводить ці дані як `DP3_SHORT_TRANSITIONS_24H`. Вікно охоплює 1 440 завершених хвилин. Повторні звіти перекриваються. Враховуються лише пропуски від 1 до 9 хвилин із підтвердженим зв’язком у кожній хвилині, оточені різними автоматично визначеними станами всередині вікна. Межі генератора, ручні підтвердження й незавершені пропуски виключено.

Кожна група містить кількість пропусків `gaps` і їхню сумарну тривалість `minutes`. Для розбору потрібні позначки класифікованих вимірів у першій та останній хвилинах пропуску. За відсутності однієї з них або для однохвилинного пропуску використовується `unresolved`.

- `edge_pair` має позначки лише на краях. Наприклад, виміри о 10:00:15 та 10:02:15 з різними станами залишають три неповністю визначені хвилини після підтвердження обох серій. Точний момент перемикання невідомий.
- `extra_classified` має також класифіковані виміри всередині. Окремий вимір може не дати підтвердженої серії.
- `idle`, `low_load`, `partial`, `other` описують одну категорію внутрішніх вимірів, `mixed` поєднує різні категорії.

Відсутність позначки всередині не доводить відсутності зв’язку. Зведення не змінює історію. Пакет DELTA Pro 3 або DELTA 2 на Соловках з ознакою `retained` не просуває час спостереження, не підтверджує стан і не перериває чинну серію.

### Короткі пропуски між однаковими станами та інтервали DELTA 2

З v36 поле `dp3ShortSameState24h` і запис `DP3_SHORT_SAME_STATE_24H` використовують ті самі категорії, що й для перемикань, але обидві автоматичні межі мають однаковий стан. Збіг меж не виключає короткого вимкнення. Пропуск залишається невідомим.

Поле `delta2Intervals` та запис `DELTA2_INTERVALS` рахують інтервали між послідовними унікальними вимірами DELTA 2, прийнятими для обліку зв’язку. Інтервал належить годині другого виміру. Пороги у секундах становлять ≤120, понад 120 до 240 включно та понад 240. Остання категорія перевищує дозволений розрив підтвердження. Повторені та застарілі пакети не враховуються. Вимір без придатних даних зв’язку розриває пару.

Звіт охоплює поточну годину UTC та 23 попередні й доступний від 10 інтервалів. Першу добу після запуску доступне часткове вікно. Звіти перекриваються. Це кількість інтервалів, а не тривалість втрати зв’язку. Поки станція мовчить, поточний розрив ще не потрапляє у звіт.

### Підтвердження прийняття Telegram

З v37 приватний журнал планового запуску містить один JSON без часу виміру, значень станції, тексту, ідентифікатора повідомлення чи одержувача. Ознака `recentSend` вимагає збереженого додатного номера повідомлення від успішного надсилання тому самому одержувачу за останні 24 години на момент запуску. Редагування не поновлює час надсилання.

У `TELEGRAM_EVIDENCE` значення `stored_ack_at_tick` позначає таке збережене підтвердження у вибірці. Це не нове надсилання та не доказ доставки на телефон. Той самий запис може потрапляти в кілька перевірок. Помилки й повторні спроби звітуються окремо, навіть за наявності попереднього успіху. Аудит не ініціює повідомлень.

### DELTA 2 (Дача, головний роутер)

Окремі `DACHA_ROUTER_CYCLES` у звіті моніторингу групують повторні
перевірки за одним циклом колектора. Відсутню пару потужності не
вважаємо нульовою. `DACHA_ROUTER_SYNTHETIC` тестує повну, нульову,
часткову та прострочену пару в приватній реалізації.

`scripts/collector_router_window.py` перевіряє кандидат зміни лише в
пам’яті Actions: якщо роутер уже передав SOC, але ще не передав обидва
поля потужності, не завершувати цикл достроково. Існуюча гранична
тривалість 70 секунд, TTL, правила часу даних та інші станції незмінні.
Результат `ROUTER_WINDOW_CANDIDATE` є лише відбитком перевіреного
кандидата, а не підтвердженням його активації. Потрібна окрема
перевірка реальних циклів після розгортання.

21.12.26: [живий аудит 52](https://github.com/EpicMan1997/nashe-svitlo/actions/runs/50888438472)
зафіксував відсутність обох полів у двох із трьох незалежних
циклів роутера. У цих циклах повна пара надходила до шлюзу з MQTT
або резервного джерела. Для трьох станцій синтетична повна пара
помилково позначалася як відсутня: тест подавав лише сирий пакет,
не нормалізований кадр. Тест тепер вимагає успішної повної та нульової
контрольної пари, інакше результат не можна використовувати для
розгортання. Причину пізнього або відсутнього пакета ще не встановлено.

21.12.26: кандидат за SHA з попереднього аудиту активовано у
[виконанні 50891728182](https://github.com/EpicMan1997/nashe-svitlo/actions/runs/50891728182).
Маркер `routerWindowVersion:1` активний. Перевірено робочі контролі
обох станцій Дачі та RIVER 2, існуючий тест PowerOcean, порівняно
результати до і після для DELTA 2 Соловків (її позитивний контроль
ще не проходить, тому це не доказ працездатності тієї моделі).
`collector.router-window.json` зберігає попередній і новий відбитки;
автоматичний крок активації видалено після успішного розгортання.

Штатний refresh також пише `DACHA_ROUTER_SAMPLE` за вже отриманими
двома відповідями, без додаткових запитів. `cycle` є позначкою часу
циклу колектора у секундах UTC, а не годинником окремого виміру.
Для добової перевірки групувати за `cycle` і враховувати лише
збіг годинників зі звітом колектора (`window_version:1`).
`delivery` розрізняє неповний пакет, MQTT, резервне джерело та
недоступність. Заряд, вати і серійні номери у рядку відсутні.

## Home reserve (gateway v52, dashboard 1.7.3)

PowerOcean runtime uses the nominal energy above the configured 10% reserve, with the existing efficiency factor. A reading of 10% alone does not establish an outage. After an outage within the preceding 20 minutes, the gateway checks for idle battery flow with negligible grid and solar power. Alternatively, it can infer a stop from a last observation at 10% if PowerOcean goes silent for 5 to 15 minutes while another device is reporting. A later grid observation prevents that inference.

The live card shows the last percentage. The outage projection is separate from raw observations and does not renew their timestamps. Grid return, a rise above reserve or further discharge ends the reserve state. The 0% and 1% depletion rules still apply if the battery continues discharging. The reserve is a site setting for Home only.
