'use strict';
const { generateKeys, wgPing } = require('./wg');
const { tr } = require('./lang');

const API = 'https://api.cloudflareclient.com/v0a4005';
const HEADERS = {
  'Content-Type': 'application/json; charset=UTF-8',
  'User-Agent': 'okhttp/3.12.1',
  'CF-Client-Version': 'a-6.30-3596',
};

async function call(fetchFn, base, method, path, body, token) {
  let res;
  try {
    res = await fetchFn(base + path, {
      method, headers: { ...HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error(tr('سرور ثبت‌نام Cloudflare در دسترس نیست. اول به یک سرور وصل شوید و دوباره بزنید.'));
  }
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) throw new Error(j?.errors?.[0]?.message || tr`پاسخ نامعتبر از Cloudflare (کد ${res.status})`);
  return j.result || j;
}

/** Registers a new WARP device. Only ever called from an explicit click. */
async function register(fetchFn, base = API, keys = generateKeys()) {
  const r = await call(fetchFn, base, 'POST', '/reg', {
    key: keys.publicKey, install_id: '', fcm_token: '', tos: new Date().toISOString(),
    type: 'Android', model: 'PC', locale: 'en_US',
  });
  const peer = r.config?.peers?.[0];
  const addr = r.config?.interface?.addresses;
  if (!peer?.public_key || !addr?.v4) throw new Error(tr('پاسخ Cloudflare ناقص بود'));
  return {
    id: r.id, token: r.token, privateKey: keys.privateKey, peerKey: peer.public_key,
    addresses: [`${addr.v4}/32`, ...(addr.v6 ? [`${addr.v6}/128`] : [])],
    reserved: r.config.client_id ? [...Buffer.from(r.config.client_id, 'base64')].slice(0, 3) : [0, 0, 0],
    endpoint: 'engage.cloudflareclient.com:2408', plus: false, createdAt: Date.now(),
  };
}

async function applyLicense(fetchFn, account, license, base = API) {
  await call(fetchFn, base, 'PUT', `/reg/${account.id}/account`, { license }, account.token);
  return { ...account, plus: true };
}

const PREFIXES = ['162.159.192.', '162.159.193.', '162.159.195.', '188.114.96.', '188.114.97.', '188.114.98.', '188.114.99.'];
const PORTS = [500, 854, 859, 864, 878, 880, 890, 891, 894, 903, 908, 928, 934, 939, 942, 943, 945, 946, 955, 968, 987, 988,
  1002, 1010, 1014, 1018, 1070, 1074, 1180, 1387, 1701, 1843, 2371, 2408, 2506, 3138, 3476, 3581, 3854, 4177, 4198, 4233,
  4500, 5279, 5956, 7103, 7152, 7156, 7281, 7559, 8319, 8742, 8854, 8886];

const pick = (a) => a[Math.floor(Math.random() * a.length)];

function candidates(n) {
  const set = new Set(['162.159.192.1:2408', '162.159.193.10:2408', '188.114.97.1:500']);
  while (set.size < n) set.add(`${pick(PREFIXES)}${1 + Math.floor(Math.random() * 254)}:${pick(PORTS)}`);
  return [...set];
}

/** Tries real handshakes against random WARP endpoints; returns the fastest ones. */
async function scan(account, { count = 120, onProgress, list = candidates(count), ping = wgPing } = {}) {
  const found = [];
  let next = 0; let done = 0;
  await Promise.all(Array.from({ length: 24 }, async () => {
    while (next < list.length) {
      const endpoint = list[next++];
      const i = endpoint.lastIndexOf(':');
      const ms = await ping({
        host: endpoint.slice(0, i), port: endpoint.slice(i + 1), timeout: 1800,
        privateKey: account.privateKey, peerKey: account.peerKey, reserved: account.reserved,
      });
      if (ms !== null) found.push({ endpoint, ms });
      onProgress?.(++done, list.length, found.length);
    }
  }));
  return found.sort((a, b) => a.ms - b.ms).slice(0, 8);
}

module.exports = { register, applyLicense, scan };
