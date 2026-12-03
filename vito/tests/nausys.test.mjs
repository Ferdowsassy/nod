import assert from 'node:assert/strict';
import test from 'node:test';

process.env.VITO_NAUSYS = 'mock';
delete process.env.NAUSYS_USERNAME;
delete process.env.NAUSYS_PASSWORD;
delete process.env.NAUSYS_COMPANY_ID;

const { freeYachtsSearch, nausysStatus } = await import('../src/nausys.mjs');

test('nausys defaults to mock and blocks writes by policy', async () => {
  const status = nausysStatus();
  assert.equal(status.live, false);
  assert.equal(status.writes_blocked, true);
  const result = await freeYachtsSearch({ start: '2026-07-01', end: '2026-07-08' });
  assert.equal(result.live, false);
  assert.ok(result.yachts.length >= 1);
});
