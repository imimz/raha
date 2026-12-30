'use strict';
const $ = (id) => document.getElementById(id);
const { call } = window.raha;
const { tr, num, digits, country, dir, getLang, LANGS } = window.RahaLang;

let S = null;             // last snapshot from the main process
let page = new URLSearchParams(location.search).get('page') || 'home'; // after a change of language: where it was chosen
let conns = null;
let ips = { tunnel: null, direct: null };
let scan = null;
const newCore = {};
let appList = null;
const ui = { search: '', appSearch: '', connSearch: '', sort: false, all: new Set(), busy: new Set(), draft: '', tab: 'servers', closed: new Set() };
const history = Array.from({ length: 60 }, () => [0, 0]);

// ---------- helpers ----------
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
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10', proxy: 'M4 12h5M15 5h5M15 12h5M15 19h5M9 12h6M9 12l6-7M9 12l6 7', servers: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01', apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  rules: 'M6 3v6a4 4 0 004 4h8M14 9l4 4-4 4M6 13v8', dns: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18', warp: 'M7 18a5 5 0 01-.5-10A6 6 0 0118 9.5a4.3 4.3 0 010 8.5z',
  conns: 'M4 8h14l-4-4M20 16H6l4 4', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6', logs: 'M5 4h14v16H5zM8 9h8M8 13h8M8 17h5',
  power: 'M12 3v9M6.5 7a8 8 0 1011 0', wait: 'M12 3a9 9 0 019 9', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', edit: 'M4 20l1-4L16 5l3 3L8 19z',
  refresh: 'M20 11a8 8 0 10-2 6M20 4v7h-7', close: 'M6 6l12 12M18 6L6 18', bolt: 'M13 3L5 14h6l-1 7 8-11h-6z', plus: 'M12 5v14M5 12h14', next: 'M14 6l-6 6 6 6', folder: 'M3 6h6l2 3h10v10H3z', net: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18',
  sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4', moon: 'M20 14.5A8.5 8.5 0 119.5 4 7 7 0 0020 14.5z', screen: 'M3 4h18v12H3zM8 20h8M12 16v4',
  check: 'M5 12.5l4.5 4.5L19 7.5', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4', gauge: 'M4.6 18a9 9 0 1114.8 0M12 14l4-5', sort: 'M4 6h16M4 12h11M4 18h6', paste: 'M9 3h6v4H9zM9 5H6v16h12V5h-3M9 12h6M9 16h4', file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h4',
  link: 'M10 14a4 4 0 005.7 0l3-3A4 4 0 0013 5.3l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1', bring: 'M12 3v11M8 10l4 4 4-4M4 17v4h16v-4', save: 'M12 3v11M8 10l4 4 4-4M4 17v4h16v-4', undo: 'M8 4L4 8l4 4M4 8h10a6 6 0 010 12H8', load: 'M5 20v-9M12 20V4M19 20v-6', shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.500-1-8-4-8-9V6z', pin: 'M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11zM12 8a2 2 0 100 4 2 2 0 000-4z',
  down: 'M6 9l6 6 6-6', warn: 'M12 4L2.500 20h19zM12 10v4M12 17h.01', send: 'M21 4L3 11l6 2.500L11 20l3.500-4.500L18 18z', broom: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11l4 5M14 11l-4 5', lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 017 0v3', key: 'M8 11a4 4 0 100 8 4 4 0 000-8zM11 12l8-8M16 7l3 3',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', `i i-${name}`); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
const ltr = (t) => h('span', { class: 'ltr' }, t);
function size(n, per = '') {
  const u = [tr('بایت'), tr('کیلوبایت'), tr('مگابایت'), tr('گیگابایت'), tr('ترابایت')];
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return `${num(n, { maximumFractionDigits: n < 10 && i > 1 ? 1 : 0 })} ${u[i]}${per}`;
}
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (x) => String(x).padStart(2, '0');
  return digits([Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(p).join(':'));
}
function ago(t) {
  if (!t) return tr('هنوز به‌روز نشده');
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? tr('همین حالا') : m < 60 ? tr`${num(m)} دقیقه پیش` : m < 1440 ? tr`${num(Math.round(m / 60))} ساعت پیش` : tr`${num(Math.round(m / 1440))} روز پیش`;
}

let toastTimer;
function toast(text, err) {
  const t = $('toast');
  t.textContent = text;
  t.className = err ? 'err' : '';
  t.hidePopover(); t.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidePopover(), err ? 6000 : 2600);
}
/** Runs one action at a time per key, shows its failure, and re-renders around it. */
async function act(key, fn, done) {
  if (ui.busy.has(key)) return undefined;
  ui.busy.add(key); render();
  try {
    const r = await fn();
    if (done) toast(typeof done === 'function' ? done(r) : done);
    return r;
  } catch (e) { toast(e.message, true); return undefined; } finally { ui.busy.delete(key); render(); }
}
const set = (patch) => act(`set${Object.keys(patch)}`, () => call('settings', patch));

function ask({ title, text, value, ok = tr('باشه'), danger }) {
  return new Promise((resolve) => {
    const d = $('dlg');
    const input = value !== undefined ? h('input', { type: 'text', value, id: 'dlgInput' }) : null;
    const form = h('form', { method: 'dialog' }, h('h2', null, title), text && h('p', { class: 'dim' }, text), input,
      h('div', { class: 'row end' }, h('button', { class: 'btn', value: '' }, tr('انصراف')), h('button', { class: `btn ${danger ? 'bad' : 'main'}`, value: 'ok' }, ok)));
    // Enter must confirm, and a form submits through its first button.
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input) { e.preventDefault(); d.close('ok'); } });
    d.replaceChildren(form);
    d.className = '';
    d.returnValue = '';
    d.onclose = () => resolve(d.returnValue === 'ok' ? (input ? input.value : true) : null);
    d.showModal();
    input?.select();
  });
}
const iconBtn = (name, label, onclick, extra) => h('button', { class: 'icon', title: label, 'aria-label': label, onclick, ...extra }, icon(name));
function explain(title, body) {
  const d = $('dlg');
  d.className = 'wide';
  d.onclose = null;
  d.replaceChildren(h('h2', null, title), h('div', { class: 'explain', tabIndex: -1 }, body()), h('div', { class: 'row end' }, h('button', { class: 'btn main', onclick: () => d.close() }, tr('فهمیدم'))));
  d.showModal();
}
/** The "!" beside a title. @param {() => Node[]} body made anew each time it opens */
const info = (title, body) => h('button', { class: 'info', type: 'button', title: tr('این چیست؟'), 'aria-label': tr`توضیح ${title}`, onclick: () => explain(title, body) }, '!');
/** A button with a picture. @param {object} [o] { kind: 'main'|'bad'|'small', busy: key in ui.busy, busyText, ...props } */
function btn(name, label, onclick, { kind = '', busy, busyText, disabled, ...props } = {}) {
  const working = busy && ui.busy.has(busy);
  return h('button', { class: `btn ${kind} ${working ? 'spin' : ''}`, type: 'button', disabled: disabled || working, onclick, ...props }, icon(working ? 'wait' : name), working && busyText ? busyText : label);
}
const title = (name, text, ...more) => h('div', { class: 'title' }, icon(name), h('h2', null, text), ...more);
const steps = (...l) => h('ol', null, l.map((x) => h('li', null, x)));
const terms = (...l) => h('dl', null, l.filter(Boolean).map(([a, b]) => h('div', null, h('dt', null, a), h('dd', null, b))));
const para = (x) => h('p', null, x);
const head = (title, text, body) => h('div', { class: 'head' }, h('div', { class: 'row' }, h('h1', null, title), body && info(title, body)), text && h('p', { class: 'dim' }, text));

function toggle(key, title, text) {
  const id = `set-${key}`;
  return h('div', { class: 'set' }, h('label', { class: 'txt', htmlFor: id }, title, text && h('div', { class: 'sub' }, text)),
    h('input', { type: 'checkbox', class: 'sw', id, checked: S.settings[key], onchange: (e) => set({ [key]: e.target.checked }) }));
}
function choose(key, title, text, options) {
  const id = `set-${key}`;
  const sel = h('select', { id, onchange: (e) => set({ [key]: typeof S.settings[key] === 'number' ? Number(e.target.value) : e.target.value }) }, options.map(([v, l]) => h('option', { value: v }, l)));
  sel.value = String(S.settings[key]);
  return h('div', { class: 'set' }, h('label', { class: 'txt', htmlFor: id }, title, text && h('div', { class: 'sub' }, text)), h('div', { class: 'ctl' }, sel));
}
function field(key, title, text, placeholder = '') {
  const id = `set-${key}`;
  const n = typeof S.settings[key] === 'number';
  return h('div', { class: 'set' }, h('label', { class: 'txt', htmlFor: id }, title, text && h('div', { class: 'sub' }, text)),
    h('div', { class: 'ctl' }, h('input', { type: n ? 'number' : 'text', id, dir: 'ltr', placeholder, value: S.settings[key], onchange: (e) => set({ [key]: n ? Number(e.target.value) : e.target.value.trim() }) })));
}
/** Icons are kept, so that redrawing a page neither asks for them again nor makes them blink. */
const iconSrc = new Map();
const seen = new IntersectionObserver((list) => {
  for (const { isIntersecting, target } of list) {
    if (!isIntersecting) continue;
    seen.unobserve(target);
    const p = target.dataset.path;
    call('icon', p).catch(() => '').then((src) => { iconSrc.set(p, src); if (src) target.replaceWith(h('img', { src, alt: '' })); });
  }
});
const appIcon = (p) => {
  if (S.playGames && p.toLowerCase() === S.playGames.toLowerCase()) p += '\\current\\client\\client.exe';
  if (iconSrc.get(p)) return h('img', { src: iconSrc.get(p), alt: '' });
  const exe = S.linux || /\.exe$/i.test(p);
  const slot = h('span', { class: 'noimg' }, icon(exe ? 'apps' : 'folder'));
  if (exe && !iconSrc.has(p)) { slot.dataset.path = p; seen.observe(slot); }
  return slot;
};

// ---------- home ----------
const MODES = [
  ['tun', tr('تونل'), tr('همه‌ی برنامه‌ها و بازی‌ها'), 'shield'], ['proxy', tr('پروکسی سیستم'), tr('مرورگر و برنامه‌های سازگار'), 'net'], ['dns', tr('فقط DNS'), tr('بدون سرور، برای رفع تحریم'), 'dns'],
];
const modeHelp = () => [
  para(tr('یعنی VPN چطور برنامه‌هایت را به سرور برساند.')),
  terms([tr('تونل'), tr('همه‌چیز از VPN رد می‌شود؛ مرورگر، بازی، استیم، دیسکورد. برای جدا کردن برنامه‌ها از هم هم باید همین باشد. ویندوز یک بار اجازه‌ی مدیر می‌خواهد.')],
    [tr('پروکسی سیستم'), tr('مرورگر و برنامه‌هایی که به تنظیم پروکسی ویندوز نگاه می‌کنند از VPN می‌روند. بازی‌ها معمولاً نه. اجازه‌ی مدیر نمی‌خواهد.')],
    [tr('فقط DNS'), tr('به هیچ سروری وصل نمی‌شوی و IP عوض نمی‌شود؛ فقط DNS ویندوز عوض می‌شود. برای سایت‌هایی که تحریم‌اند خوب است.')]),
  para(tr('بخش «پروکسی» از این‌ها جداست و همیشه کار خودش را می‌کند.'))];
const on = () => S.state.status === 'on';
/** Traffic can be flowing, through the VPN or the proxy. */
const live = () => on() || S.pool.status === 'on';
const busyState = () => ['connecting', 'disconnecting'].includes(S.state.status);
const needsAdmin = () => ['tun', 'dns'].includes(S.settings.mode) && !S.admin;

function serverName() {
  const { selected, mode, dnsMode, warpMode } = S.settings;
  if (mode === 'dns') return `DNS: ${dnsMode === 'custom' ? S.settings.dnsModeCustom : Object.fromEntries(S.dns.all)[dnsMode]}`;
  const base = selected === 'auto' ? tr('خودکار، سریع‌ترین سرور') : selected === 'warp' ? 'Cloudflare WARP' : S.servers.find((s) => s.id === selected)?.name;
  if (!base) return '';
  return selected !== 'warp' && warpMode !== 'off' ? tr`${base}، ${warpMode === 'before' ? tr('از داخل WARP') : tr('با خروجی WARP')}` : base;
}

function power() {
  if (S.state.status === 'on' || S.state.status === 'connecting' || S.state.blocked) { call('disconnect').catch((e) => toast(e.message, true)); return; }
  if (S.settings.mode !== 'dns' && !serverName()) { go('servers'); toast(tr('اول یک سرور اضافه یا انتخاب کن')); return; }
  if (needsAdmin()) { act('admin', () => call('relaunchAdmin')); return; }
  call('connect').catch((e) => toast(e.message, true));
}

