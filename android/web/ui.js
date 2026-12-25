'use strict';
// The window of Raha for Android. Everything it knows comes from logic.js.
const { Logic, DNS_REMOTE, DNS_DIRECT, DNS_ALL, isXray } = require('./logic');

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
let page = 'home';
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
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10', servers: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01', apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  rules: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6', power: 'M12 3v9M6.5 7a8 8 0 1011 0', wait: 'M12 3a9 9 0 019 9',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', edit: 'M4 20l1-4L16 5l3 3L8 19z', refresh: 'M20 11a8 8 0 10-2 6M20 5v6h-6', bolt: 'M13 3L5 14h6l-1 7 8-11h-6z', plus: 'M12 5v14M5 12h14',
  more: 'M12 5h.01M12 12h.01M12 19h.01', down: 'M6 9l6 6 6-6', next: 'M14 6l-6 6 6 6', close: 'M6 6l12 12M18 6L6 18', warn: 'M12 4L2.500 20h19zM12 10v4M12 17h.01', cloud: 'M7 18a5 5 0 01-.5-10A6 6 0 0118 9.5a4.3 4.3 0 010 8.5z',
  paste: 'M9 4h6v4H9zM9 6H5v14h14V6h-4', file: 'M6 3h8l5 5v13H6zM14 3v5h5', sort: 'M7 4v16M4 17l3 3 3-3M13 6h8M13 12h6M13 18h4', broom: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11l4 5M14 11l-4 5', up: 'M12 21V9M8 13l4-4 4 4M4 6V3h16v3',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]); s.append(p);
  if (name === 'more') s.setAttribute('stroke-width', '3');
  return s;
}
/** The same picture element each time, so that nothing blinks when the page is drawn again. */
const kept = new Map();
const picture = (src) => { if (!kept.has(src)) kept.set(src, h('img', { src, alt: '' })); return kept.get(src); };
const fa = (n) => Number(n).toLocaleString('fa-IR');
function size(n, per = '') {
  const u = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت', 'ترابایت'];
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return `${n.toLocaleString('fa-IR', { maximumFractionDigits: n < 10 && i > 1 ? 1 : 0 })} ${u[i]}${per}`;
}
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  return !t ? 'هنوز به‌روز نشده' : m < 1 ? 'همین حالا' : m < 60 ? `${fa(m)} دقیقه پیش` : m < 1440 ? `${fa(Math.round(m / 60))} ساعت پیش` : `${fa(Math.round(m / 1440))} روز پیش`;
}
const country = (c) => { try { return new Intl.DisplayNames('fa', { type: 'region' }).of(c); } catch { return c || ''; } };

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
  d.replaceChildren(...kids);
  d.showModal();
  return d;
}
function shut() { const d = $('dlg'); document.body.append($('toast')); d.close(); const f = onClose; onClose = null; f?.(); }
$('dlg').addEventListener('click', (e) => { if (e.target === $('dlg')) shut(); });
$('dlg').addEventListener('cancel', (e) => { e.preventDefault(); shut(); });

