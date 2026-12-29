'use strict';
// Makes src/lib/zones.js again. Usage: node scripts/zones.js <zone.tab of the tz database> <file with "IANA name<TAB>Windows name" lines>
// The second file comes from Windows' own icu.dll (ucal_getWindowsTimeZoneID).
const fs = require('fs'); const path = require('path');

const lines = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l && l[0] !== '#').map((l) => l.split('\t'));
const windows = new Map(lines(process.argv[3]).filter(([, w]) => w));
windows.set('UTC', 'UTC'); windows.set('Etc/UTC', 'UTC');
// Where the first zone listed is not where most people, and servers, of the country are.
const MAIN = { AR: 'America/Argentina/Buenos_Aires', AU: 'Australia/Sydney', BR: 'America/Sao_Paulo', CA: 'America/Toronto', CD: 'Africa/Kinshasa', CL: 'America/Santiago', CN: 'Asia/Shanghai', EC: 'America/Guayaquil',
  ES: 'Europe/Madrid', ID: 'Asia/Jakarta', KZ: 'Asia/Almaty', MN: 'Asia/Ulaanbaatar', MX: 'America/Mexico_City', MY: 'Asia/Kuala_Lumpur', NZ: 'Pacific/Auckland', PT: 'Europe/Lisbon', RU: 'Europe/Moscow', UA: 'Europe/Kyiv', US: 'America/New_York', UZ: 'Asia/Tashkent', DE: 'Europe/Berlin' };
const degrees = (s, n) => { const d = s.slice(1); const m = [d.slice(0, n), d.slice(n, n + 2), d.slice(n + 2) || 0].map(Number); return (s[0] === '-' ? -1 : 1) * Math.round((m[0] + m[1] / 60 + m[2] / 3600) * 1e3) / 1e3; };
const countries = {};
for (const [cc, at, zone] of lines(process.argv[2])) {
  if (!windows.has(zone) || (countries[cc] && MAIN[cc] !== zone)) continue;
  const [, lat, lon] = /^([+-]\d+)([+-]\d+)$/.exec(at);
  countries[cc] = [zone, degrees(lat, 2), degrees(lon, 3)];
}
const byWindows = {};
for (const [zone, w] of windows) (byWindows[w] ||= []).push(zone);
const rows = (o, f) => Object.keys(o).sort().map((k) => `  ${f(k, o[k])},`).join('\n');
fs.writeFileSync(path.join(__dirname, '..', 'src', 'lib', 'zones.js'), `'use strict';
// Made by scripts/zones.js; do not edit by hand.
/** The main time zone of each country, and a place in it: [zone, latitude, longitude]. From the tz database, which is in the public domain. */
const COUNTRIES = {
${rows(countries, (k, v) => `${k}: ['${v[0]}', ${v[1]}, ${v[2]}]`)}
};
/** What Windows calls each zone. */
const WINDOWS = {
${rows(byWindows, (k, v) => `'${k}': '${v.sort().join(' ')}'`)}
};

module.exports = { COUNTRIES, WINDOWS };
`);