function lanes() {
  const { mode, appMode, apps, bypassIran } = S.settings;
  const icons = () => h('div', { class: 'icons' }, apps.slice(0, 9).map((a) => appIcon(a.path)));
  // <bdi> keeps names such as "7.1 Surround" from being reordered inside Persian text.
  const names = [apps.slice(0, 2).map((a, i) => [i ? tr('، ') : '', h('bdi', null, a.name)]), apps.length > 2 ? tr` و ${num(apps.length - 2)} مورد دیگر` : ''];
  const split = apps.length && ['tun', 'proxy'].includes(mode) ? appMode : 'all';
  const iran = bypassIran ? tr('سایت‌های ایرانی و شبکه‌ی خانگی') : tr('شبکه‌ی خانگی');
  const a = split === 'only' ? [names, icons()] : [split === 'except' ? tr('بقیه‌ی برنامه‌ها') : mode === 'dns' ? tr('درخواست‌های DNS') : mode === 'tun' ? tr('همه‌ی برنامه‌ها') : tr('برنامه‌هایی که از پروکسی استفاده می‌کنند')];
  const b = split === 'except' ? [names, icons()] : [split === 'only' ? tr('بقیه‌ی برنامه‌ها') : mode === 'dns' ? tr('بقیه‌ی ترافیک') : iran];
  const ip = (which) => {
    if (!on()) return [h('b', null, which === 'tunnel' ? tr('سرور VPN') : tr('اینترنت خودت')), h('div', { class: 'sub' }, tr('IP بعد از اتصال معلوم می‌شود'))];
    const v = ips[which];
    if (!v) return [h('b', null, '…'), h('div', { class: 'sub' }, tr('در حال گرفتن IP'))];
    if (v.error) return [h('b', null, tr('IP معلوم نشد')), h('button', { class: 'sub', onclick: loadIps }, tr('دوباره امتحان کن'))];
    return [h('b', null, country(v.country)), h('div', { class: 'sub ltr cut' }, v.ip + (v.warp ? ' (WARP)' : ''))];
  };
  const lane = (cls, title, who, which) => h('div', { class: `lane ${cls}` },
    h('div', { class: 'who' }, h('span', { class: 'sub' }, title), h('b', { class: 'cut' }, who[0]), who[1]),
    h('div', { class: `pipe ${on() ? `${cls} live` : ''}` }), h('div', { class: 'to' }, ip(which)));
  return h('section', { class: 'card', 'aria-label': tr('مسیر ترافیک') },
    mode !== 'dns' ? lane('t', tr('از VPN'), a, 'tunnel') : lane('t', tr('از DNS انتخابی'), a, 'direct'), mode !== 'dns' && lane('d', tr('بدون VPN'), b, 'direct'));
}

/** The big switch on top of a page. */
const hero = ({ cls, label, text, press, action, disabled, busy, textId }, aside) => h('section', { class: `hero ${cls}` },
  h('button', { class: 'power', onclick: press, disabled, 'aria-label': action, title: action }, icon(busy ? 'wait' : 'power')),
  h('div', { class: 'txt' }, h('div', { class: 'state' }, label), h('p', { class: 'msg dim', id: textId }, text)), aside);

// ---------- proxy ----------
const POOL = [
  ['fastest', tr('کمترین پینگ'), tr('همیشه سریع‌ترین سرور؛ اگر کند شد یا افتاد، خودش عوضش می‌کند'), 'bolt'],
  ['load', tr('کمترین بار'), tr('هر اتصال تازه به سروری می‌رود که رها همین حالا کمتر از بقیه ازش کار می‌کشد'), 'load'],
  ['stable', tr('پایدارترین'), tr('سروری که پینگش کمتر بالا و پایین می‌شود و بی‌جواب نمی‌ماند'), 'shield'],
  ['spread', tr('پخش مساوی'), tr('اتصال‌ها بین همه‌ی سرورهای سالم پخش می‌شوند'), 'proxy'],
  ['main', tr('یک سرور ثابت'), tr('سروری که خودت تعیین می‌کنی؛ فقط وقتی بیفتد، موقتاً یکی دیگر جایش را می‌گیرد'), 'pin'],
];
const proxyList = () => S.servers.filter((s) => s.proxy);
const vpnList = () => S.servers.filter((s) => !s.proxy);

function portText() {
  const { status, note } = S.pool;
  const l = proxyList().filter((s) => s.ok);
  if (status === 'error') return tr`${note} خودش دوباره تلاش می‌کند.`;
  if (status === 'starting') return tr('چند لحظه صبر کن.');
  if (status === 'off') return !S.settings.keepAlive ? tr('برای روشن شدن دکمه را بزن.') : !l.length ? tr('هنوز سروری ندارد. اول یک کانفیگ اضافه کن.') : l.every((s) => s.off) ? tr('همه‌ی سرورهایش را کنار گذاشته‌ای.') : tr('در حال روشن شدن…');
  if (note) return note;
  const alive = S.stats.filter((x) => x.alive).length;
  const names = S.stats.filter((x) => x.used).map((x) => S.servers.find((s) => s.id === x.id)?.name).filter(Boolean);
  if (!alive) return tr('در حال بررسی سرورها…');
  return [POOL.find(([k]) => k === S.settings.poolMode)[1], ' · ', names.length === 1 ? h('bdi', null, names[0]) : tr`${num(names.length)} سرور در کار`, tr` · ${num(alive)} از ${num(S.stats.filter((x) => !S.servers.find((s) => s.id === x.id)?.off).length)} سرور سالم`];
}
const proxyAddr = () => `127.0.0.1:${S.settings.mixedPort}`;
const copyAddr = () => navigator.clipboard.writeText(proxyAddr()).then(() => toast(tr('آدرس کپی شد')), () => toast(tr('کپی نشد'), true));
/** The proxy section's address and whether it works right now, for the home page. */
function portCard() {
  const { status, note } = S.pool;
  return h('section', { class: 'card port', 'aria-label': tr('پروکسی') },
    h('div', null, h('div', { class: 'row' }, h('i', { class: `dot ${status === 'on' ? (note ? 'warn' : 'up') : status === 'error' ? 'bad' : ''}` }), h('h2', null, { on: tr('پروکسی روشن است'), starting: tr('پروکسی در حال روشن شدن…'), error: tr('پروکسی روشن نشد'), off: tr('پروکسی خاموش است') }[status])),
      h('div', { class: 'sub cut', id: 'portText' }, portText())),
    h('div', { class: 'row' }, h('span', { class: 'ltr addr' }, proxyAddr()), iconBtn('copy', tr('کپی آدرس'), copyAddr), btn('proxy', tr('رفتن به پروکسی'), () => go('proxy'), { class: 'btn push' })));
}
/** The switch of the proxy section. Other programs hang on it, so switching it off says what that does. */
function proxyHero() {
  const { status, note } = S.pool;
  const has = proxyList().some((s) => s.ok);
  const cls = status === 'on' ? (note ? 'warn' : 'on') : status === 'error' ? 'error' : status === 'starting' ? 'busy' : '';
  const press = () => {
    if (S.settings.keepAlive && !has) { ui.tab = 'servers'; render(true); $('addBox')?.focus(); return; }
    act('keep', () => call('settings', { keepAlive: !S.settings.keepAlive }), () => (S.settings.keepAlive ? tr('پروکسی روشن شد') : tr('پروکسی خاموش شد؛ برنامه‌هایی که به آن وصل‌اند تا روشن شدنش اینترنت ندارند')));
  };
  return hero({ cls, press, busy: status === 'starting', disabled: ui.busy.has('keep'), textId: 'portText', text: portText(), action: S.settings.keepAlive && has ? tr('خاموش کردن پروکسی') : tr('روشن کردن پروکسی'),
    label: { on: note ? tr('پروکسی جواب نمی‌دهد') : tr('پروکسی روشن است'), starting: tr('در حال روشن شدن…'), error: tr('پروکسی روشن نشد'), off: tr('پروکسی خاموش است') }[status] },
  h('div', { class: 'aside' }, h('span', null, h('small', null, tr('آدرس برای برنامه‌ها')), h('b', { class: 'ltr', id: 'portAddr' }, proxyAddr())), iconBtn('copy', tr('کپی آدرس'), copyAddr)));
}

/** The live part of a row; filled again every second without rebuilding the page. */
function paintPool() {
  const by = new Map(S.stats.map((x) => [x.id, x]));
  for (const row of document.querySelectorAll('[data-pool]')) {
    const x = by.get(row.dataset.pool);
    row.classList.toggle('sel', !!x?.used);
    row.querySelector('.now').textContent = x?.conns ? tr`${num(x.conns)} اتصال${x.speed > 100 ? tr`، ${size(x.speed, tr('/ث'))}` : ''}` : x?.used ? tr('در کار') : x?.shaky ? tr('گاهی جواب نمی‌دهد') : '';
    paintMs(row.querySelector('.ms'), !x || x.alive === null ? undefined : x.ms ?? -1);
  }
  $('portText')?.replaceChildren(...[portText()].flat());
}
const speedHelp = () => para(tr('پینگ خوب یعنی سرور زود جواب می‌دهد، نه اینکه تند دانلود می‌کند. اگر کلیپ یا فایل کند باز می‌شود، «تست سرعت» را بزن: از هر سرور چند مگابایت دانلود می‌کند و سرعت واقعی‌اش را کنارش می‌نویسد. بعد «سریع‌ترها اول» تندترین‌ها را بالا می‌آورد.'));
const poolHelp = () => [
  para(tr('این بخش یک آدرس ثابت به تو می‌دهد. تلگرام، کلاد یا هر برنامه‌ی دیگری را که جای تنظیم پروکسی دارد به آن وصل کن؛ از آن به بعد همیشه از سرورهای همین صفحه می‌رود، چه VPN وصل باشد چه قطع.')),
  steps(tr('لینک ساب یا کانفیگ را همین‌جا اضافه کن.'), tr('روش انتخاب سرور را بزن. اگر نمی‌دانی کدام، «کمترین پینگ» خوب است.'), [tr('در تنظیم پروکسی برنامه‌ات، نشانی را '), ltr('127.0.0.1'), tr(' و پورت را '), ltr(String(S.settings.mixedPort)), tr(' بگذار. نوعش HTTP یا SOCKS5 فرقی ندارد.')]),
  terms(...POOL.map(([, a, b]) => [a, b])), speedHelp(), para(tr('تیک کنار هر سرور را برداری، پروکسی دیگر از آن استفاده نمی‌کند.'))];