function ask({ title, text, value, ok = 'باشه', danger }) {
  return new Promise((resolve) => {
    let answer = null;
    const input = value !== undefined && h('input', { type: 'text', value, dir: 'auto', onkeydown: (e) => { if (e.key === 'Enter') yes(); } });
    const yes = () => { answer = input ? input.value : true; shut(); };
    open('', h('h2', null, title), text && h('p', { class: 'dim', dir: 'auto' }, text), input,
      h('div', { class: 'end' }, h('button', { class: `btn ${danger ? 'bad' : 'main'}`, onclick: yes }, ok), h('button', { class: 'btn', onclick: shut }, 'انصراف')));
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
  if (S().mode !== 'dns' && !R.serverName()) { if (R.data.servers.length) { go('servers'); toast('اول یک سرور انتخاب کن'); } else adder(); return; }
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
  const which = R.sitesOnly() ? 'فقط سایت‌های انتخابی از VPN می‌روند' : s.appMode === 'all' || !n ? 'همه‌ی برنامه‌ها از VPN می‌روند' : s.appMode === 'only' ? `فقط ${fa(n)} برنامه از VPN می‌رود` : `همه به‌جز ${fa(n)} برنامه از VPN می‌روند`;
  const label = busy ? 'در حال اتصال…' : on() ? 'وصل است' : status === 'error' ? 'وصل نشد' : 'خاموش';
  const text = busy ? 'چند لحظه صبر کن.' : status === 'error' ? error : on() ? warning || clock(Date.now() - since) : R.data.servers.length || s.mode === 'dns' ? 'برای وصل شدن بزن.' : 'اول یک سرور اضافه کن.';
  const c = chosen();
  const place = (k) => { const v = ips[k]; return !v ? 'در حال گرفتن IP…' : v.error ? 'IP معلوم نشد' : [country(v.country), ' · ', h('bdi', { class: 'ltr' }, v.ip)]; };
  return h('div', { class: 'home' },
    h('div', { class: 'top' }, picture('icon.png'), 'رها'),
    updateNote(),
    h('section', { class: 'core' },
      h('button', { class: `power ${busy ? 'busy' : on() ? (warning ? 'warn' : 'on') : ''}`, 'aria-label': R.active() ? 'قطع کردن VPN' : 'وصل کردن VPN', onclick: power }, icon(busy ? 'wait' : 'power')),
      h('div', { class: 'state' }, label), h('p', { class: `msg ${status === 'error' ? 'err' : 'dim'}`, id: 'msg' }, text)),
    seg('mode', [['tun', 'تونل کامل'], ['dns', 'فقط DNS']]),
    h('section', { class: 'card flat' }, h('button', { class: 'pick', onclick: () => go(s.mode === 'dns' ? 'settings' : 'servers') },
      s.mode === 'dns' ? h('span', { class: 'tile vpn' }, icon('rules')) : c ? tile(c) : h('span', { class: 'tile vpn' }, icon(s.selected === 'warp' ? 'cloud' : s.selected === 'auto' ? 'bolt' : 'plus')),
      h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, s.mode !== 'dns' && c ? plain(c.name) : R.serverName() || 'انتخاب سرور')),
        h('span', { class: 'sub cut' }, s.mode === 'dns' ? 'IP عوض نمی‌شود؛ برای رفع تحریم' : on() && delay > 0 ? `پینگ ${fa(delay)} · ${which}` : which)), icon('next'))),
    on() && h('section', { class: 'card stack' },
      h('div', { class: 'pair', id: 'speed' }, speed()),
      s.mode !== 'dns' && h('div', { class: 'way t' }, h('i'), h('span', { class: 'grow cut' }, 'با VPN: ', place('tunnel'))),
      h('div', { class: 'way d' }, h('i'), h('span', { class: 'grow cut' }, s.mode === 'dns' ? 'IP تو: ' : 'بدون VPN: ', place('direct')))));
}
const speed = () => [h('div', null, h('div', { class: 'sub' }, 'دانلود'), h('div', { class: 'num' }, size(traffic?.down || 0, ' بر ثانیه'))), h('div', null, h('div', { class: 'sub' }, 'آپلود'), h('div', { class: 'num' }, size(traffic?.up || 0, ' بر ثانیه'))),
  h('div', { class: 'sub' }, `این اتصال: ${size(traffic?.total || 0)}`), h('div', { class: 'sub' }, `امروز: ${size(traffic?.today || 0)}`)];
