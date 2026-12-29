'use strict';
// Which country a server is really in: asked through the server itself, so it is the country other sites see.
// What its name says may be wrong, and many names say nothing.
// Read by the phone as well, see Bridge.java.
const SITES = ['https://www.cloudflare.com/cdn-cgi/trace', 'https://ipinfo.io/country']; // the second for servers that cannot reach the first
const DAY = 86400e3;

/** The country in the answer of either site, as two letters; '' if it names none. */
const countryIn = (text) => { const c = /^(?:loc=)?([A-Z]{2})\r?$/m.exec(String(text))?.[1]; return c && c !== 'XX' ? c : ''; };

/** Servers to ask without being told to: one of each, those not known yet (or only from a link of the same name), and a silent one only once a day. */
function due(servers, tried, now = Date.now()) {
  const seen = new Set();
  return servers.filter((s) => s.outbound && !(s.country && s.asked) && !tried.has(s.raw) && !(now - s.asked < DAY) && !seen.has(s.raw) && seen.add(s.raw));
}
/** Whether a test the user asked for should look again. */
const stale = (s, now = Date.now()) => !s.country || !(now - s.asked < DAY);

/** The same server may be in several groups. */
function settle(servers, raw, country, now = Date.now()) {
  for (const s of servers) if (s.raw === raw) { s.asked = now; if (country) s.country = country; }
}

/** For "incognito": the address the server shows, and sites that know the city and time zone of an address. */
const TRACE = 'https://www.cloudflare.com/cdn-cgi/trace';
const CITIES = ['https://ipinfo.io/json', 'https://ipwho.is/'];

module.exports = { TRACE, CITIES, SITES, countryIn, due, stale, settle };
