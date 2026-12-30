'use strict';
// The window of Raha for Android. Everything it knows comes from logic.js.
const { Logic, MOST, DNS_REMOTE, DNS_DIRECT, DNS_ALL, isXray, coreName } = require('./logic');
const qr = require('../../src/ui/qr');
const { tr, num, digits, country, getLang, LANGS } = require('../../src/lib/lang');

const $ = (id) => document.getElementById(id);

// --- the phone's side, see Bridge.java ---
const waiting = new Map();
let calls = 0;
const phone = (name, ...args) => new Promise((resolve, reject) => {
  const id = ++calls;
  waiting.set(id, [resolve, reject]);
  window.RahaPhone.call(id, name, JSON.stringify(args));
});
window.RahaReply = (id, error, value) => {
  const [resolve, reject] = waiting.get(id) || [];
  waiting.delete(id);
  if (error !== null) reject?.(new Error(error)); else resolve?.(value);
};

const R = new Logic(phone, (what, value) => { if (what === 'failed') toast(value, true); render(); });
const S = () => R.data.settings;
let page = new URLSearchParams(location.search).get('page') || 'home'; // after a change of language: where it was chosen
let traffic = null;
let ips = {};
let apps = null;
const ui = { busy: new Set(), search: '', sort: false, closed: new Set(), scroll: {}, system: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' };

// --- small parts ---
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const ICONS = {
  mask: 'M3 7c3 1.5 6 1.5 9 0 3 1.5 6 1.5 9 0 .5 7-1.5 10-5 10-2 0-3-2-4-2s-2 2-4 2c-3.5 0-5.5-3-5-10zM7 11.5c1-1 2.5-1 3.5 0M13.5 11.5c1-1 2.5-1 3.5 0', 
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v3M14 19h3M20 20v.01', 
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10', servers: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01', apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  rules: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6', power: 'M12 3v9M6.5 7a8 8 0 1011 0', gauge: 'M4.6 18a9 9 0 1114.8 0M12 14l4-5', wait: 'M12 3a9 9 0 019 9',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', edit: 'M4 20l1-4L16 5l3 3L8 19z', refresh: 'M20 11a8 8 0 10-2 6M20 5v6h-6', bolt: 'M13 3L5 14h6l-1 7 8-11h-6z', plus: 'M12 5v14M5 12h14',
  more: 'M12 5h.01M12 12h.01M12 19h.01', down: 'M6 9l6 6 6-6', next: 'M14 6l-6 6 6 6', close: 'M6 6l12 12M18 6L6 18', warn: 'M12 4L2.500 20h19zM12 10v4M12 17h.01', cloud: 'M7 18a5 5 0 01-.5-10A6 6 0 0118 9.5a4.3 4.3 0 010 8.5z',
  paste: 'M9 4h6v4H9zM9 6H5v14h14V6h-4', file: 'M6 3h8l5 5v13H6zM14 3v5h5', sort: 'M7 4v16M4 17l3 3 3-3M13 6h8M13 12h6M13 18h4', broom: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11l4 5M14 11l-4 5', up: 'M12 21V9M8 13l4-4 4 4M4 6V3h16v3',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', `i i-${name}`); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]); s.append(p);
  if (name === 'more') s.setAttribute('stroke-width', '3');
  return s;
}
/** The same picture element each time, so that nothing blinks when the page is drawn again. */
const kept = new Map();
const picture = (src) => { if (!kept.has(src)) kept.set(src, h('img', { src, alt: '' })); return kept.get(src); };
function size(n, per = '') {
  const u = [tr('بایت'), tr('کیلوبایت'), tr('مگابایت'), tr('گیگابایت'), tr('ترابایت')];
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return `${num(n, { maximumFractionDigits: n < 10 && i > 1 ? 1 : 0 })} ${u[i]}${per}`;
}
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return digits([Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':'));
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  return !t ? tr('هنوز به‌روز نشده') : m < 1 ? tr('همین حالا') : m < 60 ? tr`${num(m)} دقیقه پیش` : m < 1440 ? tr`${num(Math.round(m / 60))} ساعت پیش` : tr`${num(Math.round(m / 1440))} روز پیش`;
}

let toastTimer;
function toast(text, err) {
  const t = $('toast');
  t.textContent = text;
  t.className = err ? 'err' : '';
  // Above an open dialog as well: only what is inside it is drawn on top.
  ($('dlg').open ? $('dlg') : document.body).append(t);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, err ? 5500 : 2500);
}
/** One action at a time per key; a failure is shown. */
async function act(key, fn, done) {
  if (ui.busy.has(key)) return undefined;
  ui.busy.add(key); render();
  try {
    const r = await fn();
    const text = typeof done === 'function' ? done(r) : done;
    if (text) toast(text);
    return r;
  } catch (e) { toast(e.message, true); return undefined; } finally { ui.busy.delete(key); render(); }
}
function set(patch) { try { R.set(patch); } catch (e) { toast(e.message, true); render(); } }

let onClose = null;
function open(cls, ...kids) {
  const d = $('dlg');
  if (d.open) shut();
  if ($('toast').parentNode === d) document.body.append($('toast'));
  d.className = cls;
  d.replaceChildren(...kids.filter(Boolean));
  d.showModal();
  return d;
}
function shut() { const d = $('dlg'); document.body.append($('toast')); d.close(); const f = onClose; onClose = null; f?.(); }
$('dlg').addEventListener('click', (e) => { if (e.target === $('dlg')) shut(); });
$('dlg').addEventListener('cancel', (e) => { e.preventDefault(); shut(); });

function ask({ title, text, value, ok = tr('باشه'), danger }) {
  return new Promise((resolve) => {
    let answer = null;
    const input = value !== undefined && h('input', { type: 'text', value, dir: 'auto', onkeydown: (e) => { if (e.key === 'Enter') yes(); } });
    const yes = () => { answer = input ? input.value : true; shut(); };
    open('', h('h2', null, title), text && h('p', { class: 'dim', dir: 'auto' }, text), input,
      h('div', { class: 'end' }, h('button', { class: `btn ${danger ? 'bad' : 'main'}`, onclick: yes }, ok), h('button', { class: 'btn', onclick: shut }, tr('انصراف'))));
    onClose = () => resolve(answer);
    if (input) { input.focus(); input.select(); }
  });
}
/** @param {Array} items [icon, label, action, class] */
const menu = (title, items) => open('', h('h2', { class: 'cut' }, h('bdi', null, title)), h('div', { class: 'menu' },
  items.filter(Boolean).map(([i, label, f, cls]) => h('button', { class: cls || '', onclick: () => { shut(); f(); } }, icon(i), label))));
const iconBtn = (name, label, onclick, extra) => h('button', { class: 'icon', 'aria-label': label, onclick, ...extra }, icon(name));
function btn(name, label, onclick, { kind = '', busy, busyText } = {}) {
  const working = busy && ui.busy.has(busy);
  return h('button', { class: `btn ${kind} ${working ? 'spin' : ''}`, disabled: working, onclick }, icon(working ? 'wait' : name), working && busyText ? busyText : label);
}
const seg = (key, options) => h('div', { class: 'seg' }, options.map(([v, l]) => h('button', { 'aria-pressed': String(S()[key] === v), onclick: () => set({ [key]: v }) }, l)));
const head = (title, ...tools) => h('div', { class: 'row' }, h('h1', null, title), tools);