function updateNote() {
  const u = R.update;
  if (u.state === 'ready') return h('div', { class: 'note good' }, icon('bolt'), h('span', { class: 'grow' }, `نسخه‌ی ${u.version} آماده است`), h('button', { class: 'btn main', onclick: () => act('install', () => R.installUpdate()) }, 'به‌روزرسانی'));
  if (u.state !== 'downloading') return null;
  return h('div', { class: 'note good' }, h('div', { class: 'grow' }, `در حال دانلود نسخه‌ی ${u.version}`, h('progress', { max: u.size || 1, value: u.got || 0 })), h('button', { class: 'btn', onclick: () => phone('cancelInstall') }, 'لغو'));
}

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
  return d === undefined ? null : d > 0 ? h('span', { class: `ms ${d < 300 ? 'g' : d < 700 ? 'm' : 'b'}` }, fa(d)) : h('span', { class: 'ms x' }, d === -2 ? 'نامعتبر' : 'بی‌جواب');
}
function serverRow(s) {
  const o = s.outbound;
  const sel = S().selected === s.id;
  return h('div', { class: `srv ${sel ? 'sel' : ''} ${o ? '' : 'no'}` },
    h('button', { class: 'pick', disabled: !o, 'aria-pressed': String(sel), onclick: () => act('select', () => R.select(s.id)) }, tile(s),
      h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, plain(s.name))),
        o ? h('span', { class: 'meta' }, h('span', { class: 'chip ltr' }, `${TYPE[o.type] || o.type}${isXray(s) && NET[o.network] ? ` ${NET[o.network]}` : ''}`), isOpen(o) && h('span', { class: 'chip warn' }, 'بدون رمزنگاری'),
          o.tls?.insecure && h('span', { class: 'chip warn' }, 'گواهی بررسی نمی‌شود')) : h('span', { class: 'sub cut' }, s.unsupported)), h('span', { id: `ms-${s.id}` }, ms(s))),
    iconBtn('more', `کارهای ${plain(s.name)}`, () => menu(plain(s.name), [
      ['copy', 'کپی لینک', () => phone('copy', s.raw).then(() => toast('لینک کپی شد'))],
      ['edit', 'تغییر نام', async () => { const n = await ask({ title: 'نام سرور', value: s.name, ok: 'ذخیره' }); if (n) R.rename('servers', s.id, n); }],
      ['trash', 'حذف', async () => { if (await ask({ title: 'این سرور حذف شود؟', text: s.name, ok: 'حذف', danger: true })) R.removeServer(s.id); }, 'bad']])));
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
  if (ui.sort) { const v = (s) => (s.delay > 0 ? s.delay : s.delay === undefined ? 1e6 : 1e7); list = [...list].sort((a, b) => v(a) - v(b)); }
  const shown = !ui.closed.has(id) || !!q;
  const i = sub?.info;
  const days = i?.expire ? Math.ceil((i.expire * 1000 - Date.now()) / 86400e3) : null;
  const bits = [`${fa(all)} سرور`, i?.total && `${size(i.used)} از ${size(i.total)}`, days !== null && (days < 0 ? 'منقضی شده' : `${fa(days)} روز مانده`), sub && ago(sub.updatedAt), /^http:/i.test(sub?.url) && 'لینک ناامن (http)'].filter(Boolean).join(' · ');
  const fill = i?.total ? h('i') : null;
  if (fill) fill.style.width = `${Math.min(100, (i.used / i.total) * 100)}%`;
  const updating = ui.busy.has(`sub${id}`);
  return h('section', { class: 'card flat' },
    h('div', { class: 'group' }, h('button', { class: 'fold', 'aria-expanded': String(shown), onclick: () => { if (ui.closed.has(id)) ui.closed.delete(id); else ui.closed.add(id); render(); } }, icon('down'),
      h('span', { class: 'grow' }, h('h2', { class: 'cut' }, h('bdi', null, name)), h('span', { class: 'sub cut' }, bits))),
    sub && iconBtn(updating ? 'wait' : 'refresh', 'به‌روزرسانی ساب', () => act(`sub${id}`, () => R.refreshSub(sub), (r) => `${fa(r.count)} سرور دریافت شد`), { disabled: updating, class: `icon ${updating ? 'spin' : ''}` }),
    iconBtn('more', `کارهای ${name}`, () => menu(name, [
      ['bolt', 'پینگ این گروه', () => act('test', () => R.test(id))],
      ['broom', 'حذف بی‌جواب‌ها', async () => { const n = R.data.servers.filter((s) => s.groupId === id && s.delay < 0).length; if (!n) toast('سرور بی‌جوابی نیست'); else if (await ask({ title: `${fa(n)} سرور بی‌جواب حذف شود؟`, ok: 'حذف', danger: true })) R.removeDead(id); }],
      sub && ['copy', 'کپی لینک ساب', () => phone('copy', sub.url).then(() => toast('لینک ساب کپی شد'))],
      sub && ['edit', 'تغییر نام', async () => { const n = await ask({ title: 'نام ساب', value: sub.name, ok: 'ذخیره' }); if (n) R.rename('subs', id, n); }],
      sub && ['trash', 'حذف ساب', async () => { if (await ask({ title: 'ساب و همه‌ی سرورهایش حذف شود؟', text: sub.name, ok: 'حذف', danger: true })) R.removeSub(id); }, 'bad']]))),
    fill && h('div', { class: 'bar' }, fill), sub?.error && h('p', { class: 'sub b', dir: 'rtl' }, `به‌روزرسانی نشد: ${sub.error}`),
    shown && list.map(serverRow));
}
function servers() {
  const { servers: list, subs, warp } = R.data;
  if (!list.length && !subs.length) {
    return h('div', { class: 'stack' }, head('سرورها'), h('section', { class: 'card empty' }, h('span', { class: 'tile vpn' }, icon('servers')), h('b', null, 'هنوز سروری نداری'),
      h('p', null, 'لینک کانفیگ یا سابی را که گرفته‌ای اضافه کن.')), btn('plus', 'اضافه کردن سرور', adder, { kind: 'main wide' }), warp && specialRow('warp', 'Cloudflare WARP', 'بدون سرور شخصی', 'cloud'));
  }
  const testing = !!R.testing;
  const several = list.filter((s) => s.outbound).length > 1;
  return h('div', { class: 'stack' },
    head('سرورها', iconBtn('sort', 'مرتب کردن بر اساس پینگ', () => { ui.sort = !ui.sort; render(); }, { 'aria-pressed': String(ui.sort), class: `icon ${ui.sort ? 'g' : ''}` }),
      iconBtn(testing ? 'close' : 'bolt', testing ? 'توقف پینگ' : 'پینگ همه', () => (testing ? phone('stopTest') : act('test', () => R.test())), { class: `icon ${testing ? 'b' : ''}` }), iconBtn('plus', 'اضافه کردن سرور', adder, { class: 'icon g' })),
    list.length > 12 && h('input', { type: 'search', id: 'search', placeholder: 'جست‌وجوی سرور', value: ui.search, oninput: (e) => { ui.search = e.target.value; render(); } }),
    !ui.search && (several || warp) && h('section', { class: 'card flat' }, several && specialRow('auto', 'خودکار', active() || 'همیشه سریع‌ترین سرور', 'bolt'), warp && specialRow('warp', 'Cloudflare WARP', 'بدون سرور شخصی', 'cloud')),
    subs.map((s) => group(s.id, s.name, s)), group('manual', 'کانفیگ‌های من'));
}
/** With "auto": which one it is using now. */
function active() {
  if (!on() || S().selected !== 'auto' || !/^server-\d+$/.test(traffic?.active)) return '';
  const s = R.data.servers.filter((x) => x.outbound && (isXray(x) || R.known?.get(x.id) !== false))[Number(traffic.active.slice(7))];
  return s ? `الان: ${plain(s.name)}` : '';
}