function poolRow(s) {
  const main = S.settings.poolMode === 'main' && s.ok;
  const fixed = S.settings.poolMain === s.id;
  return h('div', { class: `srv ${s.ok ? '' : 'no'} ${s.off ? 'off' : ''}`, 'data-pool': s.id },
    h('input', { type: 'checkbox', disabled: !s.ok, checked: s.ok && !s.off, title: tr('استفاده از این سرور'), 'aria-label': tr`استفاده از ${s.name}`, onchange: (e) => act('pool', () => call('poolServer', s.id, e.target.checked)) }),
    ...serverFace(s), h('span', { class: 'sub now' }),
    main && btn('pin', fixed ? tr('سرور ثابت') : tr('ثابت کن'), () => set({ poolMain: s.id }), { kind: 'small', 'aria-pressed': String(fixed), disabled: fixed }),
    rowButtons(s), figures(s, h('span', { class: 'ms' })));
}
const LOGOS = ['telegram', 'discord', 'spotify', 'whatsapp', 'instagram', 'tiktok', 'chatgpt', 'claude', 'notion', 'slack', 'figma', 'twitch'];
const logo = (id) => h('span', { class: `logo ${id}` }, LOGOS.includes(id) ? h('img', { src: `logos/${id}.svg`, alt: '', draggable: false }) : icon('apps'));
function knownApps() {
  const { proxyApps } = S.settings;
  const telegram = () => act('tg', () => call('telegramProxy'), tr('در تلگرام تأییدش کن'));
  const flip = async (id, on) => {
    await set({ proxyApps: on ? [...proxyApps, id] : proxyApps.filter((x) => x !== id) });
    if (id === 'telegram') on ? telegram() : toast(tr('پروکسی را در تنظیمات خود تلگرام هم خاموش کن'));
  };
  const why = proxyApps.length > 0 && (S.sites.state === 'busy' && !(S.state.status === 'on' && S.state.mode === 'proxy') ? tr('برنامه‌ی دیگری پروکسی ویندوز را گرفته است؛ تا خاموشش نکنی این‌ها از سرور نمی‌روند.')
    : S.pool.status === 'off' ? tr('پروکسی خاموش است؛ تا روشن نشود این‌ها از سرور نمی‌روند.') : '');
  return h('section', { class: 'card stack', id: 'known' }, title('apps', tr('برنامه‌های معروف'), info(tr('برنامه‌های معروف'), () => [
    para(tr('هر کدام را روشن کنی، بدون وصل کردن VPN از سرورهای همین صفحه می‌رود. لازم نیست داخل خود برنامه چیزی تنظیم کنی.')),
    steps(tr('برنامه را روشن کن.'), tr('اگر باز است، یک بار کامل ببندش (از کنار ساعت هم خارج شو) و دوباره بازش کن.')),
    terms([tr('تماس صوتی و بازی'), tr('از پروکسی رد نمی‌شوند. برای آن‌ها «تونل برنامه‌ها» را استفاده کن.')], [tr('تلگرام'), tr('تنظیم پروکسی خودش را دارد؛ دکمه‌اش آن را پر می‌کند و خود تلگرام از تو تأیید می‌گیرد.')], [tr('همه‌ی سرویس‌هایش'), tr('سایت، ورود، عکس‌ها و سرویس‌های دیگر همان شرکت هم با آن از سرور می‌روند تا هیچ‌کدام IP ایران را نبیند. مثلاً با اینستاگرام، فیسبوک و واتساپ و بقیه‌ی متا هم می‌روند.')], [tr('تا کی؟'), tr('تا وقتی رها باز و پروکسی روشن است. رها را که ببندی، با اینترنت خودت می‌روند.')],
      !S.linux && ['Discord', tr('آپدیتش فقط پروکسی ساده‌ی ویندوز را می‌شناسد، پس وقتی روشن است رها آن را هم پر می‌کند. برنامه‌های دیگر مثل قبل مستقیم می‌روند، ولی رها باید باز بماند.')])])),
    h('p', { class: 'sub' }, tr('هر کدام را روشن کنی، خودش و همه‌ی سرویس‌هایش بدون VPN از سرورهای پروکسی می‌روند. بعدش آن برنامه را کامل ببند و باز کن.')),
    why && h('div', { class: 'note', id: 'knownWhy' }, why),
    h('div', { class: 'known' }, S.sites.apps.map((a) => h('label', { class: 'kapp' }, logo(a.id), h('span', { class: 'name' }, ltr(a.name), a.note && h('div', { class: 'sub' }, a.note)),
        a.own && proxyApps.includes(a.id) && iconBtn('settings', tr('تنظیم دوباره‌ی تلگرام'), telegram),
        h('input', { type: 'checkbox', class: 'sw', 'data-known': a.id, checked: proxyApps.includes(a.id), onchange: (e) => flip(a.id, e.target.checked) })))));
}
const more = (id, n) => n > 150 && !ui.all.has(id) && btn('down', tr`نمایش ${num(n - 150)} سرور دیگر`, () => { ui.all.add(id); render(true); });
/** The servers of the proxy section, searched and sorted like those of the VPN. */
function poolLists() {
  const ms = new Map(S.stats.map((x) => [x.id, x.alive === false ? -1 : x.ms]));
  const list = sifted(proxyList(), (s) => ms.get(s.id));
  const subs = S.subs.filter((s) => s.proxy);
  const manual = list.filter((s) => s.groupId === 'proxy');
  const rows = (id, l) => [h('div', null, (ui.all.has(id) ? l : l.slice(0, 150)).map(poolRow)), more(id, l.length)];
  return h('div', { class: 'stack', id: 'lists' },
    subs.map((s) => { const l = list.filter((x) => x.groupId === s.id); return folder(s.id, s.name, subInfo(s, l.length), subButtons(s), () => rows(s.id, l)); }),
    manual.length > 0 && folder('proxy', tr('کانفیگ‌های تکی'), h('span', { class: 'meta' }, tr`${num(manual.length)} سرور`), null, () => rows('proxy', manual)));
}
function proxyServers() {
  const { poolMode } = S.settings;
  const has = proxyList().length > 0 || S.subs.some((s) => s.proxy);
  if (!has) return firstServer(true);
  return [h('section', { class: 'stack' }, title('proxy', tr('کدام سرور استفاده شود؟')),
    h('div', { class: 'opts five' }, POOL.map(([k, a, b, i]) => h('button', { class: 'opt', title: b, 'aria-pressed': String(poolMode === k), onclick: () => set({ poolMode: k }) }, icon(i), h('b', null, a)))),
    h('p', { class: 'dim' }, `${POOL.find(([k]) => k === poolMode)[2]}.`, ['load', 'spread'].includes(poolMode) && tr(' سایت‌ها ممکن است هر بار IP متفاوتی از تو ببینند؛ اگر سایتی از حسابت بیرونت می‌اندازد، حالت دیگری را بزن.'))),
  toolbar(true), poolLists()];
}
function proxySettings() {
  return h('section', { class: 'card' }, field('mixedPort', tr('پورت'), tr('HTTP و SOCKS5 روی 127.0.0.1. اگر عوضش کنی، در برنامه‌هایی که به آن وصل‌اند هم باید عوض شود')),
    toggle('allowLan', tr('اشتراک با دستگاه‌های دیگر شبکه'), tr('گوشی یا کنسول با IP این کامپیوتر، همین پورت و رمز زیر وصل می‌شود')),
    S.settings.allowLan && field('lanPassword', tr('رمز دستگاه‌های دیگر'), h('span', null, tr('نام کاربری: '), ltr('raha'), tr('؛ برنامه‌های خود این کامپیوتر رمز نمی‌خواهند'))));
}
function proxyPage() {
  const apps = S.settings.proxyApps.length;
  const tab = (k, i, text, n) => h('button', { role: 'tab', id: `tab-${k}`, 'aria-selected': String(ui.tab === k), onclick: () => { ui.tab = k; render(true); } }, icon(i), text, n > 0 && h('span', { class: 'count' }, num(n)));
  return h('div', { class: 'stack' }, head(tr('پروکسی'), tr('یک آدرس همیشه‌روشن با سرورهای خودش، جدا از VPN.'), poolHelp), proxyHero(),
    h('div', { class: 'tabs', role: 'tablist' }, tab('servers', 'servers', tr('سرورها'), proxyList().length), tab('apps', 'apps', tr('برنامه‌ها'), apps), tab('more', 'settings', tr('تنظیمات'))),
    { servers: proxyServers, apps: knownApps, more: proxySettings }[ui.tab]());
}

function home() {
  const st = S.state;
  const label = { off: tr('VPN قطع است'), connecting: tr('در حال اتصال…'), disconnecting: tr('در حال قطع…'), on: tr('VPN وصل است'), error: tr('VPN وصل نشد') }[st.status];
  const cls = on() ? (st.warning ? 'warn' : 'on') : st.status === 'error' ? 'error' : busyState() ? 'busy' : '';
  const name = serverName();
  const t = S.traffic;
  const split = ['tun', 'proxy'].includes(S.settings.mode) && S.settings.appMode !== 'all' && S.settings.apps.length > 0;
  return h('div', { class: 'stack' },
    hero({ cls, label, press: power, action: on() || st.status === 'connecting' ? tr('قطع اتصال') : tr('اتصال'), disabled: st.status === 'disconnecting' || ui.busy.has('admin'), busy: busyState(),
      text: st.status === 'error' ? st.error : st.warning ? st.warning
        : on() ? [h('span', { id: 'clock', class: 'ltr' }, clock(Date.now() - st.since)), st.delay ? tr` · پینگ ${num(st.delay)} میلی‌ثانیه` : '', S.disguise.on ? tr` · ناشناس در ${country(S.disguise.country)}` : '']
          : st.retry ? tr`اتصال افتاد؛ تلاش ${num(st.retry)} از ۵` : needsAdmin() ? tr('این حالت اجازه‌ی مدیر ویندوز را می‌خواهد؛ با زدن دکمه پرسیده می‌شود.') : tr('برای وصل شدن دکمه را بزن.') },
    h('button', { class: 'aside', onclick: () => go(S.settings.mode === 'dns' ? 'dns' : 'servers'), title: tr('عوض کردن') },
      h('span', null, h('small', null, S.settings.mode === 'dns' ? 'DNS' : tr('سرور')), h('b', { class: 'cut' }, h('bdi', null, name || tr('انتخاب نشده')))), icon('next'))),
    h('div', { class: 'row' }, h('h2', null, tr('روش اتصال')), info(tr('روش اتصال'), modeHelp)),
    h('div', { class: 'seg', role: 'group', 'aria-label': tr('روش اتصال') }, MODES.map(([k, a, b, i]) => h('button', { 'aria-pressed': String(S.settings.mode === k), onclick: () => set({ mode: k }) }, icon(i), h('span', null, h('b', null, a), h('small', null, b))))),
    split && S.settings.mode === 'proxy' && h('div', { class: 'note' }, h('span', null, tr('برنامه‌ها را از هم جدا کرده‌ای، ولی این کار فقط در روش «تونل» کامل عمل می‌کند.')), h('button', { class: 'btn push', onclick: () => go('apps') }, tr('درستش کن'))),
    lanes(),
    h('div', { class: 'pair' }, portCard(),
      h('section', { class: 'card speed', 'aria-label': tr('سرعت') },
        h('div', { class: 'row wrap' }, h('span', null, h('i', { class: 'key', id: 'kd' }), h('span', { class: 'sub' }, tr('دانلود ')), h('span', { class: 'n', id: 'down' }, size(t.down || 0, tr('/ث')))),
          h('span', null, h('i', { class: 'key', id: 'ku' }), h('span', { class: 'sub' }, tr('آپلود ')), h('span', { class: 'n', id: 'up' }, size(t.up || 0, tr('/ث'))))),
        h('canvas', { id: 'chart', role: 'img', 'aria-label': tr('نمودار سرعت یک دقیقه‌ی گذشته') }),
        h('div', { class: 'sub', id: 'today' }, tr`امروز ${size(t.today || 0)}`))));
}

function drawChart() {
  const c = $('chart');
  if (!c) return;
  const css = getComputedStyle(document.documentElement);
  const w = c.clientWidth; const ht = c.clientHeight; const r = devicePixelRatio || 1;
  c.width = w * r; c.height = ht * r;
  const g = c.getContext('2d');
  g.scale(r, r);
  const max = Math.max(64 * 1024, ...history.flat()) * 1.15;
  const line = (i, color, fill) => {
    g.beginPath();
    history.forEach((p, x) => g[x ? 'lineTo' : 'moveTo']((x / (history.length - 1)) * w, ht - 2 - (p[i] / max) * (ht - 6)));
    g.lineWidth = 2; g.strokeStyle = color; g.stroke();
    if (fill) { g.lineTo(w, ht); g.lineTo(0, ht); g.globalAlpha = 0.16; g.fillStyle = color; g.fill(); g.globalAlpha = 1; }
  };
  const down = css.getPropertyValue('--tun').trim(); const up = css.getPropertyValue('--dim').trim();
  line(0, down, true); line(1, up, false);
  $('kd').style.background = down; $('ku').style.background = up;
}

async function loadIps() {
  ips = { tunnel: null, direct: null };
  render();
  const since = S.state.since;
  await Promise.all(['tunnel', 'direct'].map(async (k) => {
    const v = await call('ip', k).catch(() => ({ error: true }));
    if (S.state.since === since) { ips[k] = v; if (page === 'home') render(); }
  }));
}

// ---------- servers ----------
const NET = { xhttp: 'XHTTP', mkcp: 'mKCP' };
const TYPE = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', shadowsocks: 'Shadowsocks', hysteria2: 'Hysteria2', hysteria: 'Hysteria', tuic: 'TUIC', wireguard: 'WireGuard', anytls: 'AnyTLS', socks: 'SOCKS', naive: 'Naive', http: 'HTTP', ssh: 'SSH', shadowtls: 'ShadowTLS' };
function msCell(id, d) {
  const el = h('span', { class: 'ms' });
  el.dataset.ms = id;
  return paintMs(el, d);
}
/** Good, fair and poor for one round trip through a server abroad. Drawn anew only when it changes: this runs for every row every second. */
function paintMs(el, d) {
  if (el.shown === String(d)) return el;
  el.shown = String(d);
  el.className = `ms ${d > 0 ? (d < 300 ? 'g' : d < 700 ? 'm' : 'b') : d < 0 ? 'x' : ''}`;
  el.replaceChildren(...(d > 0 ? [`${d} ms`, h('i', { class: 'bars' }, h('b'), h('b'), h('b'))] : d === -1 ? [tr('بی‌جواب')] : d === -2 ? [tr('خراب')] : []));
  return el;
}
/** A measured speed counts for a day; after that the server may be another one. */
const speedOf = (s) => (s.speed >= 0 && Date.now() - s.speedAt < 86400e3 ? s.speed : undefined);
/** Good is enough for a sharp video, poor makes even a short clip wait. */
function rate(s) {
  if (S.speeding?.id === s.id) return h('span', { class: 'rate wait' }, tr('در حال تست…'));
  const v = speedOf(s);
  if (v === undefined) return null;
  return h('span', { class: `rate ${v >= 1e6 ? 'g' : v >= 3e5 ? 'm' : 'b'}`, title: v ? tr`سرعت دانلود، ${ago(s.speedAt)}` : tr('پینگش جواب داد، ولی در زمان تست تقریباً چیزی دانلود نشد') }, icon('save'), v ? size(v, tr('/ث')) : tr('دانلود نشد'));
}
const figures = (s, ms) => h('span', { class: 'figs', 'data-rate': s.id }, ms, rate(s));
const MOST = 30; // as in lib/bench.js
/** Measures the real download speed of these servers. @param {string} where which button shows how far it is */
async function speedTest(list, where) {
  const ids = list.filter((s) => s.ok).map((s) => s.id);
  const n = Math.min(ids.length, MOST);
  // It costs quota, which many pay for, so that is said before; one server alone is no matter.
  if (ids.length > 1 && !await ask({ title: tr('تست سرعت'), ok: tr('شروع'), text: [
    tr`از هر سرور چند مگابایت دانلود می‌شود تا سرعت واقعی‌اش معلوم شود؛ روی هم حداکثر ${size(n * 5 * 2 ** 20)} از حجم سرورهایت. تا حدود ${num(Math.max(1, Math.round(n / 10)))} دقیقه طول می‌کشد و هر وقت بخواهی متوقفش می‌کنی.`,
    ids.length > MOST && tr` فقط ${num(MOST)} سروری که کمترین پینگ را دارند تست می‌شوند.`].filter(Boolean).join('') })) return;
  act('speed', () => call('speed', ids, where), (r) => (!r ? tr('تست سرعت متوقف شد') : r.best ? tr`تندترین: ${plainName(r.best.name)}، ${size(r.best.speed, tr('/ث'))}` : tr('از هیچ سروری چیزی دانلود نشد')));
}
/** Becomes the button that stops the test while its own test runs. */
function speedBtn(list, where) {
  const j = S.speeding;
  if (j?.where === where) return btn('close', j.total ? tr`توقف · ${num(j.done + 1)} از ${num(j.total)}` : tr('توقف تست'), () => call('speedStop'), { 'data-speed': where });
  return btn('bolt', tr('تست سرعت'), () => speedTest(list, where), { 'data-speed': where, title: tr('سرعت دانلود واقعی هر سرور؛ پینگ این را نشان نمی‌دهد'), disabled: !!j || ui.busy.has('test') || !list.some((s) => s.ok) });
}
/** Windows has no pictures of flags, so they come from a font of our own. */
const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/u;
const codeOf = (flag) => [...flag].map((c) => String.fromCharCode(c.codePointAt(0) - 0x1F1E6 + 65)).join('');
const flagOf = (code) => String.fromCodePoint(...[...code].map((c) => c.charCodeAt(0) - 65 + 0x1F1E6));
/** Where the server is: as it answered itself, and until then what its name says. */
const placeOf = (s) => (/^[A-Z]{2}$/.test(s.country) ? s.country : codeOf(FLAG.exec(s.name)?.[0] || ''));
const plainName = (name) => name.replace(FLAG, ' ').replace(/\s+/g, ' ').trim().replace(/^[-|·_ ]+/, '') || name;
/** What a server looks like in every list: where it is, its name, and how it is reached. */
function serverFace(s) {
  const c = placeOf(s);
  return [c ? h('span', { class: 'tile flag', title: country(c), role: 'img', 'aria-label': country(c) }, flagOf(c)) : h('span', { class: 'tile' }, icon('servers')),
    h('span', { class: 'name' }, h('span', { class: 'cut', title: s.name }, h('bdi', null, plainName(s.name))),
      s.ok ? h('span', { class: 'meta' }, h('span', { class: 'chip ltr' }, `${TYPE[s.type] || s.type}${NET[s.net] ? ` ${NET[s.net]}` : ''}`), !s.secure && h('span', { class: 'chip warn' }, tr('بدون رمزنگاری')),
        s.unchecked && h('span', { title: tr('گواهی این سرور بررسی نمی‌شود'), role: 'img', 'aria-label': tr('گواهی این سرور بررسی نمی‌شود') }, icon('warn')), h('span', { class: 'cut ltr' }, s.server))
        : h('span', { class: 'sub cut', title: s.unsupported }, s.unsupported))];
}
const rowButtons = (s) => h('span', { class: 'tools' },
  s.ok && iconBtn('bolt', tr('تست سرعت'), () => speedTest([s], s.id), { disabled: !!S.speeding }),
  iconBtn('copy', tr('کپی لینک'), () => call('copyLink', s.id).then(() => toast(tr('لینک کپی شد')))),
  iconBtn('qr', tr('نمایش QR'), () => call('linkOf', s.id).then((t) => showQr(s.name, t))),
  iconBtn('edit', tr('تغییر نام'), async () => { const n = await ask({ title: tr('نام سرور'), value: s.name, ok: tr('ذخیره') }); if (n) call('renameServer', s.id, n); }),
  iconBtn('trash', tr('حذف'), async () => { if (await ask({ title: tr('این سرور حذف شود؟'), text: s.name, ok: tr('حذف'), danger: true })) call('removeServer', s.id); }));