// --- home ---
const on = () => R.state.status === 'on';
const chosen = () => R.data.servers.find((s) => s.id === S().selected);

function power() {
  if (R.active()) { R.disconnect().catch((e) => toast(e.message, true)); return; }
  if (S().mode !== 'dns' && !R.serverName()) { if (R.data.servers.length) { go('servers'); toast(tr('اول یک سرور انتخاب کن')); } else adder(); return; }
  act('connect', () => R.connect());
}

async function loadIps() {
  ips = { at: R.state.since };
  const one = async (k) => { try { ips[k] = await R.publicIp(k); } catch { ips[k] = { error: true }; } render(); };
  await Promise.all([S().mode !== 'dns' && one('tunnel'), one('direct')]);
}

function home() {
  const { status, warning, error, since, delay } = R.state;
  const busy = status === 'connecting' || ui.busy.has('connect');
  const s = S();
  const n = s.apps.length;
  const which = s.mode === 'proxy' ? tr('فقط برنامه‌های روی پروکسی') : s.appMode === 'all' || !n ? tr('همه‌ی برنامه‌ها از VPN می‌روند') : s.appMode === 'only' ? tr`فقط ${num(n)} برنامه از VPN می‌رود` : tr`همه به‌جز ${num(n)} برنامه از VPN می‌روند`;
  const label = busy ? tr('در حال اتصال…') : on() ? tr('وصل است') : status === 'error' ? tr('وصل نیست') : tr('خاموش');
  const text = busy ? tr('چند لحظه صبر کن.') : status === 'error' ? error : on() ? warning || clock(Date.now() - since) : R.data.servers.length || s.mode === 'dns' ? tr('برای وصل شدن بزن.') : tr('اول یک سرور اضافه کن.');
  const c = chosen();
  const place = (k) => { const v = ips[k]; return !v ? tr('در حال گرفتن IP…') : v.error ? tr('IP معلوم نشد') : [country(v.country), ' · ', h('bdi', { class: 'ltr' }, v.ip)]; };
  return h('div', { class: 'home' },
    h('div', { class: 'top' }, picture('icon.png'), tr('رها')),
    updateNote(),
    h('section', { class: 'core' },
      h('button', { class: `power ${busy ? 'busy' : on() ? (warning ? 'warn' : 'on') : ''}`, 'aria-label': R.active() ? tr('قطع کردن') : tr('وصل کردن'), onclick: power }, icon(busy ? 'wait' : 'power')),
      h('div', { class: 'state' }, label), h('p', { class: `msg ${status === 'error' ? 'err' : 'dim'}`, id: 'msg' }, text)),
    seg('mode', [['tun', tr('تونل کامل')], ['proxy', tr('پروکسی')], ['dns', tr('فقط DNS')]]),
    s.mode === 'proxy' && proxyCard(),
    h('section', { class: 'card flat' }, h('button', { class: 'pick', onclick: () => go(s.mode === 'dns' ? 'settings' : 'servers') },
      s.mode === 'dns' ? h('span', { class: 'tile vpn' }, icon('rules')) : c ? tile(c) : h('span', { class: 'tile vpn' }, icon(s.selected === 'warp' ? 'cloud' : s.selected === 'auto' ? 'bolt' : 'plus')),
      h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, s.mode !== 'dns' && c ? plain(c.name) : R.serverName() || tr('انتخاب سرور'))),
        h('span', { class: 'sub cut' }, s.mode === 'dns' ? tr('IP عوض نمی‌شود؛ برای رفع تحریم') : on() && delay > 0 ? tr`پینگ ${num(delay)} · ${which}` : which)), icon('next'))),
    on() && h('section', { class: 'card stack' },
      h('div', { class: 'pair', id: 'speed' }, speed()),
      s.mode !== 'dns' && h('div', { class: 'way t' }, h('i'), h('span', { class: 'grow cut' }, s.mode === 'proxy' ? tr('با پروکسی: ') : tr('با VPN: '), place('tunnel'))),
      s.disguise && R.disguise.on && h('button', { class: 'way t', onclick: () => go('settings') }, icon('mask'), h('span', { class: 'grow cut' }, tr`موقعیت گوشی: ${townOf(R.disguise)}`)),
      h('div', { class: 'way d' }, h('i'), h('span', { class: 'grow cut' }, s.mode === 'dns' ? tr('IP تو: ') : s.mode === 'proxy' ? tr('بدون پروکسی: ') : tr('بدون VPN: '), place('direct')))));
}
/** The local proxy, for programs that can be told to use one; the rest of the phone is left alone. */
function proxyCard() {
  const at = `127.0.0.1:${S().mixedPort}`;
  return h('section', { class: 'card stack' },
    h('p', { class: 'sub' }, tr('VPN گوشی روشن نمی‌شود. فقط برنامه‌ای که این پروکسی را داخلش بگذاری از سرور می‌رود، و تا وقتی رها روشن است کار می‌کند.')),
    h('button', { class: 'btn main wide', onclick: toTelegram }, icon('next'), tr('وصل کردن تلگرام')),
    h('button', { class: 'set', 'aria-label': tr`کپی نشانی پروکسی ${at}`, onclick: () => phone('copy', at).then(() => toast(tr('نشانی کپی شد'))) }, words(h('bdi', { class: 'ltr' }, at), tr('برای برنامه‌های دیگر؛ نوع SOCKS5 یا HTTP، بدون رمز')), icon('copy')));
}
/** Telegram asks by itself whether to use it. */
const toTelegram = () => act('telegram', async () => {
  if (!R.active()) { if (!R.serverName()) { power(); return; } await R.connect(); }
  await phone('open', `tg://socks?server=127.0.0.1&port=${S().mixedPort}`).catch(() => { throw new Error(tr('تلگرام روی این گوشی پیدا نشد')); });
});
const speed = () => [h('div', null, h('div', { class: 'sub' }, tr('دانلود')), h('div', { class: 'num' }, size(traffic?.down || 0, tr(' بر ثانیه')))), h('div', null, h('div', { class: 'sub' }, tr('آپلود')), h('div', { class: 'num' }, size(traffic?.up || 0, tr(' بر ثانیه')))),
  h('div', { class: 'sub' }, tr`این اتصال: ${size(traffic?.total || 0)}`), h('div', { class: 'sub' }, tr`امروز: ${size(traffic?.today || 0)}`)];
function updateNote() {
  const u = R.update;
  if (u.state === 'ready') return h('div', { class: 'note good' }, icon('bolt'), h('span', { class: 'grow' }, tr`نسخه‌ی ${u.version} آماده است`), h('button', { class: 'btn main', onclick: () => act('install', () => R.installUpdate()) }, tr('به‌روزرسانی')));
  if (u.state !== 'downloading') return coreNote();
  return h('div', { class: 'note good' }, h('div', { class: 'grow' }, tr`در حال دانلود نسخه‌ی ${u.version}`, h('progress', { max: u.size || 1, value: u.got || 0 })), h('button', { class: 'btn', onclick: () => phone('cancelInstall') }, tr('لغو')));
}

