"""Contract checks for the unauthenticated, read-only EcoFlow prototype."""
from pathlib import Path
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from harden_app_shell import assemble_html

HTML = assemble_html((ROOT / "site/index.html").read_text(encoding="utf-8"))
JS = (ROOT / "site/ecoflow.js").read_text(encoding="utf-8")
CSS = (ROOT / "site/ecoflow.css").read_text(encoding="utf-8")
SW = (ROOT / "site/sw.js").read_text(encoding="utf-8")


class EcoFlowPreviewContract(unittest.TestCase):
    def test_all_four_locations_are_listed(self):
        for key in ("dacha:", "home:", "solovky:", "naumenky:"):
            self.assertIn(key, JS)
        for name in ("DELTA Pro 3", "DELTA 3 Plus", "RIVER 3 Wireless",
                     "PowerOcean", "RIVER 2", "Додаткова батарея DELTA 2", "Smart Extra Battery DELTA Pro 3"):
            self.assertIn(name, JS)
        self.assertEqual(JS.count("capacityWh: 4096"), 2)
        self.assertEqual(JS.count("capacityWh: 1024"), 5)
        self.assertEqual(JS.count("capacityWh: 286"), 1)
        self.assertEqual(JS.count("capacityWh: 256"), 1)
        self.assertEqual(JS.count("capacityWh: 5000"), 1)

    def test_disconnected_device_values_are_not_claimed_as_live(self):
        self.assertIn('id="eco-status-detail">Очікуємо дані', HTML)
        self.assertIn("Очікуємо реальні показники EcoFlow API", HTML)
        panel = HTML.split('<section class="eco-shell"', 1)[1].split('</section>', 1)[0]
        self.assertTrue(panel)
        self.assertIn("const demoInventory = Object.freeze({", JS)
        self.assertIn("monitoredDevices(key,place.devices)", JS)
        self.assertNotIn("inventory = demoInventory;\n      return;", JS)
        self.assertNotRegex(JS, r"\bfetch\s*\(|XMLHttpRequest|WebSocket")
        self.assertNotIn("adminControls(", JS)

    def test_mobile_header_is_compact_and_sections_are_side_by_side(self):
        self.assertIn("main>header .clock-view{display:contents}", CSS)
        self.assertIn("main>header .clock-view .view-switch{grid-column:2;grid-row:1", CSS)
        self.assertIn("main>header .clock-view #clock{grid-column:1/-1;grid-row:2", CSS)
        self.assertIn("font-size:clamp(19px,5.3vw,24px)", CSS)

    def test_paired_ecoflow_card_collapses_pack_details_but_keeps_live_stats(self):
        self.assertIn("const expandedCards = new Set()", JS)
        self.assertIn('class="eco-card-details" data-eco-card', JS)
        self.assertIn("data-eco-card=", JS)
        self.assertIn("Склад системи", JS)
        self.assertIn("energyStats(main, capacityWh, soc)", JS)
        self.assertIn(".eco-card-details>summary", CSS)
        self.assertIn("Частина моніторингу недоступна", JS)

    def test_admin_and_fake_device_controls_are_removed(self):
        self.assertNotIn('id="ecoAdminToggle"', HTML)
        self.assertNotIn('id="eco-admin-bulk"', HTML)
        self.assertNotIn('id="eco-bulk-content"', HTML)
        self.assertNotIn('class="eco-admin-only', HTML)
        self.assertNotIn('adminControls(', JS)
        self.assertNotIn('powerOceanAdmin(', JS)
        self.assertNotIn('adminDraft', JS)
        self.assertNotIn('setAdminMode(', JS)
        self.assertNotIn('renderBulkPanel(', JS)
        self.assertIn("if (!root) return;", JS)
        self.assertIn('id="eco-generator-guide"', HTML)

    def test_capacity_average_is_weighted_and_powerocean_is_known(self):
        self.assertIn("capacityWh: 5000, inverterKw: 6, systemPowerKw: 6, batteryCount: 1", JS)
        self.assertIn("function powerOceanView(d)", JS)
        self.assertIn("function powerOceanView(d)", JS)
        self.assertIn("const packs = physicalDevices(place.devices)", JS)
        self.assertIn("knownSystems.reduce((sum,d)=>sum+d.capacityWh*d.pct,0)", JS)
        self.assertIn('id="eco-location-charge-track"', HTML)
        self.assertNotIn('id="eco-capacity-strip"', HTML)

    def test_location_changer_and_pwa_integration(self):
        self.assertIn("svitlo:location-change", JS)
        self.assertIn("new CustomEvent('svitlo:location-change'", HTML)
        self.assertNotIn('href="#ecoflow"', HTML)
        self.assertIn('<section class="eco-shell"', HTML)
        for asset in ('ecoflow.css', 'ecoflow.js', 'ecoflow-live.js'):
            self.assertRegex(SW, r'"\./' + re.escape(asset) + r'\?v=[1-9][0-9]*"')


    def test_device_section_first_and_header_rearranged(self):
        self.assertLess(HTML.index(">Станції та акумулятори<"),
                        HTML.index(">Огляд батарей<"))
        self.assertIn('class="site-clock" id="clock"', HTML)
        self.assertIn('</small></button></div></div><button type="button" id="languageToggle"', HTML)
        self.assertIn('>EN</button><div class="clock-view">', HTML)
        self.assertIn('<div class="site-clock" id="clock"', HTML)
        self.assertLess(HTML.index('id="clock"'), HTML.index('id="viewMenuToggle"'))
        self.assertLess(HTML.index('id="locationMenu"'), HTML.index('id="clock"'))
        self.assertEqual(HTML.count('id="clock"'), 1)
        self.assertIn('main > header #clock', CSS)
        self.assertIn('grid-template-columns:minmax(0,1fr) max-content minmax(0,1fr)', CSS)
        self.assertIn('main > .tabs .tomorrow-tab{margin-left:auto}', CSS)
        self.assertIn('width:calc(100% - 284px)', CSS)
        self.assertIn('main > .tabs{width:100%;padding-right:14px}', CSS)

    def test_expansion_batteries_are_one_system_card(self):
        self.assertIn("parentId: 'dp3'", JS)
        self.assertIn("parentId: 'd2'", JS)
        self.assertIn("function renderDeviceGrid(devices)", JS)
        self.assertIn("const addons = new Map(", JS)
        self.assertIn("ids.has(d.parentId)", JS)
        self.assertIn("addon?systemView(display,addon):d.type==='system'?powerOceanView(display):deviceView(display)", JS)
        self.assertIn('class="eco-system eco-system-paired', JS)
        self.assertIn('class="eco-system-modules"', JS)
        self.assertIn("Заряд усієї системи", JS)
        self.assertIn("const soc = main.pct", JS)
        self.assertIn("niceWh(capacityWh)", JS)
        self.assertIn(".eco-system-modules{", CSS)
        self.assertIn("formatAutonomy(capacityWh, chargePct, outputW)", JS)
        self.assertIn("energyStats(main, capacityWh, soc)", JS)
        self.assertIn("portableCharge(main,capacityWh,true)", JS)
        self.assertIn("portableCharge(d,d.capacityWh)", JS)
        self.assertIn("remainingEnergy(capacityWh,d.pct,d)", JS)
        self.assertIn("autonomyCards(d,capWh,pct)", JS)
        self.assertIn("runtimeMinutes: value?.runtimeMinutes ?? null", JS)
        self.assertIn("solarDisclosure(main)", JS)
        self.assertIn("Smart Extra Battery", JS)

    def test_delta_pro_3_expansion_capacity_and_location_totals(self):
        # Exactly one physical 4096 Wh expansion attached to DELTA Pro 3.
        dacha = JS.split("dacha: {", 1)[1].split("home: {", 1)[0]
        self.assertEqual(dacha.count("parentId: 'dp3'"), 1)
        self.assertIn("id: 'dp3eb'", dacha)
        self.assertIn("name: 'Smart Extra Battery DELTA Pro 3'", dacha)
        self.assertEqual(dacha.count("capacityWh: 4096"), 2)
        capacities = [int(v) for v in re.findall(r"capacityWh:\s*(\d+)", dacha)]
        self.assertEqual(sum(capacities), 10526)  # 8.192 kWh DP3 system + other dacha stations
        self.assertEqual(len(capacities), 5)
        self.assertIn("const capacityWh = main.capacityWh + addon.capacityWh;", JS)
        self.assertIn("const packs = physicalDevices(place.devices);", JS)
        self.assertIn("renderDeviceGrid(place.devices)", JS)
        # PV controls must survive the change from standalone to paired system.
        self.assertIn("solarDisclosure(main)", JS)

    def test_header_alignment_and_tabs_reach_graph_end(self):
        self.assertIn("main > header .location-shell,\nmain > header #clock,\nmain > header .header-time{min-height:58px}", CSS)
        self.assertIn("main > nav.tabs{", CSS)
        self.assertIn("grid-template-columns:minmax(0,1fr) max-content", CSS)
        self.assertIn('main > nav.tabs > button[data-tab="tomorrow"]{justify-self:end;margin:0}', CSS)
        self.assertIn("main > nav.tabs{width:100%;padding-right:0}", CSS)

    def test_power_and_autonomy_are_shared_at_system_level(self):
        self.assertIn("function energyStats(d, capWh, pct)", JS)
        self.assertIn("Math.round(capacityWh*chargePct/100*0.85/outputW", JS)
        self.assertIn("Автономність", JS)
        self.assertIn("За графіком", JS)
        self.assertIn("Прогноз EcoFlow", JS)
        self.assertNotIn("Автономність: —", JS)
        self.assertNotIn("Вхід / вихід контролює основна станція", JS)
        self.assertNotIn("adminControls(", JS)


    def test_compact_location_and_space_mapping(self):
        self.assertIn('id="eco-selected-location"', HTML)
        self.assertIn('id="eco-space-name"', HTML)
        self.assertIn("name: 'Дім', space: 'Квартира'", JS)
        self.assertIn("$('eco-space-name').textContent = place.space;", JS)
        self.assertIn("eco-context-arrow", HTML)
        self.assertEqual(HTML.count('class="eco-status"'), 1)
        self.assertIn(".eco-context-space strong{color:#a5e4db}", CSS)

    def test_device_reallocation_to_dacha_and_solar(self):
        dacha = JS.split("dacha: {", 1)[1].split("home: {", 1)[0]
        home = JS.split("home: {", 1)[1].split("solovky: {", 1)[0]
        solovky = JS.split("solovky: {", 1)[1].split("naumenky: {", 1)[0]
        for name in ("DELTA Pro 3", "DELTA 3 Plus", "DELTA 2", "RIVER 3 Wireless"):
            self.assertIn("name: '" + name + "'", dacha)
        self.assertIn("parentId: 'dp3'", dacha)
        self.assertIn("space: 'Дача'", dacha)
        self.assertIn("solar: { maxW: 2600, highMaxW: 1600, lowMaxW: 1000", dacha)
        self.assertIn("currentW: 1240, highW: 820, lowW: 420, todayWh: 4800, connected: false", dacha)
        self.assertIn("pv.connected === true", JS)
        self.assertIn("Очікується підключення EcoFlow", JS)
        self.assertIn("name: 'PowerOcean'", home)
        self.assertNotIn("name: 'DELTA 3 Plus'", home)
        self.assertNotIn("name: 'RIVER 3 Wireless'", home)
        self.assertNotIn("DELTA Pro 3", solovky)
        self.assertIn("name: 'DELTA 2'", solovky)
        self.assertIn("name: 'Додаткова батарея DELTA 2'", solovky)
        self.assertIn("name: 'RIVER 2'", solovky)
        self.assertNotIn("d2second", JS)
        self.assertEqual(solovky.count("capacityWh: 1024"), 2)
        self.assertIn("selectBackupTab('ecoflow')", JS)
        self.assertIn("function physicalDevices(devices)", JS)

    def test_full_width_chart_with_inline_change_history(self):
        self.assertIn('class="card schedule-card"', HTML)
        self.assertIn('class="history history-inline"', HTML)
        self.assertIn('id="scheduleDetailsHost"', HTML)
        self.assertLess(HTML.index('id="display"'), HTML.index('class="history history-inline"'))
        self.assertLess(HTML.index('class="history history-inline"'), HTML.index('id="scheduleDetailsHost"'))
        self.assertIn("const detailsAt=html.indexOf", HTML)
        self.assertIn("$('scheduleDetailsHost').innerHTML=html.slice(detailsAt)", HTML)
        self.assertIn("document.querySelector('#scheduleDetailsHost .schedule-details')", HTML)
        self.assertIn("main > .layout{display:block;grid-template-columns:none", CSS)
        self.assertIn(".history-inline .change-comparison", CSS)
        self.assertIn("grid-template-columns:repeat(2,minmax(0,1fr))", CSS)

    def test_average_includes_all_physical_batteries(self):
        self.assertIn("function physicalDevices(devices)", JS)
        self.assertIn("device.capacityWh / device.batteryCount", JS)
        self.assertIn("const packs = physicalDevices(place.devices)", JS)
        self.assertIn("const totalWh = systems.reduce", JS)
        self.assertIn("d.capacityWh*d.pct", JS)
        self.assertNotIn("flex-grow:' + system.wh", JS)

    def test_previous_changes_counter_and_yesterday_label(self):
        self.assertIn('Минулі зміни сьогодні <span class="past-change-count">', HTML)
        self.assertIn("previousEdits.length", HTML)
        self.assertNotIn("<summary>Ще '+previousEdits.length", HTML)
        self.assertIn("$('previousTitle').textContent='Зміни і графік вчора'", HTML)
        self.assertNotIn("$('previousTitle').textContent='Зміни і графік '+yDate", HTML)
        self.assertIn(".past-change-count{", CSS)

    def test_tomorrow_aligned_to_full_width_chart(self):
        self.assertIn("main > nav.tabs{width:100%;padding-left:0;padding-right:20px}", CSS)
        self.assertIn("@media(max-width:650px){main > nav.tabs{padding-right:14px}}", CSS)
        self.assertIn('main > nav.tabs > button[data-tab="tomorrow"]{justify-self:end;margin:0}', CSS)

    def test_overall_charge_replaces_capacity_distribution(self):
        self.assertNotIn("Розподіл ємності", HTML)
        self.assertNotIn('id="eco-capacity-tooltip"', HTML)
        self.assertNotIn("capacityStrip.addEventListener", JS)
        self.assertIn('id="eco-location-charge-value"', HTML)
        self.assertIn('id="eco-location-charge-fill"', HTML)
        self.assertIn("overallTrack.dataset.level = weighted === null ? 'unknown' : level(weighted)", JS)
        self.assertIn("overallTrack.setAttribute('aria-valuenow', String(weighted))", JS)
        self.assertIn("overallTrack.removeAttribute('aria-valuenow')", JS)
        self.assertIn("weighted === null ? '0%' : weighted + '%'", JS)
        self.assertNotIn("const segmentMarkup=systems.map(d=>", JS)
        self.assertNotIn('id="eco-location-charge-legend"', HTML)
        self.assertNotIn("width:100%!important;height:100%;gap:2px", CSS)
        self.assertIn('.eco-location-charge-track[data-level="good"]', CSS)

    def test_charge_arrows_and_home_layout(self):
        self.assertIn("charging: { label: 'Заряджається', sign: '↑' }", JS)
        self.assertIn("discharging: { label: 'Розряджається', sign: '↓' }", JS)
        self.assertIn('.eco-shell[data-location="home"] .eco-devices', CSS)
        self.assertIn(".eco-shell[data-location=\"home\"] .eco-devices>.eco-powerocean", CSS)
        self.assertIn("grid-template-columns:repeat(24,minmax(0,1fr))", CSS)
        self.assertIn("grid-column:span 12", CSS)

    def test_every_battery_has_explicit_operation_state(self):
        self.assertEqual(JS.count("operation: 'discharging'"), 8)
        self.assertEqual(JS.count("operation: 'charging'"), 1)
        self.assertEqual(JS.count("operation: 'holding'"), 1)
        self.assertIn("charging: { label: 'Заряджається'", JS)
        self.assertIn("discharging: { label: 'Розряджається'", JS)
        self.assertIn("holding: { label: 'Підтримує заряд'", JS)
        self.assertIn("unknown: { label: 'Статус невідомий'", JS)
        self.assertIn("function operationBadge(device)", JS)
        system_view = JS.split("function systemView(main, addon) {", 1)[1].split("function renderDeviceGrid(devices) {", 1)[0]
        self.assertIn("operationBadge(main)", system_view)
        self.assertIn("operationBadge(d)", JS)
        for classname in ("charging", "discharging", "holding", "unknown"):
            self.assertIn(".eco-operation-" + classname, CSS)
        self.assertIn(".eco-system-part .eco-operation", CSS)
        self.assertIn(".eco-system-total > span:not(.eco-operation)", CSS)
        self.assertIn(".eco-system-total > .eco-operation-discharging{color:#fecaca", CSS)
        self.assertNotIn(".eco-system-total span{color:var(--charge)", CSS)

    def test_powerocean_wide_with_shared_system_layout(self):
        self.assertIn("function powerOceanView(d)", JS)
        self.assertIn('class="eco-powerocean charge-', JS)
        self.assertIn("eco-ocean-unified", JS)
        self.assertIn("portableCharge(d,d.capacityWh,true)", JS)
        self.assertIn("energyStats(d,d.capacityWh,d.pct)", JS)
        self.assertIn("d.powerStuck?", JS)
        self.assertIn("eco-ocean-stale-soc", JS)
        self.assertIn("d.batteryCount === 1", JS)
        self.assertIn(".eco-powerocean{", CSS)
        self.assertIn('grid-column:1/-1!important', CSS)
        self.assertNotIn("Інвертор ' + d.inverterKw", JS)

    def test_matching_archive_arrows_and_prominent_daily_counter(self):
        self.assertIn('class="past-change-label"', HTML)
        self.assertIn("Минулі зміни сьогодні", HTML)
        self.assertIn('class="archive-arrow" aria-hidden="true"', HTML)
        self.assertEqual(HTML.count('class="archive-arrow"'), 2)
        self.assertIn('class="yesterday-summary-label"', HTML)
        self.assertIn(".history-inline .archive-arrow::before", CSS)
        self.assertIn(".history-inline details[open]>summary>.archive-arrow::before", CSS)
        self.assertIn(".past-change-count{", CSS)
        self.assertIn("border:2px solid #fb7185", CSS)
        self.assertIn(".history-inline .earlier-changes>summary::after{content:none!important}", CSS)

    def test_tomorrow_flush_with_schedule_card_edge(self):
        self.assertIn("main > nav.tabs{", CSS)
        self.assertIn("box-sizing:border-box", CSS)
        self.assertIn("margin-inline:0", CSS)
        self.assertIn("padding:0", CSS)
        self.assertIn('main > nav.tabs > button[data-tab="tomorrow"]{justify-self:end;margin-right:0;margin-left:0}', CSS)
        self.assertIn("main > nav.tabs{padding:0}", CSS)


    def test_ecoflow_branding_and_fresh_pwa_assets(self):
        self.assertIn('eco-title-monogram', HTML)
        self.assertIn('<path d="M14 20H26" stroke="currentColor"', HTML)
        self.assertNotIn('stroke="#67E8F9"', HTML)
        cache = re.search(r'const SHELL_CACHE = "nashe-svitlo-static-v([1-9][0-9]*)"', SW)
        self.assertIsNotNone(cache, 'Missing versioned shell cache')
        version = cache.group(1)
        for asset, attribute in (('ecoflow.css', 'href'), ('ecoflow.js', 'src'), ('ecoflow-live.js', 'src')):
            self.assertIn(f'{attribute}="./{asset}?v={version}"', HTML)
            self.assertIn(f'"./{asset}?v={version}"', SW)
        self.assertIn("updateViaCache:'none'", HTML)
        self.assertIn('url.pathname.endsWith("/ecoflow.css")', SW)
        self.assertIn('url.pathname.endsWith("/ecoflow.js")', SW)
        self.assertIn('fetch(request, {cache: "no-store"})', SW)
        self.assertIn('caches.match(request)', SW)
        self.assertIn(".eco-title-monogram{", CSS)



    def test_expanded_overview_retains_per_battery_charge_and_capacity(self):
        self.assertIn('id="eco-overview-details"', HTML)
        self.assertIn("function metricBreakdown(kind)", JS)
        self.assertIn("device.capacityWh * device.pct / knownWh", JS)
        self.assertIn('class="eco-detail-percent" data-level="', JS)
        self.assertIn("'<div class=\"eco-detail-grid\">' + rows", JS)
        self.assertNotIn("data-eco-tooltip=", JS)
        self.assertNotIn("eco-capacity-strip", JS)

    def test_mobile_eco_cards_full_width_and_centered_clock(self):
        self.assertIn('.eco-shell[data-location="home"] .eco-devices', CSS)
        self.assertIn('grid-template-columns:minmax(0,1fr)', CSS)
        self.assertIn('grid-column:1/-1!important', CSS)
        self.assertIn('main > header .clock-view{grid-column:2', CSS)
        self.assertIn('main > header .clock-view{grid-column:1;grid-row:2', CSS)
        self.assertIn('max-width:calc(100vw - 16px)', CSS)
        self.assertNotIn('id="ecoAdminToggle"', HTML)

    def test_long_outages_have_responsive_duration_labels(self):
        self.assertIn("function outageDurationText(minutes)", HTML)
        self.assertIn("function outageDurationCompact(minutes)", HTML)
        self.assertIn("shown>=60?", HTML)
        self.assertIn("roundActualTime(b)-roundActualTime(a)", HTML)
        self.assertIn('class="outage-duration"', HTML)
        self.assertIn('duration-full', HTML)
        self.assertIn('duration-short', HTML)
        self.assertIn(".outage-duration .duration-short{display:none}", CSS)
        self.assertIn("@media(max-width:700px)", CSS)
        self.assertIn(".bar>.off{container-type:inline-size}", CSS)
        self.assertIn("@container (max-width:75px)", CSS)
        self.assertIn("@container (max-width:27px){.outage-duration{font-size:8px", CSS)
        self.assertIn("@container (max-width:19px){.outage-duration{display:none}}", CSS)
        self.assertNotIn("@container (max-width:48px){.outage-duration{display:none}}", CSS)


    def test_header_clock_has_single_section_picker_and_no_top_level_tabs(self):
        self.assertIn('class="clock-view"', HTML)
        self.assertIn('id="clock" aria-label="Час у Києві"', HTML)
        self.assertIn('id="viewMenuToggle" type="button"', HTML)
        self.assertIn('id="viewMenuLabel">Графік</span>', HTML)
        self.assertIn('id="viewMenu" class="view-menu" role="menu"', HTML)
        self.assertIn('data-site-view="schedule"', HTML)
        self.assertIn('data-site-view="statistics"', HTML)
        self.assertNotIn('class="view-tabs"', HTML)
        self.assertNotIn('id="viewSchedule"', HTML)
        self.assertNotIn('id="viewStats"', HTML)
        self.assertIn('id="scheduleLayout" role="region"', HTML)
        self.assertIn('id="seasonPanel" class="season-panel" role="region"', HTML)
        self.assertIn('id="dayTabs"', HTML)
        self.assertLess(HTML.index('id="clock"'), HTML.index('id="viewMenuToggle"'))
        self.assertLess(HTML.index('id="dayTabs"'), HTML.index('id="viewMenuToggle"'))
        self.assertIn("function switchSiteView(next)", HTML)
        self.assertIn("$('dayTabs').classList.toggle('statistics-view',stats);", HTML)
        self.assertIn("document.querySelectorAll('[data-tab]').forEach(b=>{b.hidden=stats});", HTML)
        self.assertIn("$('scheduleLayout').hidden=stats;", HTML)
        self.assertIn("$('ecoflow').hidden=stats;", HTML)
        self.assertIn("$('seasonPanel').hidden=!stats;", HTML)
        self.assertIn("$('viewMenuLabel').textContent=stats?'Статистика':'Графік'", HTML)
        self.assertIn("remembered('nashe-svitlo-active-view')==='statistics'", HTML)
        self.assertIn(".clock-view #viewMenuToggle", CSS)
        self.assertIn('main > header .clock-view{grid-column:2', CSS)
        self.assertIn('main > header .clock-view{grid-column:1/-1;grid-row:2', CSS)

    def test_season_detailed_metrics_respect_missing_data(self):
        self.assertIn('Днів із відключеннями', HTML)
        self.assertIn('Без планових відключень', HTML)
        self.assertIn('Змін графіка на день', HTML)
        self.assertIn('Найбільше змін за день', HTML)
        self.assertIn('Інтервалів відключення', HTML)
        self.assertIn('Середня довжина інтервалу', HTML)
        self.assertIn('Днів від першого запису', HTML)
        self.assertIn('loc.tracked_change_days', HTML)
        self.assertIn('class="season-extra-kpis"', HTML)
        self.assertIn('.season-extra-kpis', HTML)
        self.assertIn("function seasonCount(value){return Number.isFinite(value)?String(value).replace('.',','):'—'}", HTML)
        self.assertIn('Пропущені дні не вважаються днями без відключень', HTML)
        self.assertIn('seasonHelpDescriptions', HTML)
        self.assertIn('class="season-help-button"', HTML)
        self.assertIn('class="season-all-toggle"', HTML)
        self.assertIn('id="seasonAllMetrics"', HTML)
        self.assertIn('seasonAllExpanded=!seasonAllExpanded', HTML)
        self.assertIn('document.querySelectorAll(\'#seasonContent .season-extra-kpis\')', HTML)
        self.assertNotIn('<details class="season-extra">', HTML)

    def test_all_season_metrics_have_explanations_and_one_global_toggle(self):
        for label in ('longest','maxDaily','dailyAverage','total','outageDays','zeroDays',
                      'changesAverage','changesTotal','maxChanges','intervals',
                      'avgInterval','daysSince','coverage','method'):
            self.assertIn(label+':', HTML)
        self.assertIn("seasonHelpButton(id,title)", HTML)
        self.assertIn("seasonHelpButton('method','Методика підрахунку')", HTML)
        self.assertIn("seasonHelpButton('coverage','Підтверджені дні')", HTML)
        self.assertIn('id="seasonHelpPopover" class="season-help-popover" role="tooltip" hidden', HTML)
        self.assertIn("aria-controls=\"seasonHelpPopover\"", HTML)
        self.assertIn("String(report.season||'').replace(/^20(", HTML)
        self.assertIn("if(seasonHelpTrigger===trigger&&!pop.hidden)", HTML)
        self.assertIn("pop.style.left=Math.max(12", HTML)
        self.assertIn("closeSeasonHelp(true)", HTML)
        self.assertIn(".season-extra-kpis[hidden]{display:none!important}", HTML)
        self.assertNotIn('class="season-subtitle"', HTML)

    def test_season_extra_metrics_have_spacing_without_divider(self):
        self.assertIn('.season-extra-kpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:14px}', HTML)
        self.assertNotIn('.season-extra-kpis{margin-top:12px;border-top:', HTML)
        self.assertNotIn('.season-extra-kpis{border-top:', HTML)

    def test_season_kpis_are_colored_by_daily_duration_not_total(self):
        self.assertIn("function seasonLevel(minutes)", HTML)
        self.assertIn("minutes<=240?'low':minutes<=480?'medium':'high'", HTML)
        self.assertIn("season-kpi level-", HTML)
        self.assertIn("metric('total','Разом без світла',loc.total_minutes,'За підтвердженими графіками',true)", HTML)
        self.assertIn('class="season-legend"', HTML)
        self.assertIn('.season-kpi.level-low', HTML)
        self.assertIn('.season-kpi.level-medium', HTML)
        self.assertIn('.season-kpi.level-high', HTML)
        self.assertIn('.season-kpi.level-total', HTML)

    def test_summary_bar_then_always_open_battery_overview(self):
        self.assertIn('class="eco-location-summary"', HTML)
        self.assertIn('<section class="eco-overview-details" id="eco-overview-details" aria-labelledby="eco-overview-heading">', HTML)
        self.assertNotIn('<summary>Детальніше про батареї', HTML)
        self.assertIn('class="eco-overview-content"', HTML)
        self.assertIn('role="progressbar" aria-label="Загальний заряд"', HTML)
        self.assertLess(HTML.index('id="eco-location-summary"'), HTML.index('id="eco-overview-heading"'))
        self.assertIn('.eco-location-summary[hidden],.eco-overview-details[hidden]', CSS)
        self.assertNotIn("if (!empty) displayMetric('capacity');", JS)
        self.assertIn("if (!refreshOnly) clearMetric();", JS)
        self.assertNotIn("eco-overview-details').open", JS)
        self.assertNotIn('.eco-overview-details[open]', CSS)

    def test_location_metrics_have_compact_labels_and_accessible_details(self):
        self.assertIn('Ємність локації', HTML)
        self.assertIn('Загальний заряд', HTML)
        self.assertIn('Кількість акумуляторів та станцій', HTML)
        self.assertNotIn('Сума номінальних ємностей батарей', HTML + JS)
        self.assertNotIn('Зважений за ємністю', HTML)
        self.assertNotIn('eco-capacity-note', HTML + JS)
        self.assertNotIn('eco-demo-note', HTML + JS)
        self.assertIn('id="eco-metrics-area"', HTML)
        self.assertIn('id="eco-metric-detail"', HTML)
        for kind in ('capacity', 'charge', 'count'):
            self.assertIn('data-eco-metric="' + kind + '"', HTML)
        self.assertIn('aria-controls="eco-metric-detail"', HTML)
        self.assertIn("function metricBreakdown(kind)", JS)
        self.assertIn("function displayMetric(kind)", JS)
        self.assertIn("function clearMetric()", JS)
        self.assertIn("kind === 'capacity'", JS)
        self.assertIn("kind === 'charge'", JS)
        self.assertIn("kind === 'count'", JS)
        self.assertIn("const stored = knownWh ?", JS)
        self.assertIn("const weighted = stored !== null && knownWh", JS)
        self.assertIn("device.capacityWh * device.pct / knownWh", JS)
        self.assertIn("Внески в середній заряд</span>", JS)
        self.assertIn("exactCapacity(total)", JS)
        self.assertIn("physicalDevices(inventory[activeEcoLocation].devices).length + '</strong></div>'", JS)

    def test_metric_explanations_change_only_on_explicit_click(self):
        self.assertIn("detailArea.addEventListener('click', event => {", JS)
        self.assertIn("if (!trigger) return;", JS)
        self.assertIn("if (metricOpen === kind && !detailPanel.hidden) clearMetric();", JS)
        self.assertIn("else displayMetric(kind);", JS)
        self.assertIn('id="eco-metric-detail" aria-live="polite" hidden', HTML)
        self.assertNotIn("detailArea.addEventListener('pointerover'", JS)
        self.assertNotIn("detailArea.addEventListener('pointerleave'", JS)
        self.assertNotIn("metricPinned", JS)
        self.assertIn("detailArea.querySelectorAll('[data-eco-metric]')", JS)
        self.assertIn("aria-expanded", JS)
        self.assertIn(".eco-metric-detail[hidden]{display:none!important}", CSS)
        self.assertIn(".eco-detail-grid{", CSS)
        self.assertIn(".eco-detail-track{", CSS)
        detail_style = CSS.split(".eco-metric-detail{", 1)[1].split("}", 1)[0]
        self.assertIn("position:static", detail_style)
        self.assertIn("display:block", detail_style)
        self.assertIn("width:100%", detail_style)
        self.assertIn("margin:12px 0 0", detail_style)
        self.assertNotIn("position:absolute", detail_style)
        self.assertNotIn("top:calc(100% + 8px)", detail_style)
        self.assertNotIn("position:relative;top:auto", CSS)
        self.assertIn(".eco-detail-grid{", CSS)
        self.assertIn("grid-template-columns:minmax(0,1fr)", CSS)



    def test_expanded_metric_detail_never_overlaps_capacity_strip(self):
        detail_style = CSS.split(".eco-metric-detail{", 1)[1].split("}", 1)[0]
        self.assertIn("position:static", detail_style)
        self.assertIn("box-sizing:border-box", detail_style)
        self.assertIn("max-width:100%", detail_style)
        self.assertIn("min-width:0", detail_style)
        self.assertIn("overflow-wrap:anywhere", detail_style)
        self.assertNotIn("position:absolute", detail_style)
        self.assertIn('id="eco-metric-detail"', HTML)
        self.assertLess(HTML.index('id="eco-location-summary"'), HTML.index('id="eco-overview-details"'))
        self.assertLess(HTML.index('id="eco-overview-details"'), HTML.index('id="eco-metric-detail"'))
        self.assertIn(".eco-metric-detail[hidden]{display:none!important}", CSS)
        self.assertIn(".eco-detail-formula strong{", CSS)


    def test_generator_tab_is_static_reference(self):
        self.assertIn('id="eco-select-ecoflow"', HTML)
        self.assertIn('id="eco-select-generator"', HTML)
        self.assertIn('id="eco-tab-generator"', HTML)
        self.assertIn('id="eco-generator-guide"', HTML)
        self.assertIn('GRETOR GRT-IG5500IE', HTML)
        self.assertIn('5 <small>кВт</small>', HTML)
        generator = HTML.split('id="eco-tab-generator"', 1)[1].split('</article>', 1)[0]
        self.assertIn('Промислова розетка <b>CEE 32 А</b>', generator)
        self.assertIn('IEC 60309', generator)
        self.assertNotIn('DELTA Pro 3', generator)
        self.assertNotIn('aria-label="Характеристики генератора"', generator)
        self.assertIn('✓ Ручний</span><span>✓ Кнопка</span><span>✓ Пульт (пуск)', HTML)
        self.assertIn('✕ Пульт (стоп)', HTML)
        self.assertIn('Вимкнення з пульта не працює', HTML)
        self.assertIn('Підключення <button', generator)
        self.assertNotIn('АВР · підключено', generator)
        self.assertIn('Під час роботи генератора моніторинг мережі недоступний. Можна перевіряти індикатором на вході в будинок.', generator.split('Підключення <button', 1)[1].split('</button>', 1)[0])
        self.assertNotIn('eco-generator-cautions', generator)
        self.assertIn('11 <small>л</small>', HTML)
        self.assertIn('223 <small>см³</small>', HTML)
        self.assertIn('макс. 5,5 кВт', HTML)
        self.assertIn('50 Гц · 1 фаза', HTML)
        self.assertIn('.eco-generator-cautions', CSS)
        self.assertIn('CEE 16 А (IEC 60309)', JS)
        self.assertIn('eco-power-separator', JS)
        self.assertNotIn('eco-power-group', JS)
        self.assertIn('.eco-generator-facts', CSS)
        self.assertNotIn('eco-generator-planner', HTML)
        self.assertNotIn('data-eco-gen-target', HTML)
        self.assertNotIn('id="eco-gen-', HTML)
        self.assertIn('.eco-generator-guide-row', CSS)
        self.assertIn("selectBackupTab(name)", JS)
        self.assertIn("id !== 'dacha'", JS)
        self.assertIn("#eco-tab-generator[hidden]", CSS)
        self.assertNotIn('generatorPlan', JS)
        self.assertNotIn('renderGeneratorPlanner', JS)
        self.assertNotIn('data-eco-gen-', JS)
        self.assertNotRegex(JS, r"\bfetch\s*\(|XMLHttpRequest|WebSocket")

    def test_dacha_empty_state_and_physical_pack_counts(self):
        self.assertIn("physicalDevices(place.devices)", JS)
        self.assertIn("physicalDevices(inventory[activeEcoLocation].devices)", JS)
        self.assertIn("device.batteryCount <= 1", JS)
        self.assertIn("device.capacityWh / device.batteryCount", JS)
        self.assertIn('id="eco-overview-heading"', HTML)
        self.assertIn('id="eco-location-summary"', HTML)
        self.assertIn('id="eco-overview-details"', HTML)
        self.assertIn("$('eco-location-summary').hidden = empty", JS)
        self.assertIn("$('eco-overview-details').hidden = true", JS)
        self.assertNotIn("if (!empty) displayMetric('capacity');", JS)
        self.assertIn("if (!refreshOnly) clearMetric();", JS)
        self.assertNotIn("eco-overview-details').open", JS)
        self.assertIn("Немає станцій, доступних через API", JS)
        self.assertIn(".eco-empty-state", CSS)


    def test_consistent_w_display_units_without_mutating_capacity_calculations(self):
        self.assertIn("return Number.isFinite(wh) ? uk.format(wh) + ' Wh' : '—';", JS)
        self.assertIn("preciseWh.format(wh) + ' Wh'", JS)
        self.assertIn("uk.format(d.inverterKw * 1000) + ' W'", JS)
        self.assertIn("const solarUiEnabled = false;", JS)
        self.assertIn("powerReading(d,'in')", JS)
        self.assertNotIn("кВт", JS)
        self.assertIn("5 <small>кВт</small>", HTML)
        self.assertIn("Номінал · макс. 5,5 кВт", HTML)
        self.assertIn("Можна перевіряти індикатором на вході в будинок.", HTML)
        self.assertNotIn("Вт", JS)
        self.assertNotIn("<strong>5 000 W</strong>", HTML)
        self.assertIn("4 800 Wh", HTML)
        self.assertIn("maximumFractionDigits: 2", JS)
        self.assertIn("device.capacityWh * device.pct / knownWh", JS)
        self.assertIn("const weighted = stored !== null && knownWh", JS)

    def test_solar_generation_is_read_only_and_dacha_only(self):
        self.assertIn('id="eco-solar"', HTML)
        self.assertIn('aria-label="Сонячна генерація DELTA Pro 3"', HTML)
        self.assertIn("Панелі ", HTML)
        self.assertIn('id="eco-solar-current"', HTML)
        self.assertIn('id="eco-solar-today"', HTML)
        self.assertIn('id="eco-solar-high"', HTML)
        self.assertIn('id="eco-solar-low"', HTML)
        self.assertIn('id="eco-solar-track"', HTML)
        self.assertIn("maxW: 2600", JS)
        self.assertIn("highMaxW: 1600", JS)
        self.assertIn("lowMaxW: 1000", JS)
        self.assertIn("function renderSolar(place)", JS)
        self.assertIn("if (!section || !station) return;", JS)
        self.assertIn("function solarDisclosure(device)", JS)
        self.assertIn("solarDisclosure(d)", JS)
        self.assertIn("source.innerHTML + '</details>'", JS)
        self.assertIn('<template id="eco-solar-template">', HTML)
        self.assertIn('<details class="eco-solar-disclosure">', JS)
        self.assertIn("Сонячна генерація", JS)
        self.assertIn("solarPowerLabel(device.solar.currentW)", JS)
        self.assertIn("solarPowerLabel(device.solar.maxW)", JS)
        self.assertIn("1 240 W", HTML)
        self.assertIn("820 W / 1 600 W", HTML)
        self.assertIn("420 W / 1 000 W", HTML)
        self.assertIn("4 800 Wh", HTML)
        self.assertNotIn("section.hidden = !station", JS)
        self.assertIn("renderSolar(place);", JS)
        self.assertIn("Очікується підключення EcoFlow", JS)
        self.assertIn(".eco-solar[hidden]{display:none!important}", CSS)
        self.assertIn(".eco-solar-overview{", CSS)
        self.assertIn(".eco-solar-channels{", CSS)
        self.assertIn(".eco-solar-disclosure > summary{", CSS)
        self.assertIn(".eco-solar-disclosure[open]>summary", CSS)
        self.assertIn(".eco-solar-disclosure .eco-solar{", CSS)
        self.assertIn(".eco-solar-disclosure .eco-solar-overview", CSS)
        self.assertIn("uk.format(watt) + ' W'", JS)
        self.assertIn(".eco-device.size-large{grid-column:span 24}", CSS)
        self.assertIn("role=\"progressbar\"", HTML)
        self.assertNotRegex(JS, r"\bfetch\s*\(|XMLHttpRequest|WebSocket")



    def test_solar_is_nested_in_station_and_no_longer_an_external_panel(self):
        template_open = HTML.index('<template id="eco-solar-template">')
        template_close = HTML.index('</template>', template_open)
        self.assertTrue(template_open < HTML.index('class="eco-devices" id="eco-devices"'))
        self.assertTrue(template_open < HTML.index('id="eco-solar"') < template_close)
        self.assertNotIn(' hidden>', HTML[template_open:template_close])
        device_fn = JS.split("function deviceView(d) {", 1)[1].split("function powerOceanView(d)", 1)[0]
        self.assertIn("solarDisclosure(d)", device_fn)
        loc = JS.split("function updateLocation(id, refreshOnly = false, completedCheckId = null) {", 1)[1].split("// Read-only draft controls", 1)[0]
        self.assertLess(loc.index("renderDeviceGrid(place.devices)"), loc.index("renderSolar(place);"))
        self.assertIn("if (!solarUiEnabled || !device.solar) return '';", JS)
        self.assertIn("source.innerHTML", JS)


    def test_solar_values_are_preserved_but_panel_is_hidden(self):
        self.assertIn("currentW: 1240", JS)
        self.assertIn("highW: 820, lowW: 420", JS)
        self.assertIn("todayWh: 4800", JS)
        self.assertIn("connected: false", JS)
        self.assertIn("const solarUiEnabled = false;", JS)
        self.assertIn("if (!solarUiEnabled || !device.solar) return '';", JS)
        self.assertIn("solarPowerLabel(device.solar.currentW)", JS)
        self.assertIn("solarPowerLabel(device.solar.maxW)", JS)
        self.assertIn("progress.setAttribute('aria-valuenow'", JS)
        self.assertIn("Очікується підключення EcoFlow", JS)
        self.assertIn('id="eco-status-detail">Очікуємо дані', HTML)


    def test_solar_footnote_removed_and_overview_details_closed_initially(self):
        self.assertNotIn('eco-solar-footnote', HTML)
        self.assertNotIn('не прогноз виробітку', HTML)
        self.assertIn('id="eco-metric-detail" aria-live="polite" hidden', HTML)
        self.assertNotIn("if (!empty) displayMetric('capacity');", JS)
        self.assertIn("metricOpen = null;", JS)
        self.assertIn("if (metricOpen === kind && !detailPanel.hidden) clearMetric();", JS)
        self.assertNotIn("detailArea.addEventListener('pointerover'", JS)
        self.assertNotIn("detailArea.addEventListener('focusin'", JS)



    def test_three_metric_chevrons_use_fixed_height_detail_panel(self):
        self.assertEqual(HTML.count('class="eco-metric-arrow"'), 3)
        self.assertNotIn('Детальніше <span>ⓘ</span>', HTML)
        self.assertIn(".eco-metrics .eco-metric-arrow{", CSS)
        self.assertIn(".eco-metrics .eco-metric.is-selected .eco-metric-arrow{", CSS)
        self.assertIn("transform:rotate(225deg)", CSS)
        self.assertIn("height:114px", CSS)
        self.assertIn("height:104px", CSS)
        self.assertIn("height:352px", CSS)
        self.assertIn("max-height:352px", CSS)
        self.assertIn("height:328px", CSS)
        self.assertIn("max-height:328px", CSS)
        self.assertIn("overflow-y:auto", CSS)
        self.assertIn("overscroll-behavior:contain", CSS)
        self.assertIn("detailPanel.scrollTop = 0;", JS)
        self.assertIn("if (metricOpen === kind && !detailPanel.hidden) clearMetric();", JS)



    def test_capacity_distribution_is_independent_of_state_of_charge(self):
        self.assertIn("Розподіл ємності локації", JS)
        self.assertIn("Частка від загальної номінальної ємності", JS)
        self.assertIn("const deviceShare = device => total ? device.capacityWh / total * 100 : 0;", JS)
        self.assertIn("fmtPercent(share) + ' від локації</strong>'", JS)
        self.assertIn("eco-detail-distribution", JS)
        self.assertIn("eco-detail-distribution i:nth-child", CSS)
        self.assertIn("Загальна ємність", JS)

    def test_average_charge_uses_percent_contributions_and_real_energy_units(self):
        self.assertIn("Внесок станцій у середній заряд", JS)
        self.assertIn("const chargeContribution = device => knownWh && Number.isFinite(device.pct)", JS)
        self.assertIn("const storedEnergyWh = device => Number.isFinite(device.pct)", JS)
        self.assertIn("const savedEnergy = storedEnergyWh(device);", JS)
        self.assertIn("eco-detail-contribution", JS)
        self.assertIn("eco-detail-contribution-bar", JS)
        self.assertIn("eco-detail-stored", JS)
        self.assertIn("niceWh(Math.round(savedEnergy))", JS)
        self.assertIn("fmtPercent(contribution)) + '</strong>'", JS)
        self.assertIn("fmtPercent(contribution) + ' загального заряду", JS)
        self.assertIn("'<small>Заряд ' + pctLabel(device.pct)", JS)
        self.assertIn("Внески в середній заряд</span>", JS)
        self.assertIn("known.map(device => fmtPercent(chargeContribution(device)))", JS)
        self.assertNotIn("в.п.", JS)
        self.assertIn(".eco-detail-charge .eco-detail-track i[data-level=", CSS)

    def test_physical_device_inventory_has_useful_station_details(self):
        self.assertIn("Станції та акумулятори локації", JS)
        self.assertIn("eco-detail-inventory", JS)
        self.assertIn("eco-detail-inventory-stats", JS)
        self.assertIn("Портативна зарядна станція", JS)
        self.assertIn("Акумуляторний модуль", JS)
        self.assertIn("Додаткова батарея до", JS)
        self.assertIn("operationMeta[device.operation]", JS)
        self.assertIn("Вхід ' + device.inputW + ' W · вихід ' + device.outputW", JS)
        self.assertIn(".eco-detail-inventory{", CSS)
        self.assertIn(".eco-detail-inventory-stats{", CSS)




    def test_dacha_secondary_cards_have_fixed_responsive_layout(self):
        self.assertIn("isDachaSecondary(d)", JS)
        self.assertIn("compactForecast(d)", JS)
        self.assertIn("if(card.secondary)", JS)
        self.assertIn(".eco-secondary-card .eco-common-stats{grid-template-columns:repeat(2,minmax(0,1fr))", CSS)
        self.assertIn(".eco-compact-forecast", CSS)


if __name__ == "__main__":
    unittest.main()
