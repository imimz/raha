'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const { Disguise, Computer, PretendComputer, placeIn, byCountry, windowsName } = require('../src/lib/disguise');
const { TRACE, CITIES: SITES } = require('../src/lib/place');
const { COUNTRIES, WINDOWS } = require('../src/lib/zones');
const { TZUTIL } = require('../src/lib/system');

const HOME = { zone: 'Iran Standard Time', nation: '116' };
const ipinfo = (country, city, timezone, ip = '1.2.3.4') => ({ [TRACE]: `ip=${ip}\nloc=${country}\n`, [SITES[0]]: JSON.stringify({ ip, city, country, timezone }) });
const BERLIN = ipinfo('DE', 'Frankfurt am Main', 'Europe/Berlin');
function setUp(answers = BERLIN, computer = {}, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raha disguise '));
  const pc = path.join(dir, 'pc.json'); const file = path.join(dir, 'disguise.ini');
  fs.writeFileSync(pc, JSON.stringify({ ...HOME, ...computer }));
  const world = { answers, asked: [] };
  const ask = async (url) => { world.asked.push(url); if (!(url in world.answers)) throw new Error('no answer'); return world.answers[url]; };
  const make = () => new Disguise({ file, ask, computer: new PretendComputer(pc), ...o });
  return { world, file, make, d: make(), now: () => { const { zone, nation } = JSON.parse(fs.readFileSync(pc, 'utf8')); return { zone, nation }; }, put: (v) => fs.writeFileSync(pc, JSON.stringify({ ...JSON.parse(fs.readFileSync(pc, 'utf8')), ...v })) };
}
const DE = { zone: 'W. Europe Standard Time', nation: '6869' };

test('every country has a zone that Node and Windows know, and a place on earth', () => {
  for (const [c, [zone, lat, lon]] of Object.entries(COUNTRIES)) {
    assert.ok(windowsName.has(zone), c);
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: zone }), c);
    assert.ok(Math.abs(lat) <= 90 && Math.abs(lon) <= 180, c);
  }
  if (process.platform === 'win32') {
    const ids = new Set(execFileSync(TZUTIL, ['/l'], { encoding: 'utf8' }).split(/\r?\n/));
    // An older Windows may miss a new zone or two, but no more than that.
    assert.ok(Object.keys(WINDOWS).filter((w) => !ids.has(w)).length <= 5);
  }
});

test('reads both sites, and does not trust what it does not know', () => {
  assert.deepEqual(placeIn(BERLIN[SITES[0]]), { country: 'DE', city: 'Frankfurt am Main', zone: 'Europe/Berlin' });
  assert.deepEqual(placeIn(JSON.stringify({ success: true, country: 'United States', country_code: 'US', city: 'Los Angeles', timezone: { id: 'America/Los_Angeles' } })), { country: 'US', city: 'Los Angeles', zone: 'America/Los_Angeles' });
  assert.equal(placeIn(JSON.stringify({ country: 'NL', timezone: 'Mars/Base & calc' })).zone, 'Europe/Amsterdam');
  for (const bad of ['', 'null', '[]', '<html>', '{"country":"constructor"}', '{"country":"XX","timezone":"Europe/Berlin"}', '{"success":false}']) assert.equal(placeIn(bad), null, bad);
  assert.equal(byCountry('toString'), null);
});

test('takes the clock and country of the server, and gives the old ones back', async () => {
  const { d, now, file } = setUp();
  await d.follow('on');
  assert.deepEqual(now(), DE);
  assert.deepEqual([d.state.on, d.state.country, d.state.city], [true, 'DE', 'Frankfurt am Main']);
  assert.ok(fs.existsSync(file));
  await d.follow('off');
  assert.deepEqual(now(), HOME);
  assert.deepEqual(d.state, { on: false });
  assert.ok(!fs.existsSync(file));
});