/** The same for the cores; a new Raha goes first, as it brings its own. */
function coreNote() {
  const w = R.coreWork;
  if (w) {
    return h('div', { class: 'note good' }, h('div', { class: 'grow' }, tr`${w.trial ? tr('در حال امتحان') : tr('در حال دانلود')} هسته‌ی ${coreName(w)}`, h('progress', w.trial ? {} : { max: w.size || 1, value: w.got || 0 })),
      !w.trial && h('button', { class: 'btn', onclick: () => phone('coreCancel') }, tr('لغو')));
  }
  const l = R.cores.offers;
  if (!l.length) return null;
  return h('div', { class: 'note good' }, icon('bolt'), h('span', { class: 'grow' }, tr`هسته‌ی تازه آمد: ${l.map(coreName).join(tr(' و '))}`, h('span', { class: 'sub' }, h('br'), tr`برای کیفیت بهتر کانفیگ‌ها؛ ${size(l.reduce((n, o) => n + o.size, 0))}`)),
    h('button', { class: 'btn main', onclick: newCores }, tr('به‌روزرسانی')));
}
const newCores = () => act('cores', () => R.installCores(), tr('هسته به‌روز شد'));

// --- servers ---
const NET = { xhttp: 'XHTTP', mkcp: 'mKCP' };
const TYPE = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', shadowsocks: 'Shadowsocks', hysteria2: 'Hysteria2', hysteria: 'Hysteria', tuic: 'TUIC', wireguard: 'WireGuard', anytls: 'AnyTLS', socks: 'SOCKS', naive: 'Naive', http: 'HTTP', ssh: 'SSH', shadowtls: 'ShadowTLS' };
const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/u;
const plain = (name) => name.replace(FLAG, ' ').replace(/\s+/g, ' ').trim().replace(/^[-|·_ ]+/, '') || name;
const isOpen = (o) => !(o.tls?.enabled || (isXray({ outbound: o }) ? o.secure : ['wireguard', 'shadowsocks', 'vmess', 'hysteria', 'hysteria2', 'tuic', 'ssh'].includes(o.type)));
function tile(s) {
  // Where it is as it answered itself, and until then what its name says.
  const c = /^[A-Z]{2}$/.test(s.country) ? String.fromCodePoint(...[...s.country].map((x) => x.charCodeAt(0) - 65 + 0x1F1E6)) : FLAG.exec(s.name)?.[0];
  return c ? h('span', { class: 'tile flag', role: 'img', 'aria-label': country([...c].map((x) => String.fromCharCode(x.codePointAt(0) - 0x1F1E6 + 65)).join('')) }, c) : h('span', { class: 'tile' }, icon('servers'));
}
function ms(s) {
  if (R.testing?.has(s.id)) return h('span', { class: 'ms dim' }, '…');
  const d = s.delay;
  return d === undefined ? null : d > 0 ? h('span', { class: `ms ${d < 300 ? 'g' : d < 700 ? 'm' : 'b'}` }, num(d)) : h('span', { class: 'ms x' }, d === -2 ? tr('نامعتبر') : tr('بی‌جواب'));
}
/** A measured speed counts for a day; after that the server may be another one. */
const speedOf = (s) => (s.speed >= 0 && Date.now() - s.speedAt < 86400e3 ? s.speed : undefined);
function rate(s) {
  if (R.speeding?.id === s.id) return h('span', { class: 'rate' }, tr('در حال تست…'));
  const v = speedOf(s);
  return v === undefined ? null : h('span', { class: `rate ${v >= 1e6 ? 'g' : v >= 3e5 ? 'm' : 'b'}` }, v ? size(v, tr('/ث')) : tr('دانلود نشد'));
}
const figures = (s) => [ms(s), rate(s)].filter(Boolean);
/** Measures the real download speed. It costs quota and maybe mobile data, so that is said before. */
async function speedTest(list) {
  const ids = list.filter((s) => s.outbound).map((s) => s.id);
  if (!ids.length) { toast(tr('هنوز سروری نداری')); return; }
  const n = Math.min(ids.length, MOST);
  if (ids.length > 1 && !await ask({ title: tr('تست سرعت'), ok: tr('شروع'), text: [
    tr`از هر سرور چند مگابایت دانلود می‌شود تا سرعت واقعی‌اش معلوم شود؛ روی هم حداکثر ${size(n * 3 * 2 ** 20)} از حجم سرورهایت. تا حدود ${num(Math.max(1, Math.round(n / 10)))} دقیقه طول می‌کشد و هر وقت بخواهی متوقفش می‌کنی.`,
    ids.length > MOST && tr` فقط ${num(MOST)} سروری که کمترین پینگ را دارند تست می‌شوند.`].filter(Boolean).join('') })) return;
  act('speed', () => R.speed(ids), (r) => (!r ? tr('تست سرعت متوقف شد') : r.best ? tr`تندترین: ${plain(r.best.name)}، ${size(r.best.speed, tr('/ث'))}` : tr('از هیچ سروری چیزی دانلود نشد')));
}
const speedText = () => (R.speeding.total ? tr`تست سرعت: ${num(R.speeding.done + 1)} از ${num(R.speeding.total)}` : tr('تست سرعت: اول پینگ سرورها…'));
function serverRow(s) {
  const o = s.outbound;
  const sel = S().selected === s.id;
  return h('div', { class: `srv ${sel ? 'sel' : ''} ${o ? '' : 'no'}` },
    h('button', { class: 'pick', disabled: !o, 'aria-pressed': String(sel), onclick: () => act('select', () => R.select(s.id)) }, tile(s),
      h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, plain(s.name))),
        o ? h('span', { class: 'meta' }, h('span', { class: 'chip ltr' }, `${TYPE[o.type] || o.type}${isXray(s) && NET[o.network] ? ` ${NET[o.network]}` : ''}`), isOpen(o) && h('span', { class: 'chip warn' }, tr('بدون رمزنگاری')),
          o.tls?.insecure && h('span', { class: 'chip warn' }, tr('گواهی بررسی نمی‌شود'))) : h('span', { class: 'sub cut' }, s.unsupported)), h('span', { id: `ms-${s.id}`, class: 'figs' }, figures(s))),
    iconBtn('more', tr`کارهای ${plain(s.name)}`, () => menu(plain(s.name), [
      o && ['gauge', tr('تست سرعت'), () => speedTest([s])],
      ['copy', tr('کپی لینک'), () => phone('copy', s.raw).then(() => toast(tr('لینک کپی شد')))],
      ['qr', tr('نمایش QR'), () => showQr(plain(s.name), s.raw)],
      ['edit', tr('تغییر نام'), async () => { const n = await ask({ title: tr('نام سرور'), value: s.name, ok: tr('ذخیره') }); if (n) R.rename('servers', s.id, n); }],
      ['trash', tr('حذف'), async () => { if (await ask({ title: tr('این سرور حذف شود؟'), text: s.name, ok: tr('حذف'), danger: true })) R.removeServer(s.id); }, 'bad']])));
}
function specialRow(id, name, text, i) {
  const sel = S().selected === id;
  return h('div', { class: `srv ${sel ? 'sel' : ''}` }, h('button', { class: 'pick', 'aria-pressed': String(sel), onclick: () => act('select', () => R.select(id)) },
    h('span', { class: 'tile vpn' }, icon(i)), h('span', { class: 'name' }, h('span', { class: 'cut' }, name), h('span', { class: 'sub cut' }, text))));
}
function group(id, name, sub) {
  let list = R.data.servers.filter((s) => s.groupId === id);
  const q = ui.search.trim().toLowerCase();
  const all = list.length;
  if (q) list = list.filter((s) => `${s.name} ${s.server || ''} ${TYPE[s.outbound?.type] || ''}`.toLowerCase().includes(q));
  if ((!all && !sub) || (q && !list.length)) return null;
  if (ui.sort) { const v = (s) => (speedOf(s) ? -s.speed : speedOf(s) === 0 ? 5e6 : s.delay > 0 ? s.delay : s.delay === undefined ? 1e6 : 1e7); list = [...list].sort((a, b) => v(a) - v(b)); }
  const shown = !ui.closed.has(id) || !!q;
  const i = sub?.info;
  const days = i?.expire ? Math.ceil((i.expire * 1000 - Date.now()) / 86400e3) : null;
  const bits = [tr`${num(all)} سرور`, i?.total && tr`${size(i.used)} از ${size(i.total)}`, days !== null && (days < 0 ? tr('منقضی شده') : tr`${num(days)} روز مانده`), sub && ago(sub.updatedAt), /^http:/i.test(sub?.url) && tr('لینک ناامن (http)')].filter(Boolean).join(' · ');
  const fill = i?.total ? h('i') : null;
  if (fill) fill.style.width = `${Math.min(100, (i.used / i.total) * 100)}%`;
  const updating = ui.busy.has(`sub${id}`);
  return h('section', { class: 'card flat' },
    h('div', { class: 'group' }, h('button', { class: 'fold', 'aria-expanded': String(shown), onclick: () => { if (ui.closed.has(id)) ui.closed.delete(id); else ui.closed.add(id); render(); } }, icon('down'),
      h('span', { class: 'grow' }, h('h2', { class: 'cut' }, h('bdi', null, name)), h('span', { class: 'sub cut' }, bits))),
    sub && iconBtn(updating ? 'wait' : 'refresh', tr('به‌روزرسانی ساب'), () => act(`sub${id}`, () => R.refreshSub(sub), (r) => tr`${num(r.count)} سرور دریافت شد`), { disabled: updating, class: `icon ${updating ? 'spin' : ''}` }),
    iconBtn('more', tr`کارهای ${name}`, () => menu(name, [
      ['bolt', tr('پینگ این گروه'), () => act('test', () => R.test(id))],
      ['gauge', tr('تست سرعت این گروه'), () => speedTest(R.data.servers.filter((s) => s.groupId === id))],
      ['broom', tr('حذف بی‌جواب‌ها'), async () => { const n = R.data.servers.filter((s) => s.groupId === id && s.delay < 0).length; if (!n) toast(tr('سرور بی‌جوابی نیست')); else if (await ask({ title: tr`${num(n)} سرور بی‌جواب حذف شود؟`, ok: tr('حذف'), danger: true })) R.removeDead(id); }],
      sub && ['copy', tr('کپی لینک ساب'), () => phone('copy', sub.url).then(() => toast(tr('لینک ساب کپی شد')))],
      sub && ['qr', tr('نمایش QR'), () => showQr(sub.name, sub.url)],
      sub && ['edit', tr('تغییر نام'), async () => { const n = await ask({ title: tr('نام ساب'), value: sub.name, ok: tr('ذخیره') }); if (n) R.rename('subs', id, n); }],
      sub && ['trash', tr('حذف ساب'), async () => { if (await ask({ title: tr('ساب و همه‌ی سرورهایش حذف شود؟'), text: sub.name, ok: tr('حذف'), danger: true })) R.removeSub(id); }, 'bad']]))),
    fill && h('div', { class: 'bar' }, fill), sub?.error && h('p', { class: 'sub b', dir: 'auto' }, tr`به‌روزرسانی نشد: ${sub.error}`),
    shown && list.map(serverRow));
}
function servers() {
  const { servers: list, subs, warp } = R.data;
  if (!list.length && !subs.length) {
    return h('div', { class: 'stack' }, head(tr('سرورها')), h('section', { class: 'card empty' }, h('span', { class: 'tile vpn' }, icon('servers')), h('b', null, tr('هنوز سروری نداری')),
      h('p', null, tr('لینک کانفیگ یا سابی را که گرفته‌ای اضافه کن.'))), btn('plus', tr('اضافه کردن سرور'), adder, { kind: 'main wide' }), warp && specialRow('warp', 'Cloudflare WARP', tr('بدون سرور شخصی'), 'cloud'));
  }
  const testing = !!R.testing;
  const several = list.filter((s) => s.outbound).length > 1;
  return h('div', { class: 'stack' },
    head(tr('سرورها'), iconBtn('sort', tr('سریع‌ترها اول'), () => { ui.sort = !ui.sort; render(); }, { 'aria-pressed': String(ui.sort), class: `icon ${ui.sort ? 'g' : ''}` }),
      iconBtn(testing ? 'close' : 'bolt', testing ? tr('توقف تست') : tr('پینگ همه'), () => (testing ? R.stopTest() : act('test', () => R.test())), { class: `icon ${testing ? 'b' : ''}` }), !testing && list.length > 0 && iconBtn('gauge', tr('تست سرعت'), () => speedTest(list)), iconBtn('plus', tr('اضافه کردن سرور'), adder, { class: 'icon g' })),
    R.speeding && h('p', { class: 'sub', id: 'speeding' }, speedText()),
    list.length > 12 && h('input', { type: 'search', id: 'search', placeholder: tr('جست‌وجوی سرور'), value: ui.search, oninput: (e) => { ui.search = e.target.value; render(); } }),
    !ui.search && (several || warp) && h('section', { class: 'card flat' }, several && specialRow('auto', tr('خودکار'), active() || tr('همیشه سریع‌ترین سرور'), 'bolt'), warp && specialRow('warp', 'Cloudflare WARP', tr('بدون سرور شخصی'), 'cloud')),
    subs.map((s) => group(s.id, s.name, s)), group('manual', tr('کانفیگ‌های من')));
}
/** With "auto": which one it is using now. */
function active() {
  if (!on() || S().selected !== 'auto' || !/^server-\d+$/.test(traffic?.active)) return '';
  const s = R.data.servers.filter((x) => x.outbound && (isXray(x) || R.known?.get(x.id) !== false))[Number(traffic.active.slice(7))];
  return s ? tr`الان: ${plain(s.name)}` : '';
}