function serverRow(s) {
  const sel = S.settings.selected === s.id;
  return h('div', { class: `srv ${sel ? 'sel' : ''} ${s.ok ? '' : 'no'}` },
    h('button', { class: 'pick', disabled: !s.ok, 'aria-pressed': String(sel), onclick: () => act('select', () => call('select', s.id)) }, h('i', { class: 'radio' }), ...serverFace(s)),
    rowButtons(s), figures(s, msCell(s.id, s.delay)));
}
function specialRow(id, name, text, ok = true) {
  const sel = S.settings.selected === id;
  return h('div', { class: `srv ${sel ? 'sel' : ''}` }, h('button', { class: 'pick', 'aria-pressed': String(sel), onclick: () => (ok ? act('select', () => call('select', id)) : go('warp')) },
    h('i', { class: 'radio' }), h('span', { class: 'tile' }, icon(id === 'auto' ? 'bolt' : 'warp')), h('span', { class: 'name' }, h('span', { class: 'cut' }, name), h('span', { class: 'sub cut' }, text))));
}
function subInfo(s, n) {
  const i = s.info;
  const bits = [tr`${num(n)} سرور`];
  if (i?.total) bits.push(h('span', { class: 'bar' }, barFill(i.used / i.total)), tr`${size(i.used)} از ${size(i.total)}`);
  if (i?.expire) {
    const d = Math.ceil((i.expire * 1000 - Date.now()) / 86400e3);
    bits.push(d < 0 ? h('span', { class: 'chip warn' }, tr('منقضی شده')) : tr`${num(d)} روز مانده`);
  }
  bits.push(ago(s.updatedAt));
  if (/^http:/i.test(s.url)) bits.push(h('span', { class: 'chip warn', title: tr('هر کسی در مسیر می‌تواند سرورها را ببیند یا عوض کند. اگر پنل لینک https دارد، آن را بگذار.') }, tr('لینک ناامن (http)')));
  if (s.error) bits.push(h('span', { class: 'chip warn', title: s.error }, tr('به‌روزرسانی ناموفق')));
  return h('span', { class: 'meta' }, bits.map((x) => (typeof x === 'string' ? h('span', null, x) : x)));
}
function barFill(f) { const i = h('i'); i.style.width = `${Math.min(100, Math.max(0, f * 100))}%`; return i; }

const subButtons = (sub) => [
        iconBtn('refresh', tr('به‌روزرسانی ساب'), () => act(`sub${sub.id}`, () => call('refreshSub', sub.id), (r) => tr`${num(r.count)} سرور دریافت شد`), { disabled: ui.busy.has(`sub${sub.id}`) }),
        iconBtn('copy', tr('کپی لینک ساب'), () => call('copySub', sub.id).then(() => toast(tr('لینک ساب کپی شد')))),
        iconBtn('qr', tr('نمایش QR'), () => showQr(sub.name, sub.url)),
        iconBtn('edit', tr('تغییر نام'), async () => { const n = await ask({ title: tr('نام ساب'), value: sub.name, ok: tr('ذخیره') }); if (n) call('renameSub', sub.id, n); }),
        iconBtn('trash', tr('حذف ساب'), async () => { if (await ask({ title: tr('ساب و همه‌ی سرورهایش حذف شود؟'), text: sub.name, ok: tr('حذف'), danger: true })) call('removeSub', sub.id); })];
/** A group of servers that folds away under its name. */
function folder(id, name, meta, tools, body) {
  const open = !ui.closed.has(id);
  return h('section', { class: 'card stack' },
    h('div', { class: 'row wrap' }, h('button', { class: 'fold', 'aria-expanded': String(open), title: open ? tr('بستن فهرست') : tr('باز کردن فهرست'), onclick: () => { ui.closed[open ? 'add' : 'delete'](id); render(true); } },
      icon('down'), h('span', null, h('h2', { class: 'cut' }, h('bdi', null, name)), meta)), h('div', { class: 'row wrap push' }, tools)),
    open && body());
}
function group(name, id, list, sub) {
  return folder(id, name, sub ? subInfo(sub, list.length) : h('span', { class: 'meta' }, tr`${num(list.length)} سرور`),
    [btn('gauge', tr('تست پینگ'), () => act('test', () => call('test', id)), { busy: 'test', busyText: tr('در حال تست…'), disabled: !list.length || !!S.speeding }),
      speedBtn(list, id),
      list.some((s) => s.delay < 0) && btn('broom', tr('حذف بی‌جواب‌ها'), async () => { if (await ask({ title: tr('سرورهای بی‌جواب حذف شوند؟'), text: sub ? tr('با به‌روزرسانی ساب ممکن است دوباره بیایند.') : '', ok: tr('حذف'), danger: true })) call('removeDead', id).then((n) => toast(tr`${num(n)} سرور حذف شد`)); }),
      sub && subButtons(sub)],
    () => [h('div', null, (ui.all.has(id) ? list : list.slice(0, 150)).map(serverRow)), more(id, list.length)]);
}
/** Searched, and the quickest first if asked for: by speed where it is known, the others after them by ping. @param {(s) => number} ping */
function sifted(list, ping) {
  const q = ui.search.trim().toLowerCase();
  const rank = (s) => { const v = speedOf(s); if (v) return -v; if (v === 0) return 5e6; const d = ping(s); return d > 0 ? d : d < 0 ? 1e7 : 1e6; };
  const l = list.filter((s) => !q || `${s.name} ${s.server} ${s.type}`.toLowerCase().includes(q));
  return ui.sort ? l.sort((a, b) => rank(a) - rank(b)) : l;
}
function serverLists() {
  const list = sifted(vpnList(), (s) => s.delay);
  const of = (gid) => list.filter((s) => s.groupId === gid);
  const manual = of('manual');
  return h('div', { class: 'stack', id: 'lists' },
    h('section', { class: 'card' }, vpnList().length > 0 && specialRow('auto', tr('خودکار'), tr('سریع‌ترین سرور را پیدا می‌کند و اگر افتاد عوضش می‌کند')), specialRow('warp', 'Cloudflare WARP', S.warp ? tr('مستقیم به WARP وصل می‌شود') : tr('رایگان، بدون نیاز به کانفیگ؛ اول باید حسابش ساخته شود'), !!S.warp)),
    S.subs.filter((s) => !s.proxy).map((s) => group(s.name, s.id, of(s.id), s)), manual.length > 0 && group(tr('کانفیگ‌های تکی'), 'manual', manual));
}
const redrawLists = () => { $('lists').replaceWith(page === 'proxy' ? poolLists() : serverLists()); if (page === 'proxy') paintPool(); };
/** Search, order, ping and adding: the same row above both lists of servers. */
function toolbar(proxy) {
  return h('div', { class: 'row wrap' }, h('div', { class: 'find' }, icon('search'), h('input', { type: 'search', placeholder: tr('جست‌وجو در سرورها'), 'aria-label': tr('جست‌وجو در سرورها'), value: ui.search, oninput: (e) => { ui.search = e.target.value; redrawLists(); } })),
    btn('sort', tr('سریع‌ترها اول'), () => { ui.sort = !ui.sort; render(true); }, { 'aria-pressed': String(ui.sort) }),
    proxy && btn('gauge', tr('تست پینگ'), () => act('check', () => call('poolCheck')), { busy: 'check', busyText: tr('در حال تست…'), disabled: S.pool.status !== 'on' }),
    proxy && speedBtn(proxyList().filter((s) => !s.off), 'proxy'),
    !proxy && S.subs.filter((s) => !s.proxy).length > 1 && btn('refresh', tr('به‌روزرسانی همه'), () => act('all', () => call('refreshAll'), (r) => tr`${num(r.ok)} ساب به‌روز شد${r.failed ? tr`، ${num(r.failed)} ناموفق` : ''}`), { busy: 'all' }),
    btn('plus', tr('افزودن کانفیگ'), () => openAdder(proxy), { kind: 'main' }));
}