test('a second server changes the place, not what is given back', async () => {
  const { d, now, world } = setUp();
  await d.follow('on');
  world.answers = ipinfo('US', 'Dallas', 'America/Chicago', '5.6.7.8');
  await d.follow('on', { fresh: true });
  assert.equal(now().zone, 'Central Standard Time');
  await d.follow('off');
  assert.deepEqual(now(), HOME);
});

test('the same server is not looked up twice', async () => {
  const { d, world } = setUp();
  await d.follow('on');
  world.asked.length = 0;
  await d.follow('on', { fresh: true });
  assert.deepEqual(world.asked, [TRACE]);
  await d.follow('off');
});

test('while a connection is being mended nothing changes', async () => {
  const { d, now } = setUp();
  await d.follow('on');
  await d.follow('hold');
  assert.deepEqual(now(), DE);
  await d.follow('off');
  assert.deepEqual(now(), HOME);
});

test('after a crash the next start puts things back', async () => {
  const { d, make, now } = setUp();
  await d.follow('on');
  clearTimeout(d.timer);
  await make().recover();
  assert.deepEqual(now(), HOME);
});

test('shutting down gives the clock back at once and the rest later', async () => {
  const { d, make, now } = setUp();
  await d.follow('on');
  d.restoreSync();
  assert.equal(now().zone, HOME.zone);
  await make().recover();
  assert.deepEqual(now(), HOME);
});

test('what the user set meanwhile stays', async () => {
  const { d, now, put } = setUp();
  await d.follow('on');
  put({ zone: 'Tokyo Standard Time' });
  await d.follow('off');
  assert.deepEqual(now(), { zone: 'Tokyo Standard Time', nation: HOME.nation });
});

test('without the sites, the country from Cloudflare is enough; without any answer it says so', async () => {
  const a = setUp({ [TRACE]: BERLIN[TRACE] });
  await a.d.follow('on');
  assert.equal(a.now().zone, DE.zone);
  await a.d.follow('off');
  const b = setUp({}, {}, { again: 20 });
  await b.d.follow('on');
  assert.deepEqual(b.now(), HOME);
  assert.ok(b.d.state.error);
  b.world.answers = BERLIN;
  for (let i = 0; i < 100 && !b.d.state.on; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(b.now(), DE);
  await b.d.follow('off');
});

test('Windows refusing is said, and nothing is left behind', async () => {
  const { d, now, file } = setUp(BERLIN, { refuse: true });
  await d.follow('on');
  assert.ok(!d.state.on && d.state.error);
  await d.follow('off');
  assert.deepEqual(now(), HOME);
  assert.ok(!fs.existsSync(file));
});

test('switched off while the place is still being looked up', async () => {
  const { d, now } = setUp();
  const looking = d.follow('on');
  await d.follow('off');
  await looking;
  assert.deepEqual(now(), HOME);
  assert.equal(d.state.on, false);
});

test('the real Windows is read, and set to what it already has', { skip: process.platform !== 'win32' }, async () => {
  const pc = new Computer();
  const was = await pc.read();
  assert.ok(was.zone);
  assert.equal(was.zone, pc.readZoneSync());
  await pc.setZone(was.zone);
  if (was.nation) await pc.setNation(was);
  assert.equal(pc.nationOf('DE'), '94');
  assert.equal(typeof await pc.automatic(), 'boolean');
  assert.deepEqual(await pc.read(), was);
});

// Really moves the clock, so only on a computer that is thrown away afterwards.
test('the real Windows goes to Germany and back', { skip: process.platform !== 'win32' || !process.env.CI }, async () => {
  const { file } = setUp();
  const pc = new Computer(); const was = await pc.read();
  const d = new Disguise({ file, ask: async (u) => BERLIN[u], computer: pc });
  await d.follow('on');
  assert.deepEqual(await pc.read(), { zone: DE.zone, nation: '94', name: was.name && 'DE' });
  await d.follow('off');
  assert.deepEqual(await pc.read(), was);
});