function adder(text = '') {
  const typed = typeof text === 'string' ? text : '';
  const box = h('textarea', { id: 'addBox', rows: 2, value: typed, placeholder: tr('لینک ساب یا کانفیگ؛ چند تا هم با هم می‌شود') });
  const buttons = () => [...$('dlg').querySelectorAll('.way,.btn')];
  const go1 = (t) => act('add', async () => {
    if (!t.trim()) throw new Error(tr('هنوز چیزی ننوشته‌ای'));
    buttons().forEach((b) => { b.disabled = true; });
    add.textContent = tr('در حال اضافه کردن…');
    try { const r = await R.add(t); shut(); go('servers'); return r; } finally { buttons().forEach((b) => { b.disabled = false; }); add.textContent = tr('اضافه کن'); }
  }, (r) => (r.added ? tr`${num(r.added)} سرور اضافه شد` : tr('این‌ها را از قبل داشتی')));
  const way = (i, name, sub, fn, main) => h('button', { class: `way ${main ? 'main' : ''}`, onclick: () => act('way', fn) }, icon(i), h('b', null, name), h('small', null, sub));
  const fromPicture = async (p) => {
    const codes = await qr.read(p);
    if (!codes.length) throw new Error(tr('در این عکس کد QR پیدا نشد'));
    go1(codes.join('\n'));
  };
  const fromClipboard = async () => {
    const t = await phone('paste');
    if (t.picture) return fromPicture(t.picture);
    if (!t.trim()) throw new Error(tr('چیزی کپی نکرده‌ای'));
    box.value = t; go1(t);
  };
  const fromFile = async () => {
    const f = await phone('openFile');
    if (!f) return;
    if (f.picture) return fromPicture(f.picture);
    box.value = f.text; go1(f.text);
  };
  const add = h('button', { class: `btn wide ${typed ? 'main' : ''}`, onclick: () => go1(box.value) }, tr('اضافه کن'));
  box.addEventListener('input', () => add.classList.toggle('main', !!box.value.trim()));
  open('', h('div', { class: 'row' }, h('h1', null, tr('اضافه کردن سرور')), iconBtn('close', tr('بستن'), shut)),
    // A link that came from another app only waits for a yes.
    !typed && h('div', { class: 'ways' }, way('paste', tr('از کلیپ‌بورد'), tr('هر چه کپی کرده‌ای'), fromClipboard, true), way('qr', tr('اسکن QR'), tr('با دوربین گوشی'), () => scanQr(go1)), way('file', tr('از فایل'), tr('یا از عکس QR'), fromFile)),
    !typed && h('div', { class: 'or' }, tr('یا خودت بنویس')), box, h('div', { class: 'end' }, add));
}
/** The camera, until it sees a code. It is off again as soon as this closes. */
async function scanQr(found) {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }); } catch (e) {
    throw new Error(e.name === 'NotAllowedError' ? tr('برای اسکن باید اجازه‌ی دوربین را بدهی') : tr('دوربین باز نشد'));
  }
  const stop = () => stream.getTracks().forEach((t) => t.stop());
  const video = h('video', { playsInline: true, muted: true, autoplay: true });
  video.srcObject = stream;
  open('full scan', h('div', { class: 'row' }, h('h1', null, tr('اسکن QR')), iconBtn('close', tr('بستن'), shut)), h('div', { class: 'view' }, video, h('i')), h('p', { class: 'dim' }, tr('کد را داخل کادر بگیر؛ خودش اضافه می‌شود.')));
  while (video.isConnected && $('dlg').open && !document.hidden) {
    const text = await qr.look(video).catch(() => '');
    if (text && video.isConnected) { stop(); shut(); found(text); return; }
    await new Promise((r) => setTimeout(r, 120));
  }
  stop();
  if (video.isConnected) shut();
}
/** The code of a server or subscription, for somebody else's camera. */
async function showQr(name, text) {
  const c = await qr.draw(text);
  if (!c) { toast(tr('این کانفیگ برای QR زیادی بلند است؛ لینکش را کپی کن'), true); return; }
  open('qr', h('div', { class: 'row' }, h('h1', { class: 'cut' }, h('bdi', null, name)), iconBtn('close', tr('بستن'), shut)), c, h('p', { class: 'sub' }, tr('با دوربین رها روی گوشی یا هر برنامه‌ی V2Ray اسکنش کن. هر کس این کد را داشته باشد، می‌تواند از سرور استفاده کند.')));
}