function adder(text = '') {
  const box = h('textarea', { id: 'addBox', value: typeof text === 'string' ? text : '', placeholder: 'لینک ساب یا کانفیگ را این‌جا بگذار؛ چند تا هم با هم می‌شود.' });
  const go1 = (t) => act('add', async () => { if (!t.trim()) throw new Error('هنوز چیزی ننوشته‌ای'); add.disabled = true; add.textContent = 'در حال اضافه کردن…'; try { const r = await R.add(t); shut(); go('servers'); return r; } finally { add.disabled = false; add.textContent = 'اضافه کن'; } },
    (r) => (r.added ? `${fa(r.added)} سرور اضافه شد` : 'این‌ها را از قبل داشتی'));
  const add = h('button', { class: 'btn main', onclick: () => go1(box.value) }, 'اضافه کن');
  open('', h('h2', null, 'اضافه کردن سرور'), box,
    h('div', { class: 'end' }, btn('paste', 'چسباندن', async () => { const t = await phone('paste'); if (t.trim()) box.value = t; else toast('چیزی کپی نشده', true); }),
      btn('file', 'از فایل', async () => { try { const f = await phone('openFile'); if (f) box.value = f.text; } catch (e) { toast(e.message, true); } })),
    h('div', { class: 'end' }, add, h('button', { class: 'btn', onclick: shut }, 'انصراف')));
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
  const help = { all: 'همه‌ی برنامه‌ها از VPN می‌روند.', only: 'فقط برنامه‌های این فهرست از VPN می‌روند؛ مثلاً یک بازی. بقیه با اینترنت خودت کار می‌کنند.', except: 'همه از VPN می‌روند، به‌جز برنامه‌های این فهرست؛ مثلاً برنامه‌ی بانک.' }[s.appMode];
  return h('div', { class: 'stack' }, head('برنامه‌ها'), h('p', { class: 'dim' }, 'انتخاب کن کدام برنامه‌ها از VPN بروند.'),
    seg('appMode', [['all', 'همه'], ['only', 'فقط این‌ها'], ['except', 'همه به‌جز این‌ها']]), h('p', { class: 'sub' }, help),
    s.appMode !== 'all' && [!l.length && h('div', { class: 'note' }, icon('warn'), h('span', null, 'تا برنامه‌ای انتخاب نکنی، همه از VPN می‌روند.')), btn('plus', 'انتخاب برنامه‌ها', picker, { kind: 'main wide' }),
      l.length > 0 && h('section', { class: 'card flat' }, l.map((a) => h('div', { class: 'app row pick' }, appTile(a.pkg), h('span', { class: 'name cut' }, h('bdi', null, a.name)),
        iconBtn('close', `برداشتن ${a.name}`, () => set({ apps: S().apps.filter((x) => x.pkg !== a.pkg) })))))],
    s.mode === 'dns' && h('div', { class: 'note' }, icon('warn'), h('span', null, 'در حالت «فقط DNS» این انتخاب اثری ندارد.')));
}
async function picker() {
  const list = h('div', { class: 'list' }, h('p', { class: 'dim empty' }, 'در حال خواندن برنامه‌ها…'));
  const picked = new Map(S().apps.map((a) => [a.pkg, a]));
  let system = false;
  const draw = () => {
    const q = find.value.trim().toLowerCase();
    const l = apps.filter((a) => (system || q || !a.system || picked.has(a.pkg)) && (!q || `${a.name} ${a.pkg}`.toLowerCase().includes(q)));
    list.replaceChildren(...l.map((a) => h('label', { class: 'app row pick' }, appTile(a.pkg), h('span', { class: 'name' }, h('span', { class: 'cut' }, h('bdi', null, a.name)), h('span', { class: 'sub cut ltr' }, a.pkg)),
      h('input', { type: 'checkbox', class: 'check', checked: picked.has(a.pkg), onchange: (e) => { if (e.target.checked) picked.set(a.pkg, { name: a.name, pkg: a.pkg }); else picked.delete(a.pkg); } }))),
    ...(q || system ? [] : [h('button', { class: 'btn wide', onclick: () => { system = true; draw(); } }, 'نشان دادن برنامه‌های خود گوشی')]));
  };
  const find = h('input', { type: 'search', placeholder: 'جست‌وجوی برنامه', oninput: () => apps && draw() });
  open('full', h('div', { class: 'row' }, h('h1', null, 'انتخاب برنامه‌ها'), h('button', { class: 'btn main', onclick: () => { const l = [...picked.values()]; shut(); set({ apps: l }); } }, 'تمام')), find, list);
  try { apps ||= (await phone('apps')).sort((a, b) => a.name.localeCompare(b.name, 'fa')); draw(); } catch (e) { shut(); toast(e.message, true); }
}