// ---------- adding ----------
const addMessage = (r) => (r.added ? tr`${num(r.added)} سرور اضافه شد${r.errors?.length ? tr`؛ ${num(r.errors.length)} خط خوانده نشد` : ''}` : tr('این‌ها را از قبل داشتی'));
/** Says what was pasted before anything is added. The real reading happens in the main process. */
function guess(text) {
  if (!text.trim()) return null;
  if (/\[Interface\]/i.test(text)) return tr('کانفیگ WireGuard');
  const l = text.split(/\s+/).filter((x) => /^[a-z][a-z0-9+.-]*:\/\//i.test(x));
  const subs = l.filter((x) => /^https?:/i.test(x)).length;
  return [subs && tr`${num(subs)} لینک ساب`, l.length > subs && tr`${num(l.length - subs)} کانفیگ`].filter(Boolean).join(tr(' و ')) || '';
}
function addHint() {
  const g = guess(ui.draft);
  return h('div', { class: `hint sub ${g ? 'ok' : ''}`, id: 'addHint' }, g ? [icon('check'), tr`${g} پیدا شد`] : g === '' ? tr('لینکی دیده نمی‌شود؛ نوع متن هنگام افزودن بررسی می‌شود.') : tr('نوع کانفیگ خودکار تشخیص داده می‌شود.'));
}
/** Puts in what a click brings: r.pictures are searched for QR codes, and their texts are added like pasted ones. */
async function addBy(fn, proxy = page === 'proxy') {
  const r = await act('add', async () => {
    const got = await fn();
    if (!got?.pictures?.length) return got;
    const codes = new Set();
    for (const p of got.pictures) for (const t of await window.RahaQr.read(p)) codes.add(t);
    if (!codes.size && !got.added) throw new Error(got.screen ? tr('کد QR روی صفحه پیدا نشد. کد باید کامل دیده شود؛ اگر کوچک است، بزرگ‌ترش کن.') : tr('در این عکس کد QR پیدا نشد'));
    if (!codes.size) return got;
    const more = await call('add', [...codes].join('\n'), proxy);
    return { ...more, added: more.added + (got.added || 0) };
  });
  if (!r || r.canceled) return;
  ui.draft = '';
  if ($('dlg').open) $('dlg').close();
  toast(addMessage(r));
  render(true);
}
function addText(proxy = page === 'proxy') {
  const box = $('addBox');
  const text = box.value.trim();
  if (!text) { box.focus(); return undefined; }
  return addBy(() => call('add', text, proxy), proxy);
}
function adder(proxy) {
  const busy = ui.busy.has('add');
  const way = (i, name, text, what, main) => h('button', { class: `way ${main ? 'main' : ''}`, disabled: busy, onclick: () => addBy(() => call(what, proxy), proxy) }, icon(i), h('b', null, name), h('small', null, text));
  const typed = (e) => { ui.draft = e.target.value; e.target.dir = ui.draft ? 'auto' : dir(); $('addHint').replaceWith(addHint()); $('addBtn').classList.toggle('main', !!ui.draft.trim()); };
  // A copied picture has no text for the box; it is read as a QR code instead.
  const pasted = (e) => { if (e.clipboardData.getData('text') || !e.clipboardData.files.length) return; e.preventDefault(); addBy(() => call('addClipboard', proxy), proxy); };
  return h('div', { class: 'adder', id: 'adder', 'data-busy': String(busy) },
    h('div', { class: 'ways' }, way('paste', tr('از کلیپ‌بورد'), tr('هر چه کپی کرده‌ای: متن یا عکس QR'), 'addClipboard', true), way('qr', tr('QR روی صفحه'), tr('کدی که همین حالا روی مانیتور است'), 'grabScreen'), way('file', tr('از فایل'), tr('عکس QR، متن یا WireGuard'), 'addFile')),
    h('div', { class: 'or' }, tr('یا خودت بنویس')),
    h('textarea', { id: 'addBox', dir: ui.draft ? 'auto' : dir(), rows: 2, spellcheck: false, placeholder: tr('لینک ساب یا کانفیگ'), 'aria-label': tr('لینک ساب یا کانفیگ'), value: ui.draft, oninput: typed, onpaste: pasted,
      onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addText(proxy); } } }),
    h('div', { class: 'row' }, addHint(), btn('plus', tr('افزودن'), () => addText(proxy), { kind: `push ${ui.draft.trim() ? 'main' : ''}`, id: 'addBtn', busy: 'add', busyText: tr('در حال افزودن…') })),
    proxy && vpnList().length > 0 && h('div', { class: 'or' }), proxy && vpnList().length > 0 && btn('bring', tr('آوردن سرورهای VPN'), () => addBy(async () => ({ added: await call('copyToProxy') }), proxy), { disabled: busy }));
}
/** The code of a server or subscription, for a phone's camera. */
async function showQr(name, text) {
  const c = await window.RahaQr.draw(text);
  if (!c) { toast(tr('این کانفیگ برای QR زیادی بلند است؛ لینکش را کپی کن'), true); return; }
  const d = $('dlg');
  d.className = 'qr';
  d.onclose = () => d.replaceChildren();
  d.replaceChildren(h('div', { class: 'row' }, h('h2', { class: 'cut' }, h('bdi', null, name)), h('span', { class: 'push' }), iconBtn('close', tr('بستن'), () => d.close())), c,
    h('p', { class: 'sub' }, tr('با دوربین رها روی گوشی یا هر برنامه‌ی V2Ray اسکنش کن. هر کس این کد را داشته باشد، می‌تواند از سرور استفاده کند.')));
  d.showModal();
}
function openAdder(proxy) {
  const d = $('dlg');
  d.className = 'wide';
  d.onclose = () => d.replaceChildren(); // its box must not stay behind beside the one of a page
  d.replaceChildren(h('div', { class: 'row' }, title('plus', proxy ? tr('افزودن به پروکسی') : tr('افزودن به سرورهای VPN')), h('span', { class: 'push' }), iconBtn('close', tr('بستن'), () => d.close())), h('br'), adder(proxy));
  d.adder = proxy;
  d.showModal();
  $('addBox').focus();
}
/** The buttons of the open "add" window follow what is going on. */
function refreshAdder() {
  const old = $('dlg').open && $('dlg').querySelector('#adder');
  if (!old || old.dataset.busy === String(ui.busy.has('add'))) return;
  old.replaceWith(adder($('dlg').adder));
}
/** What a list shows as long as it is empty: the same box, right on the page. */
const firstServer = (proxy) => h('section', { class: 'card first' }, h('div', { class: 'lead' }, h('span', { class: 'tile' }, icon('plus')), h('b', null, proxy ? tr('اولین سرور پروکسی را اضافه کن') : tr('اولین سرورت را اضافه کن')),
  h('p', { class: 'dim' }, proxy ? tr('پروکسی فقط از سرورهایی استفاده می‌کند که اینجا می‌گذاری.') : tr('لینکی را که از فروشنده یا دوستت گرفته‌ای بچسبان.'))), adder(proxy));
function serversPage() {
  const has = vpnList().length > 0 || S.subs.some((s) => !s.proxy);
  return h('div', { class: 'stack' }, head(tr('سرورهای VPN'), tr('سروری که دکمه‌ی اتصال خانه به آن وصل می‌شود.'), () => [
    steps(tr('«افزودن کانفیگ» را بزن و لینک ساب، لینک کانفیگ یا متن فایل WireGuard را بچسبان. نوعش خودکار تشخیص داده می‌شود.'), tr('«تست پینگ» را بزن تا معلوم شود کدام سرورها جواب می‌دهند. عدد کمتر بهتر است.'), tr('روی یک سرور بزن تا انتخاب شود، یا «خودکار» را بگذار تا رها سریع‌ترین را پیدا کند.')),
    para(tr('پینگ یعنی یک رفت‌وبرگشت واقعی تا سایت، از داخل همان سرور و روی اتصال باز. زیر ۳۰۰ خوب است و بالای ۷۰۰ کند.')), speedHelp(), para(tr('این سرورها فقط برای VPN هستند. بخش «پروکسی» سرورهای خودش را دارد.'))]),
    has ? toolbar(false) : firstServer(false), serverLists());
}

// ---------- apps ----------
const SPLIT = [['all', tr('همه‌ی برنامه‌ها'), tr('هیچ برنامه‌ای جدا نمی‌شود')], ['only', tr('فقط برنامه‌های انتخابی'), tr('بقیه با اینترنت خودت می‌مانند')], ['except', tr('همه، به‌جز انتخابی‌ها'), tr('انتخابی‌ها با اینترنت خودت می‌مانند')]];
const splitHelp = () => [
  para(tr('با این بخش تعیین می‌کنی هر برنامه با VPN کار کند یا با اینترنت معمولی خودت. مثلاً استیم با VPN باشد ولی کروم با IP ایران بماند.')),
  steps(tr('«فقط برنامه‌های انتخابی» را بزن.'), tr('در ستون سبز «افزودن برنامه» را بزن و برنامه‌ات را پیدا کن. اگر در فهرست نبود، با «فایل برنامه» خودت نشانش بده.'), tr('دکمه‌ی پایین صفحه را بزن تا VPN با روش «تونل» وصل شود. بار اول ویندوز اجازه‌ی مدیر می‌خواهد.'), tr('اگر آن برنامه از قبل باز بوده، یک بار ببندش و دوباره بازش کن.')),
  terms([tr('همه، به‌جز انتخابی‌ها'), tr('برعکس بالاست: همه‌چیز از VPN می‌رود و فقط برنامه‌هایی که اضافه کرده‌ای بیرون می‌مانند. برای برنامه‌ی بانک یا بازی‌ای که با VPN کند می‌شود.')],
    [tr('برنامه‌های داخل پوشه‌اش هم'), tr('بعضی برنامه‌ها چند فایل جدا دارند؛ مثلاً استیم بازی‌ها را جدا اجرا می‌کند. با این تیک همه‌ی آن‌ها با هم حساب می‌شوند.')],
    [tr('از کجا بفهمم کار می‌کند؟'), tr('به صفحه‌ی «اتصال‌ها» برو؛ کنار هر برنامه نوشته از VPN می‌رود یا مستقیم.')],
    [tr('بخش پروکسی چه؟'), tr('فرقی نمی‌کند. برنامه‌ای که خودت به آدرس پروکسی وصلش کرده‌ای، همان مسیر را می‌رود.')])];

function chosenApps() {
  const { apps } = S.settings;
  return apps.map((a, i) => h('div', { class: 'app', title: a.path }, appIcon(a.path), h('div', { class: 'name' }, h('b', { class: 'cut' }, h('bdi', null, a.name)),
    /\.exe$/i.test(a.path) ? h('label', { class: 'sub' }, h('input', { type: 'checkbox', checked: a.folder, onchange: (e) => set({ apps: apps.map((x, j) => (j === i ? { ...x, folder: e.target.checked } : x)) }) }), tr('برنامه‌های داخل پوشه‌اش هم'))
      : h('span', { class: 'sub cut' }, a.folder ? tr('همه‌ی برنامه‌های این پوشه') : ltr(a.path.split('/').pop()))),
  iconBtn('close', tr`برداشتن ${a.name}`, () => set({ apps: apps.filter((_, j) => j !== i) }))));
}
function board() {
  const { appMode, apps, bypassIran } = S.settings;
  const rest = (name, title, text) => h('div', { class: 'rest' }, h('span', { class: 'noimg' }, icon(name)), h('div', null, h('b', null, title), text && h('div', { class: 'sub' }, text)));
  const chosen = () => [chosenApps(), !apps.length && rest('plus', tr('هنوز خالی است'), tr('برنامه‌ای را که می‌خواهی اضافه کن')), h('button', { class: 'add', onclick: openPicker }, icon('plus'), tr('افزودن برنامه'))];
  const others = () => rest('apps', apps.length ? tr('بقیه‌ی برنامه‌ها') : tr('برنامه‌های دیگر'));
  const iran = appMode !== 'only' && bypassIran && rest('net', tr('سایت‌های ایرانی'), tr('از هر برنامه‌ای باز شوند'));
  const col = (cls, title, text, kids) => h('section', { class: `side ${cls}`, 'aria-label': title }, h('header', null, h('b', null, title), h('span', { class: 'sub' }, text)), h('div', { class: 'in' }, kids));
  return h('div', { class: 'board' },
    col('t', tr('از VPN'), tr('با IP سرور'), appMode === 'only' ? chosen() : appMode === 'except' ? others() : rest('apps', tr('همه‌ی برنامه‌ها'))),
    col('d', tr('اینترنت خودت'), tr('بدون VPN'), [appMode === 'except' ? chosen() : appMode === 'only' ? others() : null, iran, appMode === 'all' && rest('home', tr('شبکه‌ی خانگی'), tr('مودم، پرینتر، تلویزیون'))]));
}
/** Everything the split still needs, in one press: the right mode, permission, and a connection. */
async function startSplit() {
  const { selected } = S.settings;
  if (!['auto', 'warp'].includes(selected) && !S.servers.some((s) => s.id === selected)) { go('servers'); toast(tr('اول یک سرور اضافه یا انتخاب کن')); return; }
  await act('split', async () => {
    await call('settings', { mode: 'tun' });
    await call(S.admin ? 'connect' : 'relaunchAdmin');
  });
}
function splitStatus() {
  const { appMode, apps, mode } = S.settings;
  if (appMode === 'all') return null;
  const box = (need, text, button) => h('div', { class: `status ${need ? 'need' : ''}`, id: 'splitStatus' }, h('i', { class: `dot ${need ? 'warn' : 'up'}` }), h('p', null, text), button);
  const admin = S.admin ? '' : tr(' ویندوز اجازه‌ی مدیر می‌خواهد و رها چند ثانیه بسته و باز می‌شود.');
  const start = (label) => h('button', { class: 'btn main', disabled: ui.busy.has('split') || busyState(), onclick: startSplit }, icon('power'), busyState() ? tr('در حال اتصال…') : label);
  if (!apps.length) return box(true, tr('هنوز برنامه‌ای انتخاب نکرده‌ای. تا وقتی این فهرست خالی است، همه‌چیز از VPN می‌رود.'));
  if (mode !== 'tun') return box(true, tr`یک قدم مانده: جدا کردن برنامه‌ها به روش «تونل» نیاز دارد.${admin}`, start(on() ? tr('رفتن به تونل') : tr('وصل شدن با تونل')));
  if (busyState()) return box(true, tr('چند لحظه صبر کن…'), start(''));
  if (!on()) return box(true, tr`یک قدم مانده: VPN قطع است و الان همه‌چیز با اینترنت خودت می‌رود.${admin}`, start(tr('وصل کردن VPN')));
  if (S.dirty) return null; // the bar at the bottom asks for the reconnect
  return box(false, tr('همین حالا کار می‌کند. برنامه‌ای که از قبل باز بوده را یک بار ببند و باز کن.'), h('button', { class: 'btn', onclick: () => go('conns') }, tr('دیدن اتصال‌ها')));
}
function appPicker() {
  const q = ui.appSearch.trim().toLowerCase();
  const { apps } = S.settings;
  const at = (a) => apps.findIndex((x) => x.path.toLowerCase() === a.path.toLowerCase());
  const all = (appList || []).filter((a) => !q || `${a.name} ${a.path}`.toLowerCase().includes(q));
  const row = (a) => {
    const i = at(a);
    return h('div', { class: 'app', title: a.path }, appIcon(a.path), h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, a.name)), h('span', { class: 'sub cut ltr' }, a.path.split(/[\\/]/).pop())),
      h('button', { class: `btn ${i < 0 ? 'main' : ''}`, 'aria-label': `${i < 0 ? tr('افزودن') : tr('برداشتن')} ${a.name}`, onclick: () => act('addApp', () => (i < 0 ? call('addApps', [a]) : call('settings', { apps: apps.filter((_, j) => j !== i) }))) }, i < 0 ? tr('افزودن') : tr('برداشتن')));
  };
  const part = (title, l) => l.length > 0 && [h('div', { class: 'part' }, title), ...l.map(row)];
  return h('div', { id: 'picker' }, !appList ? h('p', { class: 'empty' }, tr('در حال گرفتن فهرست برنامه‌ها…')) : !all.length ? h('p', { class: 'empty' }, tr('برنامه‌ای پیدا نشد. با «فایل برنامه» خودت نشانش بده.'))
    : h('div', null, part(tr('همین حالا باز هستند'), all.filter((a) => a.window)), part(tr('بقیه'), all.filter((a) => !a.window).slice(0, 200))));
}
function refreshPicker() {
  const old = $('picker');
  if (!old || !$('dlg').open) return;
  const top = old.scrollTop;
  const el = appPicker();
  old.replaceWith(el);
  el.scrollTop = top;
}
const loadApps = () => call('apps').then((l) => { appList = l; refreshPicker(); }).catch((e) => toast(e.message, true));
function openPicker() {
  const d = $('dlg');
  ui.appSearch = '';
  d.className = 'wide';
  d.onclose = null;
  d.replaceChildren(h('h2', null, S.settings.appMode === 'except' ? tr('کدام برنامه بدون VPN بماند؟') : tr('کدام برنامه از VPN برود؟')),
    h('div', { class: 'row' }, h('div', { class: 'find' }, icon('search'), h('input', { type: 'search', id: 'appSearch', placeholder: tr('نام برنامه، مثلاً Steam'), 'aria-label': tr('جست‌وجوی برنامه'), oninput: (e) => { ui.appSearch = e.target.value; $('picker').replaceWith(appPicker()); } })),
      h('button', { class: 'btn', title: tr('یک فایل exe'), onclick: () => act('addApp', () => call('pickApp')) }, icon('file'), tr('فایل برنامه')), h('button', { class: 'btn', title: tr('همه‌ی برنامه‌های داخل یک پوشه'), onclick: () => act('addApp', () => call('pickFolder')) }, icon('folder'), tr('پوشه'))),
    appPicker(), h('div', { class: 'row end' }, h('button', { class: 'btn main', onclick: () => d.close() }, tr('تمام'))));
  d.showModal();
  $('appSearch').focus();
  loadApps(); // what is open now may differ from the last time
}
function appsPage() {
  return h('div', { class: 'stack' }, head(tr('تونل برنامه‌ها'), tr('کدام برنامه با VPN کار کند و کدام با اینترنت خودت.'), splitHelp),
    h('h2', null, tr('چه چیزی از VPN برود؟')),
    h('div', { class: 'opts' }, SPLIT.map(([k, t, d]) => h('button', { class: 'opt', 'aria-pressed': String(S.settings.appMode === k), onclick: () => set({ appMode: k }) }, h('b', null, t), h('span', { class: 'sub' }, d)))),
    board(), splitStatus());
}