// --- apps ---
const pictures = new Map();
const seen = new IntersectionObserver((l) => l.forEach(({ isIntersecting, target }) => {
  if (!isIntersecting) return;
  seen.unobserve(target);
  const p = target.dataset.pkg;
  phone('icon', p).catch(() => '').then((src) => { pictures.set(p, src); if (src) target.replaceChildren(h('img', { src, alt: '' })); });
}));
function appTile(pkg) {
  const src = pictures.get(pkg);
  const t = h('span', { class: 'tile' }, src ? h('img', { src, alt: '' }) : icon('apps'));
  if (src === undefined) { t.dataset.pkg = pkg; seen.observe(t); }
  return t;
}
function appsPage() {
  const s = S();
  const l = s.apps;
  const help = { all: tr('همه‌ی برنامه‌ها از VPN می‌روند.'), only: tr('فقط برنامه‌های این فهرست از VPN می‌روند؛ مثلاً یک بازی. بقیه با اینترنت خودت کار می‌کنند.'), except: tr('همه از VPN می‌روند، به‌جز برنامه‌های این فهرست؛ مثلاً برنامه‌ی بانک.') }[s.appMode];
  return h('div', { class: 'stack' }, head(tr('برنامه‌ها')), h('p', { class: 'dim' }, tr('انتخاب کن کدام برنامه‌ها از VPN بروند.')),
    seg('appMode', [['all', tr('همه')], ['only', tr('فقط این‌ها')], ['except', tr('همه به‌جز این‌ها')]]), h('p', { class: 'sub' }, help),
    s.appMode !== 'all' && [!l.length && h('div', { class: 'note' }, icon('warn'), h('span', null, tr('تا برنامه‌ای انتخاب نکنی، همه از VPN می‌روند.'))), btn('plus', tr('انتخاب برنامه‌ها'), picker, { kind: 'main wide' }),
      l.length > 0 && h('section', { class: 'card flat' }, l.map((a) => h('div', { class: 'app row pick' }, appTile(a.pkg), h('span', { class: 'name cut' }, h('bdi', null, a.name)),
        iconBtn('close', tr`برداشتن ${a.name}`, () => set({ apps: S().apps.filter((x) => x.pkg !== a.pkg) })))))],
    s.mode !== 'tun' && h('div', { class: 'note' }, icon('warn'), h('span', null, s.mode === 'dns' ? tr('در حالت «فقط DNS» این انتخاب اثری ندارد.') : tr('در حالت «پروکسی» این انتخاب اثری ندارد؛ پروکسی را داخل خود برنامه می‌گذاری.'))));
}
async function picker() {
  const list = h('div', { class: 'list' }, h('p', { class: 'dim empty' }, tr('در حال خواندن برنامه‌ها…')));
  const picked = new Map(S().apps.map((a) => [a.pkg, a]));
  let system = false;
  const draw = () => {
    const q = find.value.trim().toLowerCase();
    const l = apps.filter((a) => (system || q || !a.system || picked.has(a.pkg)) && (!q || `${a.name} ${a.pkg}`.toLowerCase().includes(q)));
    list.replaceChildren(...l.map((a) => h('label', { class: 'app row pick' }, appTile(a.pkg), h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, a.name)), h('span', { class: 'sub cut ltr' }, a.pkg)),
      h('input', { type: 'checkbox', class: 'check', checked: picked.has(a.pkg), onchange: (e) => { if (e.target.checked) picked.set(a.pkg, { name: a.name, pkg: a.pkg }); else picked.delete(a.pkg); } }))),
    ...(q || system ? [] : [h('button', { class: 'btn wide', onclick: () => { system = true; draw(); } }, tr('نشان دادن برنامه‌های خود گوشی'))]));
  };
  const find = h('input', { type: 'search', placeholder: tr('جست‌وجوی برنامه'), oninput: () => apps && draw() });
  open('full', h('div', { class: 'row' }, h('h1', null, tr('انتخاب برنامه‌ها')), h('button', { class: 'btn main', onclick: () => { const l = [...picked.values()]; shut(); set({ apps: l }); } }, tr('تمام'))), find, list);
  try { apps ||= (await phone('apps')).sort((a, b) => a.name.localeCompare(b.name, getLang())); draw(); } catch (e) { shut(); toast(e.message, true); }
}