// --- sites ---
const ACTION = { proxy: ['از VPN', 't'], direct: ['بدون VPN', 'd'], block: ['بسته', 'b'] };
const KNOWN = [['telegram', 'telegram.org', 'تلگرام'], ['instagram', 'instagram.com', 'اینستاگرام'], ['youtube', 'youtube.com', 'یوتیوب'], ['whatsapp', 'whatsapp.com', 'واتساپ'], ['discord', 'discord.com', 'دیسکورد'], ['spotify', 'spotify.com', 'اسپاتیفای'], ['chatgpt', 'chatgpt.com', 'ChatGPT'], ['claude', 'claude.ai', 'Claude'], ['tiktok', 'tiktok.com', 'تیک‌تاک']];
const addRule = (r) => R.set({ rules: [...S().rules, { id: `${Date.now()}`, enabled: true, ...r }] });
function sites() {
  const { rules, siteMode, mode, appMode, apps: chosenApps } = S();
  const only = siteMode === 'only';
  const note = (text) => h('div', { class: 'note' }, icon('warn'), h('span', null, text));
  return h('div', { class: 'stack' }, head('سایت‌ها', iconBtn('plus', 'قانون تازه', ruleForm, { class: 'icon g' })), h('p', { class: 'dim' }, 'انتخاب کن کدام سایت‌ها از VPN بروند.'),
    seg('siteMode', [['all', 'همه‌ی سایت‌ها'], ['only', 'فقط این سایت‌ها']]),
    h('p', { class: 'sub' }, only ? 'فقط سایت‌هایی که این‌جا انتخاب می‌کنی از VPN می‌روند. بقیه با اینترنت خودت باز می‌شوند.' : 'همه از VPN می‌روند، به‌جز آن‌هایی که با + «بدون VPN» یا «بسته» می‌گذاری.',
      ' ', R.active() ? 'تغییرها خودشان اجرا می‌شوند.' : 'وقتی VPN را وصل کنی اجرا می‌شود.'),
    mode === 'dns' ? note('الان روی «فقط DNS» هستی و راه سایت‌ها عوض نمی‌شود. در خانه «تونل کامل» را بزن.')
      : only && !R.sitesOnly() ? note('تا سایتی انتخاب نکنی، همه از VPN می‌روند.')
        : appMode === 'only' && chosenApps.length > 0 && note('این انتخاب فقط در برنامه‌هایی اثر دارد که در بخش «برنامه‌ها» انتخاب کرده‌ای.'),
    only && known(rules),
    h('section', { class: 'card' }, !only && toggle('bypassIran', 'سایت‌های ایرانی بدون VPN', 'بانک و سایت‌های داخلی با اینترنت خودت باز می‌شوند'), toggle('blockAds', 'بستن تبلیغ‌ها', 'سایت‌های تبلیغاتی باز نمی‌شوند'),
      h('div', { class: 'set' }, h('div', { class: 'txt' }, 'فهرست سایت‌ها', h('div', { class: 'sub' }, Object.keys(R.rules).length ? `به‌روزشده ${ago(Math.min(...Object.values(R.rules)))}` : 'هنوز دانلود نشده؛ فعلاً فقط نشانی‌های ir. شناخته می‌شوند')),
        btn('refresh', 'دانلود', () => act('rules', () => R.updateRules(), 'فهرست سایت‌ها به‌روز شد'), { busy: 'rules', busyText: 'صبر کن…' }))),
    rules.length > 0 && h('section', { class: 'card flat' }, rules.map((r) => h('div', { class: 'pick' }, h('span', { class: 'name' }, h('span', { class: 'cut ltr' }, r.value), h('span', { class: `sub ${{ proxy: 'g', direct: 'm', block: 'b' }[r.action]}` }, `${ACTION[r.action][0]}${R.more(r).length ? ` · با ${fa(R.more(r).length)} نشانی وابسته` : ''}`)),
      iconBtn('trash', 'حذف قانون', () => set({ rules: S().rules.filter((x) => x !== r) }))))));
}
/** Well-known services, each with all its addresses. */
const known = (rules) => h('section', { class: 'card stack' }, h('div', null, h('h2', null, 'از VPN بروند'), h('p', { class: 'sub' }, 'هر کدام را بزنی، سایت و برنامه‌اش با هم از VPN می‌روند. برای سایت‌های دیگر + را بزن.')),
  h('div', { class: 'logos' }, KNOWN.map(([id, site, name]) => { const r = rules.find((x) => x.type === 'domain_suffix' && x.action === 'proxy' && x.value === site); return h('button', { 'aria-pressed': String(!!r), onclick: () => (r ? set({ rules: rules.filter((x) => x !== r) }) : act('rule', async () => addRule({ type: 'domain_suffix', value: site, action: 'proxy' }))) }, h('span', { class: 'logo' }, picture(`logos/${id}.svg`)), name); })));
