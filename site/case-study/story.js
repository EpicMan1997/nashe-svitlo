'use strict';

// Synthetic minutes from the portfolio fixture. 0 unknown, 1 supplied, 2 outage.
const plan = [[60, 210], [450, 600], [1020, 1200]];
const outage = [[65, 210], [461, 595], [1030, 1185]];
const gaps = {complete: [], gap: [[760, 793]], offline: [[0, 1440]]};

function timeline(ranges, missing = []) {
  const state = Array(1440).fill(1);
  for (const [start, end] of ranges) state.fill(2, start, end);
  for (const [start, end] of missing) state.fill(0, start, end);
  return state;
}

function compare(mode) {
  const planned = timeline(plan);
  const actual = timeline(outage, gaps[mode]);
  let known = 0, matched = 0, off = 0;
  actual.forEach((state, minute) => {
    if (!state) return;
    known++;
    if (state === planned[minute]) matched++;
    if (state === 2) off++;
  });
  return {planned, actual, known, matched, off: known ? off : null,
    agreement: known ? Math.round(1000 * matched / known) / 10 : null};
}

function draw(host, values) {
  const runs = [];
  for (const state of values) {
    if (runs.at(-1)?.state !== state) runs.push({state, minutes: 0});
    runs.at(-1).minutes++;
  }
  host.replaceChildren(...runs.map(({state, minutes}) => {
    const piece = document.createElement('i');
    piece.className = ['gap', 'on', 'off'][state];
    piece.style.flexGrow = minutes;
    return piece;
  }));
}

function describe(minutes) {
  if (minutes === null) return 'N/A';
  const hours = Math.floor(minutes / 60);
  return hours ? hours + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '') : minutes + 'm';
}

function render(mode) {
  const el = id => document.getElementById(id);
  const {planned, actual, known, matched, off, agreement} = compare(mode);
  draw(el('plan'), planned);
  draw(el('actual'), actual);
  el('duration').textContent = describe(off);
  el('missing').textContent = describe(1440 - known);
  el('agreement').textContent = agreement === null ? 'N/A' : agreement.toFixed(1) + '%';
  el('plot').setAttribute('aria-label', '8 hours scheduled off. ' +
    (known ? describe(off) + ' inferred off. ' + describe(1440 - known) + ' unknown.' : 'No observations available.'));
  const summary = {
    complete: 'All 1,440 minutes have readings. The inferred outages lasted 46 minutes less than planned.',
    gap: 'From 12:40 to 13:13 the sensor was silent. Those 33 minutes are excluded from the comparison.',
    offline: 'The plan still shows eight hours of outages. Without measurements we cannot tell how long the power was off.'
  };
  el('explain').textContent = summary[mode] + (known ?
    ' Agreement covers ' + matched.toLocaleString('en') + ' of ' + known.toLocaleString('en') + ' measured minutes.' : '');
}

if (typeof document === 'undefined') {
  module.exports = {compare, describe};
} else {
  document.querySelector('fieldset').addEventListener('change', e => render(e.target.value));
  render(document.querySelector('input:checked').value);
}