// --- settings ---
const words = (title, text) => h('span', { class: 'txt' }, title, text && h('span', { class: 'sub' }, h('br'), text));
const toggle = (key, title, text) => h('label', { class: 'set' }, words(title, text), h('input', { type: 'checkbox', class: 'sw', checked: S()[key], onchange: (e) => set({ [key]: e.target.checked }) }));
function choose(key, title, text, options) {
  const sel = h('select', { 'aria-label': title, onchange: (e) => set({ [key]: typeof S()[key] === 'number' ? Number(e.target.value) : e.target.value }) }, options.map(([v, l]) => h('option', { value: v }, l)));
  sel.value = String(S()[key]);
  return h('div', { class: 'set' }, words(title, text), sel);
}
const field = (key, title, text, placeholder) => h('label', { class: 'set' }, words(title, text), h('input', { type: typeof S()[key] === 'number' ? 'number' : 'text', dir: 'ltr', placeholder, value: S()[key], onchange: (e) => set({ [key]: typeof S()[key] === 'number' ? Number(e.target.value) : e.target.value.trim() }) }));
const line = (title, text, onclick, i = 'next') => h('button', { class: 'set', onclick }, words(title, text), icon(i));
const names = (t) => [...Object.entries(t).map(([k, v]) => [k, tr(v.label)]), ['custom', tr('دلخواه')]];
const section = (title, ...rows) => h('section', null, h('h2', null, title), h('div', { class: 'card' }, rows));

/** The phone keeps it, since the notification needs it too; the page then starts afresh. */
function languageRow() {
  const sel = h('select', { 'aria-label': tr('زبان / Language'), onchange: async (e) => { await R.flush(); phone('language', e.target.value); } }, Object.entries(LANGS).map(([k, l]) => h('option', { value: k }, l.name)));
  sel.value = getLang();
  return h('div', { class: 'set' }, words(tr('زبان / Language')), sel);
}

// --- incognito ---
/** @param {boolean} first right after switching it on: what is still missing comes before how it works */
async function disguiseHelp(first = false) {
  R.disguise = await phone('disguise');
  const missing = !R.disguise.allowed;
  const steps = R.disguise.dev ? [tr('۱. دکمه‌ی پایین را بزن تا «گزینه‌های توسعه‌دهنده» باز شود.'), tr('۲. «انتخاب برنامه‌ی موقعیت ساختگی» (Select mock location app) را پیدا کن و بزن.'), tr('۳. «رها» را انتخاب کن و برگرد.')]
    : [tr('۱. دکمه‌ی پایین را بزن تا «درباره‌ی گوشی» باز شود.'), tr('۲. روی «شماره‌ی ساخت» (Build number) هفت بار پشت هم بزن. در بعضی گوشی‌ها داخل «اطلاعات نرم‌افزار» است.'), tr('۳. برگرد به رها و دوباره همین‌جا بیا تا قدم بعدی را بگویم.')];
  open('', h('h2', null, first && missing ? tr('یک قدم مانده') : tr('حالت ناشناس')),
    h('div', { class: 'stack' },
      !(first && missing) && h('p', null, tr('تا «تونل کامل» وصل است، گوشی به همه‌ی برنامه‌ها می‌گوید در شهر سرور هستی. با قطع شدن VPN، موقعیت واقعی برمی‌گردد.')),
      missing && [h('p', { class: 'dim' }, tr('اندروید فقط وقتی اجازه‌ی عوض کردن موقعیت را می‌دهد که خودت رها را انتخاب کنی. این کار یک بار است:')), steps.map((x) => h('p', null, x))],
      h('p', { class: 'dim' }, tr('تا روشن است، اسنپ، نشان، نقشه و برنامه‌ی بانک هم جای تو را اشتباه می‌بینند. بعضی برنامه‌ها هم می‌فهمند موقعیت ساختگی است.')),
      !(first && missing) && h('p', { class: 'dim' }, tr('ردت را کمتر می‌کند، ولی کاملاً ناشناست نمی‌کند: حساب‌هایی که با آن‌ها وارد شده‌ای و سیم‌کارتت همان است.'))),
    h('div', { class: 'end' }, missing && h('button', { class: 'btn main', onclick: () => { shut(); phone('mockSettings').catch((e) => toast(e.message, true)); } }, R.disguise.dev ? tr('باز کردن تنظیمات') : tr('باز کردن «درباره‌ی گوشی»')),
      h('button', { class: missing ? 'btn' : 'btn main', onclick: shut }, missing ? tr('بعداً') : tr('فهمیدم'))));
}
const townOf = (d) => `${country(d.country)}${d.city ? tr`، ${d.city}` : ''}`;
function disguiseSection() {
  const s = S(); const d = R.disguise;
  const clockIn = () => phone('clockSettings').catch((e) => toast(e.message, true));
  return section(tr('حالت ناشناس'),
    h('label', { class: 'set' }, words(tr('موقعیت گوشی مثل سرور'), tr('برنامه‌ها و سایت‌ها به جای شهر خودت، شهر سرور را می‌بینند')),
      h('input', { type: 'checkbox', class: 'sw', checked: s.disguise, onchange: (e) => { const yes = e.target.checked; set({ disguise: yes }); if (yes) phone('disguise').then((v) => { R.disguise = v; render(); if (!v.allowed) disguiseHelp(true); }); } })),
    s.disguise && (!d.allowed ? line(tr('یک قدم مانده'), tr('رها باید در تنظیمات اندروید انتخاب شود؛ بزن تا بگویم چطور'), () => disguiseHelp(true))
      : h('div', { class: 'set' }, words(d.on ? townOf(d) : s.mode !== 'tun' ? tr('فقط با «تونل کامل»') : on() ? tr('در حال پیدا کردن جای سرور…') : tr('با وصل شدن شروع می‌شود'), d.on ? tr('الان گوشی این‌جا را نشان می‌دهد') : ''))),
    s.disguise && d.on && !d.clock && line(tr('ساعت گوشی هنوز مثل سرور نیست'), tr`اندروید نمی‌گذارد برنامه ساعت را عوض کند. اگر خواستی، خودت منطقه‌ی زمانی را روی ${d.zone} بگذار`, clockIn),
    d.away && line(tr('ساعت گوشی را برگردان'), tr`هنوز روی ساعت سرور است؛ قبلاً ${d.away} بود`, clockIn),
    line(tr('این چه کار می‌کند؟'), '', () => disguiseHelp()));
}