function ruleForm() {
  const v = h('input', { type: 'text', dir: 'ltr', placeholder: 'example.com', autocapitalize: 'off', spellcheck: false });
  const type = h('select', null, [['domain_suffix', 'سایت و زیرمجموعه‌هایش'], ['domain_keyword', 'نشانی‌هایی که این کلمه را دارند'], ['ip_cidr', 'IP یا محدوده'], ['port', 'پورت']].map(([k, l]) => h('option', { value: k }, l)));
  const action = h('select', null, Object.entries(ACTION).map(([k, [l]]) => h('option', { value: k }, l)));
  action.value = S().siteMode === 'only' ? 'proxy' : 'direct';
  open('', h('h2', null, 'قانون تازه'), h('div', { class: 'stack' }, v, type, action), h('div', { class: 'end' }, h('button', { class: 'btn main', onclick: () => { try { addRule({ type: type.value, value: v.value.trim(), action: action.value }); shut(); } catch (e) { toast(e.message, true); } } }, 'اضافه کن'), h('button', { class: 'btn', onclick: shut }, 'انصراف')));
  v.focus();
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
const names = (t) => [...Object.entries(t).map(([k, v]) => [k, v.label]), ['custom', 'دلخواه']];
const section = (title, ...rows) => h('section', null, h('h2', null, title), h('div', { class: 'card' }, rows));

function settings() {
  const s = S();
  const w = R.data.warp;
  return h('div', { class: 'stack' }, head('تنظیمات'),
    section('برنامه', choose('theme', 'ظاهر', '', [['system', 'مثل گوشی'], ['dark', 'تیره'], ['light', 'روشن']]), toggle('boot', 'وصل شدن بعد از روشن شدن گوشی'),
      line('دکمه‌ی رها در بالای گوشی', 'در نوار تنظیمات سریع، کنار وای‌فای؛ با یک لمس وصل و قطع می‌شود', () => offerTile(true), 'plus'),
      line('همیشه روشن و بستن نشتی', 'در تنظیمات اندروید: «VPN همیشه روشن» و «مسدود کردن اتصال بدون VPN»', () => phone('vpnSettings').catch((e) => toast(e.message, true))),
      choose('subInterval', 'به‌روزرسانی خودکار ساب‌ها', 'وقتی برنامه را باز می‌کنی', [[0, 'خاموش'], [6, 'هر ۶ ساعت'], [12, 'هر ۱۲ ساعت'], [24, 'هر روز']])),
    section('DNS', choose('dnsMode', 'DNS حالت «فقط DNS»', '', names(DNS_ALL)), s.dnsMode === 'custom' && field('dnsModeCustom', 'نشانی', '', 'https://1.1.1.1/dns-query'),
      choose('dnsRemote', 'DNS داخل VPN', '', names(DNS_REMOTE)), s.dnsRemote === 'custom' && field('dnsRemoteCustom', 'نشانی', '', 'https://1.1.1.1/dns-query'),
      choose('dnsDirect', 'DNS بدون VPN', 'برای سایت‌های ایرانی و خود سرور', names(DNS_DIRECT)), s.dnsDirect === 'custom' && field('dnsDirectCustom', 'نشانی', '', 'udp://1.1.1.1')),
    section('اگر وصل نمی‌شوی یا کند است', choose('fragment', 'تکه‌تکه کردن شروع اتصال', 'برای رد شدن از فیلترینگ', [['off', 'خاموش'], ['record', 'ملایم'], ['tcp', 'قوی']]), toggle('mux', 'ادغام اتصال‌ها (Mux)', 'فقط اگر سرور پشتیبانی کند'),
      toggle('blockQuic', 'بستن QUIC', 'اگر یوتیوب یا اینستاگرام کند است'), toggle('ipv6', 'IPv6'), field('mtu', 'MTU', 'اگر بعضی سایت‌ها نصفه باز می‌شوند، ۱۲۸۰ بگذار')),
    section('Cloudflare WARP', !w ? h('div', { class: 'set' }, words('حساب رایگان WARP', 'با زدن دکمه، یک حساب ناشناس در Cloudflare ساخته می‌شود و شرایط استفاده‌اش را می‌پذیری.'), btn('plus', 'ساختن', () => act('warp', () => R.warpRegister(), 'حساب WARP ساخته شد'), { busy: 'warp', busyText: 'صبر کن…' }))
      : [choose('warpMode', 'همراه سرور', '', [['off', 'خاموش'], ['before', 'اول WARP، بعد سرور'], ['after', 'اول سرور، بعد WARP']]), field('warpEndpoint', 'Endpoint', 'خالی یعنی پیش‌فرض', '162.159.192.1:2408'),
        h('div', { class: 'set' }, words('پیدا کردن Endpoint سالم', ui.scan || 'اگر WARP وصل نمی‌شود'), btn('bolt', 'جست‌وجو', scan, { busy: 'scan', busyText: 'صبر کن…' })),
        !w.plus && line('کلید WARP+', '', async () => { const k = await ask({ title: 'کلید WARP+', value: '', ok: 'ثبت' }); if (k) act('warp', () => R.warpLicense(k), 'کلید ثبت شد'); }), line('حذف حساب WARP', '', async () => { if (await ask({ title: 'حساب WARP حذف شود؟', ok: 'حذف', danger: true })) R.warpRemove(); }, 'trash')]),
    section('پشتیبان', line('ذخیره‌ی پشتیبان', 'سرورها، ساب‌ها و تنظیمات در یک فایل؛ کلید سرورها هم داخلش است', () => act('backup', () => phone('saveFile', 'raha-backup.json', R.backup()), (r) => r && 'پشتیبان ذخیره شد'), 'down'),
      line('برگرداندن پشتیبان', 'فایل پشتیبان رهای ویندوز را هم می‌خواند', () => act('restore', async () => { const f = await phone('openFile'); if (!f || !await ask({ title: 'پشتیبان برگردد؟', text: 'سرورها و تنظیمات فعلی با فایل پشتیبان جایگزین می‌شوند.', ok: 'برگردان', danger: true })) return false; await R.restore(f.text); return true; }, (r) => r && 'پشتیبان برگشت'), 'up')),
    section('درباره', h('div', { class: 'set' }, words(`رها ${R.info.version}`, `هسته‌ی sing-box ${R.info.core}`), btn('refresh', 'بررسی نسخه', () => act('update', () => R.checkUpdate(), () => (R.update.state === 'ready' ? `نسخه‌ی ${R.update.version} آماده است` : 'تازه‌ترین نسخه را داری')), { busy: 'update', busyText: 'صبر کن…' })),
      toggle('updateCheck', 'خبر دادن از نسخه‌ی تازه'), choose('logLevel', 'جزئیات گزارش', 'با «همه‌چیز» نام سایت‌هایی که باز می‌کنی هم ثبت می‌شود', [['error', 'فقط خطاها'], ['warn', 'معمولی'], ['info', 'بیشتر'], ['debug', 'همه‌چیز']]),
      line('گزارش کار هسته', 'اگر مشکلی هست، این کمک می‌کند', logs), line('کد برنامه در گیت‌هاب', 'رها متن‌باز است (GPL-3.0)', () => phone('open', 'https://github.com/imimz/raha').catch((e) => toast(e.message, true)))));
}
function scan() {
  act('scan', async () => {
    const l = await R.warpScan((done, total, found) => { ui.scan = `${fa(done)} از ${fa(total)}، ${fa(found)} سالم`; if (done % 5 === 0) render(); });
    ui.scan = '';
    if (!l.length) throw new Error('Endpoint سالمی پیدا نشد');
    R.set({ warpEndpoint: l[0].endpoint });
    return l[0];
  }, (r) => r && `سریع‌ترین گذاشته شد (${fa(r.ms)})`).finally(() => { ui.scan = ''; render(); });
}
async function logs() {
  const text = await phone('logs');
  const box = h('div', { class: 'list' }, h('pre', { class: 'logs' }, text || 'هنوز چیزی نیست'));
  open('full', h('div', { class: 'row' }, h('h1', null, 'گزارش کار'), iconBtn('copy', 'کپی', () => phone('copy', text).then(() => toast('کپی شد؛ ممکن است نام سایت‌ها در آن باشد'))), iconBtn('close', 'بستن', shut)), box);
  box.scrollTop = box.scrollHeight;
}

// --- the button in the phone's quick settings ---
let offered = false;
/** By itself once, when there is something to connect to; Android asks the user. */
async function offerTile(asked = false) {
  if (!asked && (offered || document.hidden || $('dlg').open || !R.data.servers.length)) return;
  offered = true;
  const r = await phone('tile', asked).catch(() => (asked ? 'manual' : ''));
  if (r === 'added') toast('دکمه‌ی رها بالای گوشی است؛ صفحه را از بالا پایین بکش');
  if (r !== 'manual') return;
  open('', h('h2', null, 'دکمه‌ی رها در بالای گوشی'), h('p', { class: 'dim' }, 'این گوشی نمی‌گذارد برنامه خودش دکمه را اضافه کند. یک بار این کار را بکن:'),
    h('p', null, '۱. صفحه را دو بار از بالا پایین بکش تا دکمه‌ها کامل دیده شوند.'), h('p', null, '۲. مداد یا «ویرایش» را بزن.'), h('p', null, '۳. دکمه‌ی «رها» را بگیر و بین دکمه‌های بالا بگذار.'),
    h('div', { class: 'end' }, h('button', { class: 'btn main', onclick: shut }, 'فهمیدم')));
}

// --- the whole ---
const PAGES = { home: ['خانه', 'home', home], servers: ['سرورها', 'servers', servers], apps: ['برنامه‌ها', 'apps', appsPage], sites: ['سایت‌ها', 'rules', sites], settings: ['تنظیمات', 'settings', settings] };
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
setInterval(() => { if (page === 'home' && on() && !R.state.warning && R.state.status !== 'connecting' && $('msg')) $('msg').textContent = clock(Date.now() - R.state.since); }, 1000);

window.RahaBack = () => { if ($('dlg').open) { shut(); return true; } if (page !== 'home') { go('home'); return true; } return false; };
let early = '';
let drawSoon = 0;
window.RahaPush = (type, value) => {
  if (!R.data) { if (type === 'incoming') early = value; return; }
  if (type === 'traffic') { const was = traffic?.active; traffic = value; if (page === 'home' && $('speed')) $('speed').replaceChildren(...speed()); if (page === 'servers' && was !== value.active) render(); return; }
  if (type === 'system') { ui.system = value; render(); return; }
  if (type === 'incoming') { adder(value); return; }
  if (type === 'installFailed') { if (value) toast(`نصب نشد: ${value}`, true); return; }
  if (type === 'connect') { if (!R.active()) power(); return; }
  R.heard(type, value);
  // A long list is not drawn again for each flag.
  if (type === 'place') { drawSoon ||= setTimeout(() => { drawSoon = 0; render(); }, 800); return; }
  if (type === 'delay' && (value.ms > 0 || !R.locating)) { const s = R.asked?.[value.i]; if (s && $(`ms-${s.id}`)) $(`ms-${s.id}`).replaceChildren(...[ms({ ...s, delay: value.ms })].filter(Boolean)); return; }
  if (type === 'delay') return;
  if (type === 'state') {
    if (value.status === 'on' && (value.delay > 0 || value.mode === 'dns')) offerTile();
    if (value.status !== 'on') { traffic = null; ips = {}; } else if (value.since !== ips.at && (value.delay !== -1 || value.mode === 'dns')) loadIps();
  }
  render();
};
R.load().then(() => {
  R.auto = true;
  render(); R.upkeep(); R.locateSoon(); window.RahaPush('state', R.state); setInterval(() => R.upkeep(), 15 * 60e3);
  if (early) adder(early); else if (R.wish && !R.active()) power(); else offerTile();
}, (e) => { $('page').textContent = e.message; });