// ---------- rules ----------
const RT = [['domain_suffix', tr('دامنه و زیردامنه‌ها')], ['domain', tr('دامنه‌ی دقیق')], ['domain_keyword', tr('کلمه در دامنه')], ['ip_cidr', tr('IP یا بازه')], ['port', tr('پورت')], ['process_name', tr('نام فایل برنامه')]];
const RA = [['proxy', tr('از سرور')], ['direct', tr('مستقیم')], ['block', tr('مسدود')]];
/** Whether the "through a server" sites work right now, and what to do if not. */
function sitesStatus() {
  const { rules, sitesViaProxy } = S.settings;
  if (!rules.some((r) => r.enabled !== false && r.action === 'proxy' && /^domain/.test(r.type))) return null;
  const box = (ok, text, ...rest) => h('div', { class: `note ${ok ? 'ok' : ''}`, id: 'sitesStatus' }, h('span', null, text), ...rest);
  if (S.sites.state === 'on' && sitesViaProxy) return box(true, tr('سایت‌هایی که «از سرور» گذاشته‌ای همین حالا در مرورگر باز می‌شوند؛ لازم نیست VPN را وصل کنی.'));
  if (S.sites.state === 'busy') return S.state.status === 'on' && S.state.mode === 'proxy' ? null : box(false, tr('برنامه‌ی دیگری پروکسی ویندوز را گرفته است، برای همین رها کنار ایستاده. آن را که خاموش کنی، این سایت‌ها خودشان راه می‌افتند.'));
  if (!sitesViaProxy) return box(false, tr('این سایت‌ها فقط وقتی VPN وصل است از سرور باز می‌شوند.'), h('button', { class: 'btn main push', onclick: () => set({ sitesViaProxy: true }) }, tr('بدون VPN هم باز شوند')));
  if (S.pool.status === 'off') return box(false, tr('برای باز شدن بدون VPN، بخش «پروکسی» باید روشن باشد و سرور داشته باشد.'), h('button', { class: 'btn main push', onclick: () => go('proxy') }, tr('رفتن به پروکسی')));
  return null;
}
function rulesPage() {
  const ready = S.rulesReady.length === 3;
  const add = async () => {
    const value = $('rv').value.trim();
    if (!value) { $('rv').focus(); return; }
    await set({ rules: [...S.settings.rules, { type: $('rt').value, value, action: $('ra').value, enabled: true }] });
    render(true);
  };
  const upd = (i, patch) => set({ rules: S.settings.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return h('div', { class: 'stack' }, head(tr('سایت‌ها'), tr('کدام سایت از سرور باز شود، کدام مستقیم و کدام بسته باشد.'), () => [
    para(tr('«تونل برنامه‌ها» برنامه‌ها را جدا می‌کند و این صفحه سایت‌ها را؛ روی VPN و پروکسی هر دو اثر دارد.')),
    para(tr('سایت‌های «از سرور» در مرورگر بدون وصل کردن VPN هم باز می‌شوند: رها به ویندوز می‌گوید فقط همین سایت‌ها را به بخش «پروکسی» بدهد. بقیه‌ی سایت‌ها دست نمی‌خورند.')),
    terms([tr('از سرور'), tr('سایت همیشه با IP سرور باز می‌شود، چه VPN وصل باشد چه نباشد.')], [tr('مستقیم'), tr('سایت با اینترنت خودت باز می‌شود، حتی وقتی VPN وصل است.')], [tr('مسدود'), tr('سایت اصلاً باز نمی‌شود.')]),
    para([tr('مثال: '), ltr('instagram.com'), tr(' را بنویس، «از سرور» را انتخاب کن و «افزودن» را بزن. لینک کامل هم بچسبانی، خودش درستش می‌کند.')])]),
    h('section', { class: 'card' }, toggle('bypassIran', tr('سایت‌های ایرانی مستقیم باز شوند'), tr('سریع‌تر، و بانک‌ها IP ایران می‌بینند')), toggle('blockAds', tr('مسدود کردن تبلیغات'), tr('دامنه‌های شناخته‌شده‌ی تبلیغ و ردیابی باز نمی‌شوند')),
      toggle('blockQuic', tr('بستن QUIC'), tr('اگر یوتیوب یا سایت‌های گوگل کند است، روشنش کن')),
      h('div', { class: 'set' }, h('div', { class: 'txt' }, tr('فهرست سایت‌ها'), h('div', { class: 'sub' }, ready ? tr('فهرست‌ها روی سیستم هستند') : tr('هنوز دانلود نشده‌اند؛ تا آن موقع فقط دامنه‌های .ir شناخته می‌شوند'))),
        btn(ready ? 'refresh' : 'bring', ready ? tr('به‌روزرسانی') : tr('دانلود'), () => act('rules', () => call('updateRules'), tr('فهرست‌ها به‌روز شد')), { busy: 'rules', busyText: tr('در حال دانلود…') }))),
    h('section', { class: 'card stack' }, title('rules', tr('سایت‌های خودت')), h('p', { class: 'sub' }, tr('این‌ها از همه‌ی قانون‌های دیگر جلوترند و از بالا به پایین بررسی می‌شوند.')), sitesStatus(),
      h('div', { class: 'addform' }, h('select', { id: 'rt', 'aria-label': tr('نوع') }, RT.map(([v, l]) => h('option', { value: v }, l))), h('input', { type: 'text', id: 'rv', dir: 'ltr', placeholder: 'instagram.com', 'aria-label': tr('مقدار'), onkeydown: (e) => { if (e.key === 'Enter') add(); } }),
        h('select', { id: 'ra', 'aria-label': tr('مسیر') }, RA.map(([v, l]) => h('option', { value: v }, l))), btn('plus', tr('افزودن'), add, { kind: 'main' })),
      h('div', null, S.settings.rules.map((r, i) => h('div', { class: 'rule' }, h('input', { type: 'checkbox', checked: r.enabled !== false, 'aria-label': tr('فعال'), onchange: (e) => upd(i, { enabled: e.target.checked }) }),
        h('span', { class: `via ${r.action === 'proxy' ? 't' : r.action === 'direct' ? 'd' : ''}` }, Object.fromEntries(RA)[r.action]), h('span', { class: 'name' }, ltr(r.value), h('div', { class: 'sub' }, Object.fromEntries(RT)[r.type], S.sites.more[i]?.length ? h('span', { title: S.sites.more[i].join('\n') }, tr(' + بقیه‌ی سرویس‌هایش')) : null)),
        h('span', { class: 'push' }), iconBtn('trash', tr('حذف قانون'), () => set({ rules: S.settings.rules.filter((_, j) => j !== i) }))))),
      toggle('sitesViaProxy', tr('بدون VPN هم از سرور باز شوند'), tr('برای مرورگر و برنامه‌هایی که تنظیم پروکسی ویندوز را می‌خوانند'))));
}

// ---------- dns ----------
function dnsPage() {
  const custom = [['custom', tr('دلخواه…')]];
  return h('div', { class: 'stack' }, head('DNS', tr('چه کسی نام سایت‌ها را به نشانی تبدیل کند.'), () => [
    para(tr('DNS مثل دفترچه‌تلفن اینترنت است: نام سایت را می‌گیرد و نشانی‌اش را می‌دهد. اگر همه‌چیز درست کار می‌کند، لازم نیست به این صفحه دست بزنی.')),
    terms([tr('DNS داخل تونل'), tr('برای سایت‌هایی که از VPN می‌روند.')], [tr('DNS مسیر مستقیم'), tr('برای سایت‌های ایرانی و هر چیزی که بدون VPN می‌رود.')], [tr('حالت فقط DNS'), tr('جای VPN را می‌گیرد؛ IP عوض نمی‌شود و فقط سایت‌های تحریم‌شده باز می‌شوند.')])]),
    h('section', { class: 'card' }, choose('dnsRemote', tr('DNS داخل تونل'), tr('برای سایت‌هایی که از تونل می‌روند؛ رمزنگاری‌شده'), [...S.dns.remote, ...custom]),
      S.settings.dnsRemote === 'custom' && field('dnsRemoteCustom', tr('نشانی دلخواه'), tr('udp:// ،tls:// ،https:// یا h3://'), 'https://1.1.1.1/dns-query'),
      choose('dnsDirect', tr('DNS مسیر مستقیم'), tr('برای سایت‌های ایرانی و پیدا کردن نشانی سرور'), [...S.dns.direct, ...custom]),
      S.settings.dnsDirect === 'custom' && field('dnsDirectCustom', tr('نشانی دلخواه'), '', '178.22.122.100'),
      toggle('fakeIp', 'Fake IP', tr('باز شدن سریع‌تر سایت‌ها در حالت تونل. وقتی برنامه‌ها را جدا می‌کنی خودکار روشن می‌شود.'))),
    h('section', { class: 'card' }, h('div', { class: 'row' }, h('div', null, title('dns', tr('حالت فقط DNS')), h('p', { class: 'sub' }, tr('بدون هیچ سروری، فقط DNS کل ویندوز عوض می‌شود. برای رفع تحریم با شکن یا الکترو خوب است.'))),
      h('button', { class: 'btn push', disabled: S.settings.mode === 'dns', onclick: () => set({ mode: 'dns' }) }, S.settings.mode === 'dns' ? tr('انتخاب شده') : tr('انتخاب این حالت'))),
    choose('dnsMode', tr('DNS این حالت'), '', [...S.dns.all, ...custom]), S.settings.dnsMode === 'custom' && field('dnsModeCustom', tr('نشانی دلخواه'), '', 'https://dns.example/dns-query')));
}

// ---------- warp ----------
function warpPage() {
  const o = (k, t, d) => h('button', { class: 'opt', disabled: !S.warp && k !== 'off', 'aria-pressed': String(S.settings.warpMode === k), onclick: () => set({ warpMode: k }) }, h('b', null, t), h('span', { class: 'sub' }, d));
  const busy = ui.busy.has('scan');
  return h('div', { class: 'stack' }, head('WARP', tr('شبکه‌ی رایگان Cloudflare؛ تنها یا همراه کانفیگ خودت.'), () => [
    terms([tr('به چه درد می‌خورد؟'), tr('اگر سروری نداری، خودش به‌تنهایی یک VPN رایگان است. اگر داری، می‌تواند کنارش کار کند.')], [tr('اول WARP، بعد کانفیگ'), tr('وقتی IP سرورت فیلتر شده و مستقیم وصل نمی‌شود.')], [tr('اول کانفیگ، بعد WARP'), tr('وقتی سایتی IP سرورت را قبول نمی‌کند، چون سایت‌ها به‌جایش IP وارپ را می‌بینند.')], ['Endpoint', tr('نشانی ورودی WARP. اگر وصل نشد، «پیدا کردن سریع‌ترین» را بزن.')])]),
    !S.warp ? h('section', { class: 'card stack' }, h('h2', null, tr('ساخت حساب')), h('p', null, tr('یک حساب بی‌نام رایگان روی Cloudflare ساخته می‌شود و کلیدش فقط روی همین سیستم می‌ماند. با ساختن حساب، شرایط استفاده‌ی Cloudflare WARP را می‌پذیری.')),
      h('div', null, h('button', { class: 'btn main', disabled: ui.busy.has('reg'), onclick: () => act('reg', () => call('warpRegister'), tr('حساب WARP آماده شد')) }, icon('check'), ui.busy.has('reg') ? tr('در حال ساخت…') : tr('می‌پذیرم، بساز'))))
      : h('section', { class: 'card' }, h('div', { class: 'set' }, h('div', { class: 'txt' }, S.warp.plus ? tr('حساب WARP+') : tr('حساب WARP رایگان'), h('div', { class: 'sub ltr' }, S.warp.addresses[0])),
        h('button', { class: 'btn', onclick: async () => { const k = await ask({ title: tr('کلید WARP+'), text: tr('کلید لایسنس را از برنامه‌ی 1.1.1.1 بردار.'), value: '', ok: tr('ثبت') }); if (k) act('lic', () => call('warpLicense', k), tr('WARP+ فعال شد')); } }, icon('key'), tr('کلید WARP+')),
        h('button', { class: 'btn main', onclick: () => act('select', () => call('select', 'warp'), tr('WARP انتخاب شد')) }, S.settings.selected === 'warp' ? tr('سرور فعلی است') : tr('اتصال فقط با WARP')),
        iconBtn('trash', tr('حذف حساب'), async () => { if (await ask({ title: tr('حساب WARP از این سیستم حذف شود؟'), ok: tr('حذف'), danger: true })) call('warpRemove'); }))),
    h('h2', null, tr('همراه کانفیگ خودت')),
    h('div', { class: 'opts' }, o('off', tr('خاموش'), tr('فقط کانفیگ خودت')), o('before', tr('اول WARP، بعد کانفیگ'), tr('اگر IP سرورت فیلتر است، از داخل WARP به آن می‌رسی')), o('after', tr('اول کانفیگ، بعد WARP'), tr('سایت‌ها IP وارپ را می‌بینند، نه IP سرورت. سرور باید UDP داشته باشد. فقط برای VPN'))),
    S.warp && h('section', { class: 'card stack' }, field('warpEndpoint', 'Endpoint', tr('اگر WARP وصل نمی‌شود، یکی دیگر پیدا کن. خالی یعنی پیش‌فرض.'), 'engage.cloudflareclient.com:2408'),
      h('div', { class: 'row' }, h('button', { class: 'btn', disabled: busy, onclick: () => { scan = { done: 0, total: 120, found: 0 }; act('scan', async () => { scan = { list: await call('warpScan') }; }); } }, icon('search'), busy ? tr('در حال گشتن…') : tr('پیدا کردن سریع‌ترین')),
        busy && h('span', { class: 'sub', id: 'scan' }, scanText())),
      scan?.list && (scan.list.length ? h('div', null, scan.list.map((x) => h('div', { class: 'app' }, h('span', { class: 'name ltr' }, x.endpoint), paintMs(h('span'), x.ms), h('button', { class: 'btn', onclick: () => set({ warpEndpoint: x.endpoint }) }, S.settings.warpEndpoint === x.endpoint ? tr('انتخاب شده') : tr('انتخاب')))))
        : h('p', { class: 'dim' }, tr('هیچ Endpointی جواب نداد؛ احتمالاً اینترنتت WARP را بسته است. حالت «اول کانفیگ، بعد WARP» را امتحان کن.')))));
}
const scanText = () => (scan?.total ? tr`${num(scan.done)} از ${num(scan.total)} بررسی شد، ${num(scan.found)} مورد جواب داد` : '');

// ---------- connections ----------
function connRows() {
  const q = ui.connSearch.trim().toLowerCase();
  const l = (conns?.list || []).filter((c) => !q || `${c.host} ${c.app}`.toLowerCase().includes(q)).sort((a, b) => (b.up + b.down) - (a.up + a.down)).slice(0, 300);
  if (!live()) return h('div', { class: 'card empty', id: 'conns' }, h('b', null, tr('وصل نیستی')), tr('بعد از اتصال، می‌بینی هر برنامه از کدام مسیر می‌رود.'));
  return h('section', { class: 'card', id: 'conns' }, l.length ? l.map((c) => h('div', { class: 'conn' }, h('span', { class: `via ${c.via === 'direct' ? 'd' : 't'}` }, c.via === 'direct' ? tr('مستقیم') : c.proxy ? tr('پروکسی') : 'VPN'),
    h('span', { class: 'name' }, h('span', { class: 'cut' }, ltr(`${c.host}:${c.port}`)), h('span', { class: 'sub' }, c.app ? ltr(c.app) : tr('برنامه‌ی نامشخص'), c.server && [' · ', h('bdi', null, c.server)])),
    h('span', { class: 'sub push' }, tr`${size(c.down)} دریافت، ${size(c.up)} ارسال`), h('span', { class: 'tools' }, iconBtn('close', tr('بستن اتصال'), () => call('closeConnection', c.id))))) : h('p', { class: 'empty' }, tr('اتصالی نیست.')));
}
function connsPage() {
  return h('div', { class: 'stack' }, head(tr('اتصال‌ها'), tr('همین حالا کدام برنامه، به کجا و از کدام مسیر وصل است.'), () => [
    terms(['VPN', tr('از سرور VPN رد می‌شود.')], [tr('پروکسی'), tr('از آدرس بخش «پروکسی» آمده و با سرورهای همان بخش می‌رود.')], [tr('مستقیم'), tr('با اینترنت خودت می‌رود.')]), para(tr('اگر برنامه‌ای اینجا نیست، یا الان به اینترنت وصل نیست یا اصلاً از رها رد نمی‌شود.'))]),
    h('div', { class: 'row' }, h('div', { class: 'find' }, icon('search'), h('input', { type: 'search', placeholder: tr('نام برنامه یا سایت'), 'aria-label': tr('جست‌وجو در اتصال‌ها'), value: ui.connSearch, oninput: (e) => { ui.connSearch = e.target.value; $('conns').replaceWith(connRows()); } })),
      h('button', { class: 'btn', disabled: !live(), onclick: () => call('closeConnection').then(() => toast(tr('همه‌ی اتصال‌ها بسته شد'))) }, icon('close'), tr('بستن همه'))), connRows());
}
setInterval(async () => {
  if (page !== 'conns' || !S || !live() || document.hidden) return;
  conns = await call('connections').catch(() => null);
  if (page === 'conns' && !$('conns').contains(document.activeElement)) $('conns').replaceWith(connRows());
}, 1500);

// ---------- settings, logs ----------
function coreRow(kind, label, what) {
  const busy = ui.busy.has(`core-${kind}`);
  const found = newCore[kind];
  const run = (fn, done) => act(`core-${kind}`, fn, done);
  return h('div', { class: 'set' }, h('div', { class: 'txt' }, h('span', null, tr('هسته‌ی '), ltr(`${label} ${S.cores[kind] || '?'}`)),
    h('div', { class: 'sub' }, found ? (found.newer ? h('span', null, tr('نسخه‌ی '), ltr(found.version), tr` آماده است، ${size(found.size)}`) : tr('تازه‌ترین نسخه را داری')) : what)),
  found?.newer ? h('button', { class: 'btn main', disabled: busy, onclick: () => run(() => call('coreUpdate', kind), tr('هسته به‌روز شد')).then(() => { delete newCore[kind]; render(); }) }, icon('bring'), busy ? tr('در حال نصب…') : tr('به‌روزرسانی هسته'))
    : h('button', { class: 'btn', disabled: busy, onclick: () => run(async () => { newCore[kind] = await call('coreCheck', kind); }) }, icon('refresh'), busy ? tr('در حال بررسی…') : tr('بررسی نسخه‌ی تازه')));
}
// ---------- new versions ----------
const percent = () => (S.update.size ? Math.min(100, Math.floor((S.update.got / S.update.size) * 100)) : 0);
async function startUpdate() {
  if (S.update.state !== 'ready') { go('settings'); return; }
  if (!S.update.kind) { call('updatePage'); return; }
  const yes = await ask({ title: tr`به‌روزرسانی به ${S.update.version}`, ok: tr('دانلود و نصب'),
    text: tr('دانلود که تمام شد، رها خودش بسته می‌شود، نسخه‌ی تازه را نصب می‌کند و دوباره باز می‌شود. در این یک دقیقه VPN و پروکسی قطع‌اند. سرورها و تنظیماتت می‌مانند.') });
  if (yes) act('update', () => call('updateInstall'));
}
const updateText = () => {
  const u = S.update;
  if (u.state === 'ready') return [tr('نسخه‌ی '), ltr(u.version), tr` آماده است${u.size ? tr`، ${size(u.size)}` : ''}`];
  if (u.state === 'downloading') return [tr`در حال دانلود: ${size(u.got)}${u.size ? tr` از ${size(u.size)}` : ''}`];
  if (u.state === 'installing') return [tr('رها الان بسته می‌شود و با نسخه‌ی تازه برمی‌گردد')];
  return [u.state === 'none' ? tr('تازه‌ترین نسخه را داری') : tr('نسخه‌ی تازه از گیت‌هاب گرفته می‌شود')];
};
function updateCard() {
  const u = S.update;
  return h('section', { class: 'card', id: 'updateCard' }, title('bring', tr('به‌روزرسانی رها')),
    h('div', { class: 'set' }, h('div', { class: 'txt' }, h('span', null, tr('نسخه‌ی '), ltr(S.version)), h('div', { class: 'sub', id: 'updText' }, updateText()),
      u.state === 'downloading' && h('progress', { id: 'updBar', max: 100, value: percent(), 'aria-label': tr('پیشرفت دانلود') })),
    u.state === 'downloading' ? btn('close', tr('لغو'), () => call('updateCancel'))
      : u.state === 'ready' ? btn('bring', u.kind ? tr('به‌روزرسانی') : tr('صفحه‌ی دانلود'), startUpdate, { kind: 'main' })
        : btn('refresh', tr('بررسی نسخه‌ی تازه'), () => act('updcheck', () => call('updateCheck')), { busy: 'updcheck', busyText: tr('در حال بررسی…'), disabled: ['checking', 'installing'].includes(u.state) })),
    toggle('updateCheck', tr('خبر دادن نسخه‌ی تازه'), tr('روزی دو بار از گیت‌هاب می‌پرسد؛ دانلود و نصب فقط با دکمه‌ی خودت')));
}
/** The button in the menu, and the numbers of a running download without redrawing the page. */
function paintUpdate() {
  const u = S.update; const b = $('updBtn');
  b.hidden = !['ready', 'downloading', 'installing'].includes(u.state);
  b.replaceChildren(icon('bring'), h('span', null, u.state === 'ready' ? tr('نسخه‌ی تازه') : u.state === 'installing' ? tr('در حال نصب…') : tr`دانلود ${num(percent())}٪`));
  $('updText')?.replaceChildren(...updateText());
  if ($('updBar')) $('updBar').value = percent();
}
/** Once, on the first start after an update. */
function tellUpdated() {
  const { after } = S.update;
  if (!after) return;
  call('updateSeen');
  toast(after.ok ? tr`رها به نسخه‌ی ${after.version} به‌روز شد` : tr('نسخه‌ی تازه نصب نشد؛ همان نسخه‌ی قبلی باز شد'), !after.ok);
}

const disguiseHelp = () => [
  para(tr('سایت‌ها IP سرورت را می‌بینند، ولی ساعت مرورگرت هنوز تهران است و همین لو می‌دهد کجایی. با روشن کردن این گزینه، تا VPN وصل است ساعت و کشور ویندوز مثل سرور می‌شود و با قطع شدن VPN به حالت قبل برمی‌گردد.')),
  steps(tr('گزینه را روشن کن و VPN را وصل کن.'), tr('مرورگر را یک بار کامل ببند و باز کن تا ساعت تازه را بگیرد.')),
  para(tr('تا وصل هستی، ساعت همه‌ی ویندوز عوض می‌شود؛ حواست به قرارها و یادآورها باشد.')),
  terms([tr('بهترین روش اتصال'), tr('«تونل». در «پروکسی سیستم» تماس تصویری مرورگر (WebRTC) می‌تواند IP خودت را نشان بدهد.')],
    [tr('زبان مرورگر'), tr('اگر فارسی است، سایت‌ها آن را هم می‌بینند. از تنظیمات خود مرورگر عوضش کن.')],
    [tr('موقعیت مکانی'), tr('اگر سایتی اجازه‌ی موقعیت خواست، نده؛ ویندوز جای واقعی‌ات را از وای‌فای می‌فهمد.')]),
  para(tr('این کار ردت را کمتر می‌کند، ولی کسی را کاملاً ناشناس نمی‌کند: حسابی که با آن وارد شده‌ای و کوکی‌ها سر جایشان هستند.'))];
function disguiseCard() {
  const d = S.disguise; const s = S.settings;
  const text = d.error || (d.on ? tr`الان مثل ${country(d.country)}${d.city ? ` (${d.city})` : ''}؛ ساعت ${clockIn(d.zone)}` : !s.disguise ? '' : s.mode === 'dns' ? tr('در روش «فقط DNS» کاری نمی‌کند، چون IP عوض نمی‌شود.') : on() ? tr('صبر کن…') : tr('با وصل شدن VPN شروع می‌شود.'));
  return h('section', { class: 'card', id: 'disguise' }, title('mask', tr('حالت ناشناس'), info(tr('حالت ناشناس'), disguiseHelp)),
    toggle('disguise', tr('ساعت و کشور مثل سرور'), tr('تا سایت‌ها از ساعت دستگاهت نفهمند کجایی؛ با قطع VPN همه‌چیز برمی‌گردد')),
    s.disguise && text && h('div', { class: `note ${d.on ? 'ok' : ''}`, role: 'status' }, h('span', null, text)),
    s.disguise && d.on && d.automatic && h('div', { class: 'note' }, h('span', null, tr('«تنظیم خودکار منطقه‌ی زمانی» ویندوز روشن است و ممکن است ساعت را برگرداند.')), h('button', { class: 'btn push', onclick: () => call('clockSettings') }, tr('خاموشش کن'))));
}
/** The time in another zone, as the computer now shows it. */
const clockIn = (timeZone) => { try { return digits(new Date().toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' })); } catch { return ''; } };

function settingsPage() {
  return h('div', { class: 'stack' }, head(tr('تنظیمات')),
    updateCard(),
    h('section', { class: 'card' }, title('settings', tr('برنامه')),
      h('div', { class: 'set' }, h('div', { class: 'txt' }, tr('ظاهر')), h('div', { class: 'seg mini', role: 'group', 'aria-label': tr('ظاهر') }, [['light', tr('روشن'), 'sun'], ['dark', tr('تیره'), 'moon'], ['system', tr('مثل ویندوز'), 'screen']].map(([k, a, i]) => h('button', { 'aria-pressed': String(S.settings.theme === k), onclick: () => set({ theme: k }) }, icon(i), a)))), choose('language', tr('زبان / Language'), '', Object.entries(LANGS).map(([k, l]) => [k, l.name])), toggle('launchAtLogin', tr('اجرا با روشن شدن ویندوز'), tr('اگر برنامه‌ای مثل کلاد یا تلگرام به پروکسی رها وصل است، روشن بماند')), toggle('startHidden', tr('شروع بی‌صدا کنار ساعت')),
      toggle('autoConnect', tr('اتصال خودکار VPN هنگام باز شدن')), toggle('closeToTray', tr('با بستن پنجره روشن بماند'), tr('از آیکن کنار ساعت می‌شود خارج شد')),
      choose('subInterval', tr('به‌روزرسانی خودکار ساب‌ها'), '', [[0, tr('خاموش')], [6, tr('هر ۶ ساعت')], [12, tr('هر ۱۲ ساعت')], [24, tr('هر روز')]])),
    h('section', { class: 'card' }, title('power', tr('اتصال VPN')), toggle('autoReconnect', tr('اتصال دوباره‌ی خودکار'), tr('اگر هسته از کار افتاد تا ۵ بار تلاش می‌کند')), toggle('killSwitch', tr('جلوگیری از نشت (فقط روش پروکسی سیستم)'), tr('اگر اتصال افتاد، پروکسی ویندوز بسته می‌ماند تا IP واقعی‌ات لو نرود'))),
    disguiseCard(),
    h('details', { class: 'card', open: ui.adv, ontoggle: (e) => { ui.adv = e.target.open; } }, h('summary', null, tr('پیشرفته '), h('span', { class: 'sub' }, tr('اگر مشکلی نداری، دست نزن'))), choose('fragment', tr('تکه‌تکه کردن شروع TLS'), tr('اگر سرور TLS وصل نمی‌شود، «سبک» و بعد «کامل» را امتحان کن'), [['off', tr('خاموش')], ['record', tr('سبک')], ['tcp', tr('کامل، کندتر')]]), toggle('mux', 'Mux', tr('چند اتصال در یکی؛ سرور باید از mux مدل sing-box پشتیبانی کند. روی کانفیگ‌های Xray (مثل XHTTP) اثر ندارد')),
      choose('tunStack', tr('پشته‌ی شبکه‌ی تونل'), tr('اگر تونل ناپایدار است عوضش کن'), [['mixed', tr('ترکیبی')], ['system', tr('ویندوز')], ['gvisor', 'gVisor']]), field('mtu', 'MTU', tr('اگر بعضی سایت‌ها نصفه باز می‌شوند، ۱۳۰۰ بگذار')),
      toggle('strictRoute', tr('مسیر سخت‌گیرانه'), tr('جلوی نشت DNS و IPv6 را می‌گیرد. اگر ماشین مجازی مشکل داشت خاموشش کن')), toggle('ipv6', 'IPv6', tr('فقط اگر سرورت IPv6 دارد')),
      field('testUrl', tr('نشانی تست پینگ'), ''), choose('logLevel', tr('جزئیات گزارش'), '', [['error', tr('فقط خطا')], ['warn', tr('هشدار')], ['info', tr('معمولی')], ['debug', tr('کامل')]])),
    h('section', { class: 'card' }, title('save', tr('هسته و پشتیبان')),
      coreRow('sing-box', 'sing-box', tr('هسته‌ی اصلی؛ از گیت‌هاب رسمی، با بررسی امضای فایل')), coreRow('xray', 'Xray', tr('برای کانفیگ‌های XHTTP، mKCP و رمزنگاری VLESS')),
      h('div', { class: 'set' }, h('div', { class: 'txt' }, tr('پشتیبان'), h('div', { class: 'sub' }, tr('همه‌ی سرورها و تنظیمات؛ فایلش رمزهای سرورهایت را دارد، به کسی نده'))),
        h('button', { class: 'btn', onclick: () => act('exp', () => call('exportData')).then((r) => r && toast(tr('پشتیبان ذخیره شد'))) }, icon('save'), tr('ذخیره')),
        h('button', { class: 'btn', onclick: async () => { if (await ask({ title: tr('بازگرداندن پشتیبان؟'), text: tr('سرورها و تنظیمات فعلی جایگزین می‌شوند.'), ok: tr('انتخاب فایل') })) act('imp', () => call('importData')).then((r) => r && toast(tr('پشتیبان برگردانده شد'))); } }, icon('undo'), tr('بازگرداندن')))),
    h('p', { class: 'sub' }, tr('رها بر پایه‌ی sing-box (GPLv3) و Xray (MPL-2.0)')));
}
function logsPage() {
  const pre = h('pre', { class: 'logs', id: 'log', tabIndex: 0 });
  call('logs').then((t) => { pre.textContent = t || tr('هنوز گزارشی نیست.'); pre.scrollTop = pre.scrollHeight; });
  return h('div', { class: 'stack' }, h('div', { class: 'row' }, h('h1', null, tr('گزارش هسته')), h('button', { class: 'btn push', onclick: () => navigator.clipboard.writeText(pre.textContent).then(() => toast(tr('گزارش کپی شد')), () => toast(tr('کپی نشد'), true)) }, icon('copy'), tr('کپی'))), pre);
}

// ---------- shell ----------
const PAGES = { home: [tr('خانه'), home], proxy: [tr('پروکسی'), proxyPage], servers: [tr('سرورها'), serversPage], apps: [tr('تونل برنامه‌ها'), appsPage], rules: [tr('سایت‌ها'), rulesPage], dns: ['DNS', dnsPage], warp: ['WARP', warpPage], conns: [tr('اتصال‌ها'), connsPage], settings: [tr('تنظیمات'), settingsPage], logs: [tr('گزارش'), logsPage] };

const MENU = [['', ['home']], ['VPN', ['servers', 'apps', 'rules']], [tr('جدا از VPN'), ['proxy']], [tr('ابزارها'), ['conns', 'dns', 'warp', 'logs']]];
function nav() {
  const item = (k) => h('button', { id: `nav-${k}`, 'aria-current': page === k ? 'page' : undefined, onclick: () => go(k) }, icon(k), PAGES[k][0]);
  $('nav').replaceChildren(h('div', { class: 'brand' }, h('img', { src: 'icon.png', alt: '' }), tr('رها')),
    ...MENU.flatMap(([t, l]) => [t && h('div', { class: 'part' }, t), ...l.map(item)]).filter(Boolean), h('div', { class: 'grow' }), h('button', { id: 'updBtn', class: 'upd', hidden: true, onclick: startUpdate }),
    h('div', { class: 'foot' }, item('settings'), h('button', { class: 'theme', id: 'themeBtn', onclick: () => set({ theme: isLight() ? 'dark' : 'light' }) })));
  navState();
}
/** The parts of the menu that change by themselves: what is switched on, and which look comes next. */
function navState() {
  paintUpdate();
  $('nav-home').classList.toggle('live', on());
  $('nav-proxy').classList.toggle('live', S.pool.status === 'on' && !S.pool.note);
  const b = $('themeBtn');
  const label = isLight() ? tr('حالت تیره') : tr('حالت روشن');
  if (b.title !== label) { b.title = label; b.setAttribute('aria-label', label); b.replaceChildren(icon(isLight() ? 'moon' : 'sun')); }
}
let later = false;
/** Rebuilds the page, but never under the user's hands while they are typing. */
function render(force) {
  if (!S) return;
  const el = document.activeElement;
  if (!force && el && $('page').contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && /text|search|number|select|textarea/.test(el.type)) { later = true; return; }
  later = false;
  const focus = el?.id;
  const top = $('page').scrollTop;
  if (page !== 'logs' || !$('log')) $('page').replaceChildren(PAGES[page][1]());
  $('page').scrollTop = top;
  if (focus && !force) $(focus)?.focus({ preventScroll: true });
  // The apps page may already be asking for a bigger step that includes the reconnect.
  $('apply').hidden = !(S.dirty && on()) || !!$('splitStatus')?.querySelector('.btn.main');
  if (page === 'home') drawChart();
  if (page === 'proxy') paintPool();
  refreshPicker(); refreshAdder(); navState();
}
let queued = false;
/** Several messages often arrive together; they are drawn once, and not at all while the window is hidden. */
function renderSoon() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; render(); });
}
$('page').addEventListener('focusout', () => setTimeout(() => { if (later) render(); }, 60));
function go(p) {
  page = p;
  $('page').replaceChildren();
  nav(); render(true);
  $('page').scrollTop = 0;
}
const isLight = () => document.documentElement.dataset.theme === 'light';
function theme() {
  const t = S.settings.theme;
  document.documentElement.dataset.theme = t === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (S) { theme(); navState(); drawChart(); } });
$('applyBtn').onclick = () => call('connect').catch((e) => toast(e.message, true));

function gotState(st) {
  const was = S.state;
  S.state = st;
  if (st.status === 'on' && was.since !== st.since) loadIps();
}
window.raha.on((type, v) => {
  if (!S) return;
  if (type === 'snapshot') { const st = v.state; S = { ...v, state: S.state }; gotState(st); theme(); renderSoon(); }
  if (type === 'state') { S.dirty = v.dirty; gotState(v.state); renderSoon(); }
  if (type === 'disguise') { S.disguise = v; renderSoon(); }
  if (type === 'update') { const was = S.update.state; S.update = v; if (was === v.state) paintUpdate(); else renderSoon(); }
  if (type === 'pool') { S.pool = v.pool; S.stats = v.stats; renderSoon(); }
  if (type === 'stats') { S.stats = v; if (page === 'proxy') paintPool(); else if (page === 'home') $('portText')?.replaceChildren(...[portText()].flat()); }
  if (type === 'delay') { const s = S.servers.find((x) => x.id === v.id); if (s) s.delay = v.ms; const el = document.querySelector(`[data-ms="${CSS.escape(v.id)}"]`); if (el) paintMs(el, v.ms); }
  if (type === 'speed') {
    const s = S.servers.find((x) => x.id === v.id);
    const was = S.speeding?.id;
    S.speeding = v.job;
    if (s) Object.assign(s, v.patch);
    // A long list is not drawn again for each one; only its order waits for the end of the test.
    for (const id of new Set([was, v.id])) {
      const x = S.servers.find((y) => y.id === id);
      const el = x && document.querySelector(`[data-rate="${CSS.escape(id)}"]`);
      if (!el) continue;
      if (el.firstChild.dataset.ms) paintMs(el.firstChild, x.delay);
      el.replaceChildren(...[el.firstChild, rate(x)].filter(Boolean));
    }
    for (const b of document.querySelectorAll('[data-speed]')) if (b.dataset.speed === v.job?.where) b.replaceWith(speedBtn([], v.job.where));
  }
  if (type === 'scan') { scan = v; if ($('scan')) $('scan').textContent = scanText(); }
  if (type === 'log' && $('log')) { const p = $('log'); const end = p.scrollHeight - p.scrollTop - p.clientHeight < 40; p.append(v); while (p.childNodes.length > 1200) p.firstChild.remove(); if (end) p.scrollTop = p.scrollHeight; }
  if (type === 'traffic') {
    S.traffic = v; history.shift(); history.push([v.down, v.up]);
    if (page === 'home' && $('down')) { $('down').textContent = size(v.down, tr('/ث')); $('up').textContent = size(v.up, tr('/ث')); $('today').textContent = tr`امروز ${size(v.today || 0)}`; drawChart(); }
  }
});
setInterval(() => { if (page === 'home' && S && on() && $('clock')) $('clock').textContent = clock(Date.now() - S.state.since); }, 1000);
addEventListener('resize', drawChart);
addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'v' && ['servers', 'proxy'].includes(page) && !/INPUT|TEXTAREA/.test(document.activeElement.tagName) && !$('dlg').open) addBy(() => call('addClipboard', page === 'proxy')); });

call('snapshot').then((s) => { S = s; if (!PAGES[page]) page = 'home'; theme(); nav(); render(true); if (on()) loadIps(); tellUpdated(); });