function settings() {
  const s = S();
  const w = R.data.warp;
  return h('div', { class: 'stack' }, head(tr('تنظیمات')),
    section(tr('برنامه'), choose('theme', tr('ظاهر'), '', [['system', tr('مثل گوشی')], ['dark', tr('تیره')], ['light', tr('روشن')]]), languageRow(), toggle('boot', tr('وصل شدن بعد از روشن شدن گوشی')),
      line(tr('دکمه‌ی رها در بالای گوشی'), tr('در نوار تنظیمات سریع، کنار وای‌فای؛ با یک لمس وصل و قطع می‌شود'), () => offerTile(true), 'plus'),
      line(tr('همیشه روشن و بستن نشتی'), tr('در تنظیمات اندروید: «VPN همیشه روشن» و «مسدود کردن اتصال بدون VPN»'), () => phone('vpnSettings').catch((e) => toast(e.message, true))),
      choose('subInterval', tr('به‌روزرسانی خودکار ساب‌ها'), tr('وقتی برنامه را باز می‌کنی'), [[0, tr('خاموش')], [6, tr('هر ۶ ساعت')], [12, tr('هر ۱۲ ساعت')], [24, tr('هر روز')]])),
    disguiseSection(),
    section(tr('پروکسی'), field('mixedPort', tr('پورت'), tr('اگر عوضش کنی، در تلگرام هم باید دوباره وصلش کنی'), '2080'),
      toggle('proxyToo', tr('همراه VPN هم روشن باشد'), tr('تا تلگرامی که روی پروکسی گذاشته‌ای با «تونل کامل» هم کار کند'))),
    section(tr('سایت‌های ایرانی و تبلیغ'), toggle('bypassIran', tr('سایت‌های ایرانی بدون VPN'), tr('بانک و سایت‌های داخلی با اینترنت خودت باز می‌شوند')), toggle('blockAds', tr('بستن تبلیغ‌ها'), tr('سایت‌های تبلیغاتی باز نمی‌شوند')),
      h('div', { class: 'set' }, words(tr('فهرست سایت‌ها'), Object.keys(R.rules).length ? tr`به‌روزشده ${ago(Math.min(...Object.values(R.rules)))}` : tr('هنوز دانلود نشده؛ فعلاً فقط نشانی‌های ir. شناخته می‌شوند')),
        btn('refresh', tr('دانلود'), () => act('rules', () => R.updateRules(), tr('فهرست سایت‌ها به‌روز شد')), { busy: 'rules', busyText: tr('صبر کن…') }))),
    section('DNS', choose('dnsMode', tr('DNS حالت «فقط DNS»'), '', names(DNS_ALL)), s.dnsMode === 'custom' && field('dnsModeCustom', tr('نشانی'), '', 'https://1.1.1.1/dns-query'),
      choose('dnsRemote', tr('DNS داخل VPN'), '', names(DNS_REMOTE)), s.dnsRemote === 'custom' && field('dnsRemoteCustom', tr('نشانی'), '', 'https://1.1.1.1/dns-query'),
      choose('dnsDirect', tr('DNS بدون VPN'), tr('برای سایت‌های ایرانی و خود سرور'), names(DNS_DIRECT)), s.dnsDirect === 'custom' && field('dnsDirectCustom', tr('نشانی'), '', 'udp://1.1.1.1')),
    section(tr('اگر وصل نمی‌شوی یا کند است'), choose('fragment', tr('تکه‌تکه کردن شروع اتصال'), tr('برای رد شدن از فیلترینگ'), [['off', tr('خاموش')], ['record', tr('ملایم')], ['tcp', tr('قوی')]]), toggle('mux', tr('ادغام اتصال‌ها (Mux)'), tr('فقط اگر سرور پشتیبانی کند')),
      toggle('blockQuic', tr('بستن QUIC'), tr('اگر یوتیوب یا اینستاگرام کند است')), toggle('ipv6', 'IPv6'), field('mtu', 'MTU', tr('اگر بعضی سایت‌ها نصفه باز می‌شوند، ۱۲۸۰ بگذار'))),
    section('Cloudflare WARP', !w ? h('div', { class: 'set' }, words(tr('حساب رایگان WARP'), tr('با زدن دکمه، یک حساب ناشناس در Cloudflare ساخته می‌شود و شرایط استفاده‌اش را می‌پذیری.')), btn('plus', tr('ساختن'), () => act('warp', () => R.warpRegister(), tr('حساب WARP ساخته شد')), { busy: 'warp', busyText: tr('صبر کن…') }))
      : [choose('warpMode', tr('همراه سرور'), '', [['off', tr('خاموش')], ['before', tr('اول WARP، بعد سرور')], ['after', tr('اول سرور، بعد WARP')]]), field('warpEndpoint', 'Endpoint', tr('خالی یعنی پیش‌فرض'), '162.159.192.1:2408'),
        h('div', { class: 'set' }, words(tr('پیدا کردن Endpoint سالم'), ui.scan || tr('اگر WARP وصل نمی‌شود')), btn('bolt', tr('جست‌وجو'), scan, { busy: 'scan', busyText: tr('صبر کن…') })),
        !w.plus && line(tr('کلید WARP+'), '', async () => { const k = await ask({ title: tr('کلید WARP+'), value: '', ok: tr('ثبت') }); if (k) act('warp', () => R.warpLicense(k), tr('کلید ثبت شد')); }), line(tr('حذف حساب WARP'), '', async () => { if (await ask({ title: tr('حساب WARP حذف شود؟'), ok: tr('حذف'), danger: true })) R.warpRemove(); }, 'trash')]),
    section(tr('پشتیبان'), line(tr('ذخیره‌ی پشتیبان'), tr('سرورها، ساب‌ها و تنظیمات در یک فایل؛ کلید سرورها هم داخلش است'), () => act('backup', () => phone('saveFile', 'raha-backup.json', R.backup()), (r) => r && tr('پشتیبان ذخیره شد')), 'down'),
      line(tr('برگرداندن پشتیبان'), tr('فایل پشتیبان رهای ویندوز را هم می‌خواند'), () => act('restore', async () => { const f = await phone('openFile'); if (!f || !await ask({ title: tr('پشتیبان برگردد؟'), text: tr('سرورها و تنظیمات فعلی با فایل پشتیبان جایگزین می‌شوند.'), ok: tr('برگردان'), danger: true })) return false; await R.restore(f.text); return true; }, (r) => r && tr('پشتیبان برگشت')), 'up')),
    section(tr('درباره'), h('div', { class: 'set' }, words(tr`رها ${R.info.version}`), btn('refresh', tr('بررسی نسخه'), () => act('update', () => R.checkUpdate(), () => (R.update.state === 'ready' ? tr`نسخه‌ی ${R.update.version} آماده است` : tr('تازه‌ترین نسخه را داری'))), { busy: 'update', busyText: tr('صبر کن…') })),
      h('div', { class: 'set' }, words(tr('هسته‌ها'), h('bdi', { class: 'ltr' }, `Xray ${R.cores.xray} · sing-box ${R.info.core}`)),
        R.cores.offers.length ? btn('bolt', tr('به‌روزرسانی'), newCores, { kind: 'main', busy: 'cores', busyText: tr('صبر کن…') }) : btn('refresh', tr('بررسی'), () => act('cores', () => R.checkCores(), () => (R.cores.offers.length ? tr('هسته‌ی تازه آمده است') : tr('تازه‌ترین هسته‌ها را داری'))), { busy: 'cores', busyText: tr('صبر کن…') })),
      R.cores.own && line(tr('برگشتن به هسته‌های خود رها'), tr('اگر بعد از به‌روزرسانی هسته، کانفیگی خراب شد'), async () => { if (await ask({ title: tr('هسته‌های خود رها برگردند؟'), text: tr('اتصال یک لحظه قطع و وصل می‌شود.'), ok: tr('برگردان') })) act('cores', () => R.ownCores(), tr('هسته‌های خود رها برگشتند')); }, 'refresh'),
      toggle('updateCheck', tr('خبر دادن از نسخه‌ی تازه'), tr('هم خود رها، هم هسته‌ها')), choose('logLevel', tr('جزئیات گزارش'), tr('با «همه‌چیز» نام سایت‌هایی که باز می‌کنی هم ثبت می‌شود'), [['error', tr('فقط خطاها')], ['warn', tr('معمولی')], ['info', tr('بیشتر')], ['debug', tr('همه‌چیز')]]),
      line(tr('گزارش کار هسته'), tr('اگر مشکلی هست، این کمک می‌کند'), logs), line(tr('کد برنامه در گیت‌هاب'), tr('رها متن‌باز است (GPL-3.0)'), () => phone('open', 'https://github.com/imimz/raha').catch((e) => toast(e.message, true)))));
}
function scan() {
  act('scan', async () => {
    const l = await R.warpScan((done, total, found) => { ui.scan = tr`${num(done)} از ${num(total)}، ${num(found)} سالم`; if (done % 5 === 0) render(); });
    ui.scan = '';
    if (!l.length) throw new Error(tr('Endpoint سالمی پیدا نشد'));
    R.set({ warpEndpoint: l[0].endpoint });
    return l[0];
  }, (r) => r && tr`سریع‌ترین گذاشته شد (${num(r.ms)})`).finally(() => { ui.scan = ''; render(); });
}
async function logs() {
  const text = await phone('logs');
  const box = h('div', { class: 'list' }, h('pre', { class: 'logs' }, text || tr('هنوز چیزی نیست')));
  open('full', h('div', { class: 'row' }, h('h1', null, tr('گزارش کار')), iconBtn('copy', tr('کپی'), () => phone('copy', text).then(() => toast(tr('کپی شد؛ ممکن است نام سایت‌ها در آن باشد')))), iconBtn('close', tr('بستن'), shut)), box);
  box.scrollTop = box.scrollHeight;
}

