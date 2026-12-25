'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { countryIn, due, stale, settle } = require('../src/lib/place');
const library = require('../src/lib/library');

test('the country is read from either site, and nothing else is taken for one', () => {
  assert.equal(countryIn('fl=1\nip=1.2.3.4\ncolo=FRA\nloc=DE\ntls=TLSv1.3\n'), 'DE');
  assert.equal(countryIn('NL\n'), 'NL');
  for (const s of ['loc=XX\n', 'loc=T1\n', '<html>DE</html>', '', undefined, 'colo=FRA', '{"error":1}']) assert.equal(countryIn(s), '', s);
});

test('each server is asked once, a silent one again after a day, copies share the answer', () => {
  const now = 1e12; const o = {};
  const l = [{ id: 1, raw: 'a', outbound: o }, { id: 2, raw: 'a', outbound: o }, { id: 3, raw: 'b', outbound: o, country: 'DE', asked: 1 }, { id: 4, raw: 'c' }, { id: 5, raw: 'd', outbound: o, asked: now - 1000 }, { id: 6, raw: 'e', outbound: o, asked: now - 2 * 86400e3 }];
  assert.deepEqual(due(l, new Set(), now).map((s) => s.id), [1, 6]);
  assert.deepEqual(due(l, new Set(['a']), now).map((s) => s.id), [6]);
  settle(l, 'a', 'FR', now);
  assert.deepEqual([l[0].country, l[1].country], ['FR', 'FR']);
  assert.ok(!stale(l[0], now) && stale(l[0], now + 2 * 86400e3) && stale(l[5], now));
});

test('a refreshed subscription keeps the countries', () => {
  const data = { servers: [], subs: [], settings: { selected: '' } };
  const sub = { id: 's' }; const link = (h, n) => `trojan://p@${h}:443#${n}`;
  library.applySub(data, sub, [link('a.com', 'A'), link('b.com', 'B')].join('\n'));
  settle(data.servers, data.servers[0].raw, 'DE'); settle(data.servers, data.servers[1].raw, 'FR');
  library.applySub(data, sub, [link('a.com', 'A'), link('c.com', 'B'), link('d.com', 'D')].join('\n'));
  assert.deepEqual(data.servers.map((s) => [s.country, !!s.asked]), [['DE', true], ['FR', false], [undefined, false]]);
});
