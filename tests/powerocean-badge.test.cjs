const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(require.resolve('../site/ecoflow.js'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const { powerOceanFlow, operationBadge } = new Function('textEscape',
  section('function powerOceanFlow(', 'function dp3AtDischargeLimit(') +
  section('const operationMeta =', 'function formatAutonomy(') +
  'return { powerOceanFlow, operationBadge };'
)(String);

test('PowerOcean only explains inferred discharge when the badge shows discharge', () => {
  const sample = { poEvidenceVersion: 1, poPowerStuck: true, operation: 'discharging' };
  for (const [reason, operation, state] of [
    ['soc-unconfirmed', 'discharging', 'unknown'],
    ['soc-window-unknown', 'charging', 'unknown'],
    ['soc-trend', 'charging', 'charging'],
    ['soc-trend', 'holding', 'holding'],
    ['soc-trend', 'discharging', 'discharging'],
  ]) {
    const flow = powerOceanFlow({ ...sample, operation, poEvidenceReason: reason });
    assert.equal(flow.state, state);
    const html = operationBadge({ name: 'PowerOcean', operation: flow.state, inferredOperation: flow.inferred });
    assert.equal(html.includes('Розряджання визначено'), state === 'discharging', reason + ' ' + state);
  }
});