// --- the button in the phone's quick settings ---
let offered = false;
/** By itself once, when there is something to connect to; Android asks the user. */
async function offerTile(asked = false) {
  if (!asked && (offered || document.hidden || $('dlg').open || !R.data.servers.length)) return;
  offered = true;
  const r = await phone('tile', asked).catch(() => (asked ? 'manual' : ''));
  if (r === 'added') toast(tr('دکمه‌ی رها بالای گوشی است؛ صفحه را از بالا پایین بکش'));
  if (r !== 'manual') return;
  open('', h('h2', null, tr('دکمه‌ی رها در بالای گوشی')), h('p', { class: 'dim' }, tr('این گوشی نمی‌گذارد برنامه خودش دکمه را اضافه کند. یک بار این کار را بکن:')),
    h('p', null, tr('۱. صفحه را دو بار از بالا پایین بکش تا دکمه‌ها کامل دیده شوند.')), h('p', null, tr('۲. مداد یا «ویرایش» را بزن.')), h('p', null, tr('۳. دکمه‌ی «رها» را بگیر و بین دکمه‌های بالا بگذار.')),
    h('div', { class: 'end' }, h('button', { class: 'btn main', onclick: shut }, tr('فهمیدم'))));
}

// --- the whole ---
const PAGES = { home: [tr('خانه'), 'home', home], servers: [tr('سرورها'), 'servers', servers], apps: [tr('برنامه‌ها'), 'apps', appsPage], settings: [tr('تنظیمات'), 'settings', settings] };
function go(p) { ui.scroll[page] = $('page').scrollTop; page = p; render(); $('page').scrollTop = ui.scroll[p] || 0; }
let theme = '';
let drawing = 0;
function render() {
  if (!R.data || drawing) return;
  drawing = requestAnimationFrame(() => {
    drawing = 0;
    const t = S().theme === 'system' ? ui.system : S().theme;
    if (t !== theme) { theme = t; document.documentElement.dataset.theme = t; phone('bars', t === 'dark'); }
    const at = $('page').scrollTop;
    const f = document.activeElement;
    const typing = f && $('page').contains(f) && /^(INPUT|SELECT)$/.test(f.tagName) && f.type !== 'checkbox';
    // Someone typing into a field keeps it; only the search box is drawn again around the cursor.
    if (typing && f.id !== 'search') { f.addEventListener('blur', render, { once: true }); return; }
    const caret = typing ? f.selectionStart : 0;
    $('page').replaceChildren(PAGES[page][2]());
    $('page').scrollTop = at;
    if (typing) { $('search')?.focus(); $('search')?.setSelectionRange(caret, caret); }
    $('nav').replaceChildren(...Object.entries(PAGES).map(([k, [label, i]]) => h('button', { 'aria-current': k === page ? 'page' : null, onclick: () => go(k) }, h('span', null, icon(i)), label)));
    $('apply').hidden = !(R.dirty && R.active());
  });
}
$('applyBtn').addEventListener('click', () => act('connect', () => R.connect()));
// Back from Android's settings, where Raha may have been chosen or the clock changed.
document.addEventListener('visibilitychange', () => { if (!document.hidden && R.data) phone('disguise').then((v) => { if (JSON.stringify(v) !== JSON.stringify(R.disguise)) { R.disguise = v; render(); } }).catch(() => {}); });
setInterval(() => { if (page === 'home' && on() && !R.state.warning && R.state.status !== 'connecting' && $('msg')) $('msg').textContent = clock(Date.now() - R.state.since); }, 1000);

window.RahaBack = () => { if ($('dlg').open) { shut(); return true; } if (page !== 'home') { go('home'); return true; } return false; };
let early = '';
let drawSoon = 0;
window.RahaPush = (type, value) => {
  if (!R.data) { if (type === 'incoming') early = value; return; }
  if (type === 'traffic') { const was = traffic?.active; traffic = value; if (page === 'home' && $('speed')) $('speed').replaceChildren(...speed()); if (page === 'servers' && was !== value.active) render(); return; }
  if (type === 'system') { ui.system = value; render(); return; }
  if (type === 'incoming') { adder(value); return; }
  if (type === 'installFailed') { if (value) toast(tr`نصب نشد: ${value}`, true); return; }
  if (type === 'connect') { if (!R.active()) power(); return; }
  R.heard(type, value);
  // Only the new sing-box needs a fresh start; the VPN was on its way up, so it goes on with that.
  if (type === 'coreBack') { toast(tr('هسته‌ی تازه روی این گوشی بالا نیامد؛ هسته‌ی قبلی برگشت'), true); if (value === 'sing-box') setTimeout(() => phone('restart', true), 1500); return; }
  // A long list is not drawn again for each flag.
  if (type === 'place') { drawSoon ||= setTimeout(() => { drawSoon = 0; render(); }, 800); return; }
  if (type === 'delay' && (value.ms > 0 || !R.locating)) { const s = R.asked?.[value.i]; if (s && $(`ms-${s.id}`)) $(`ms-${s.id}`).replaceChildren(...figures({ ...(R.data.servers.find((x) => x.id === s.id) || s), delay: value.ms })); return; }
  if (type === 'delay') return;
  if (type === 'speeding' || type === 'speed') {
    if ($('speeding') && R.speeding) $('speeding').textContent = speedText();
    const s = R.data.servers.find((x) => x.id === R.asked?.[value.i]?.id);
    if (s) $(`ms-${s.id}`)?.replaceChildren(...figures(s));
    return;
  }
  if (type === 'state') {
    if (value.status === 'on' && (value.delay > 0 || value.mode === 'dns')) offerTile();
    if (value.status !== 'on') { traffic = null; ips = {}; } else if (value.since !== ips.at && (value.delay !== -1 || value.mode === 'dns')) loadIps();
  }
  render();
};
R.load().then(() => {
  R.auto = true;
  if (R.data.news) { toast(R.data.news); delete R.data.news; R.changed(); }
  render(); R.upkeep(); R.locateSoon(); window.RahaPush('state', R.state); setInterval(() => R.upkeep(), 15 * 60e3);
  if (early) adder(early); else if (R.wish && !R.active()) power(); else offerTile();
}, (e) => { $('page').textContent = e.message; });
