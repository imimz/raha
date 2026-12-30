'use strict';
// Servers and subscriptions: adding, refreshing, removing. Pure data, no Electron.
const crypto = require('crypto');
const { parseText, parseUserInfo, b64decode } = require('./parser');
const { tr } = require('./lang');

const id = (...p) => crypto.createHash('sha1').update(p.join('\0')).digest('hex').slice(0, 14);
const isUrl = (s) => /^https?:\/\/\S+$/i.test(s);

function toServers(parsed, groupId) {
  const seen = new Set();
  const out = [];
  for (const s of parsed.servers) {
    const sid = id(groupId, s.raw);
    if (seen.has(sid)) continue;
    seen.add(sid);
    out.push({ ...s, id: sid, groupId });
  }
  return out;
}

/** Splits pasted text into subscription URLs and everything else. */
function classify(text) {
  const lines = String(text).trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const urls = lines.filter(isUrl);
  return { urls, rest: urls.length ? lines.filter((l) => !isUrl(l)).join('\n') : String(text) };
}

// The proxy section keeps servers of its own: subscriptions marked `proxy`, and the group "proxy"
// in place of "manual". Everything else belongs to the VPN.
const isProxyGroup = (data) => {
  const ids = new Set(['proxy', ...data.subs.filter((s) => s.proxy).map((s) => s.id)]);
  return (groupId) => ids.has(groupId);
};
const proxyServers = (data) => { const mine = isProxyGroup(data); return data.servers.filter((s) => mine(s.groupId)); };
const vpnServers = (data) => { const theirs = isProxyGroup(data); return data.servers.filter((s) => !theirs(s.groupId)); };

/** Copies servers of the VPN section, with their subscriptions, into the proxy section. */
function copyToProxy(data, pred = () => true) {
  let added = 0;
  const known = new Set(data.servers.map((s) => s.id));
  for (const s of vpnServers(data).filter(pred)) {
    const sub = data.subs.find((x) => x.id === s.groupId);
    const groupId = sub ? id('proxy-sub', sub.url) : 'proxy';
    if (sub && !data.subs.some((x) => x.id === groupId)) data.subs.push({ ...sub, id: groupId, proxy: true });
    const { delay, speed, speedAt, ...rest } = s;
    const copy = { ...rest, id: id(groupId, s.raw), groupId };
    if (!known.has(copy.id)) { known.add(copy.id); data.servers.push(copy); added++; }
  }
  return added;
}

/** Data from before the proxy section existed: its port used the VPN's server, so it starts with that one's group. */
function splitProxy(data) {
  if (data.proxySplit) return;
  data.proxySplit = true;
  const s = data.settings;
  const one = data.servers.find((x) => x.id === s.selected);
  if (s.selected === 'auto') copyToProxy(data);
  else if (one) copyToProxy(data, (x) => (one.groupId === 'manual' ? x === one : x.groupId === one.groupId));
  // "Only the local port" was a way to connect; now that port is simply always there.
  if (s.mode === 'local') { s.mode = 'proxy'; s.autoConnect = false; }
}

function addManual(data, text, groupId = 'manual') {
  const parsed = parseText(text);
  const fresh = toServers(parsed, groupId);
  const known = new Set(data.servers.map((s) => s.id));
  const added = fresh.filter((s) => !known.has(s.id));
  data.servers.push(...added);
  if (groupId === 'manual' && !data.settings.selected && added.some((s) => s.outbound)) data.settings.selected = added.find((s) => s.outbound).id;
  return { added: added.length, duplicate: fresh.length - added.length, errors: parsed.errors };
}

/** Applies a downloaded subscription body. Keeps the user's selection when the same server is still there. */
function applySub(data, sub, body, headers = {}) {
  const parsed = parseText(body);
  if (!parsed.servers.length) {
    throw new Error(/^\s*</.test(body) ? tr('این نشانی به‌جای ساب، یک صفحه‌ی وب برگرداند') : tr('هیچ سروری در این ساب پیدا نشد'));
  }
  const fresh = toServers(parsed, sub.id);
  const old = data.servers.filter((s) => s.groupId === sub.id);
  // A panel that renews its links gives the "same" server a new id; the name still tells.
  const before = new Map([...old.map((s) => [s.name, { off: s.off, country: s.country }]), ...old.map((s) => [s.id, s])]);
  for (const s of fresh) {
    const was = before.get(s.id) || before.get(s.name);
    if (was?.delay !== undefined) s.delay = was.delay;
    if (was?.speedAt) { s.speed = was.speed; s.speedAt = was.speedAt; }
    if (was?.off) s.off = true;
    if (was?.country) s.country = was.country;
    if (was?.asked) s.asked = was.asked;
  }
  const key = sub.proxy ? 'poolMain' : 'selected';
  const picked = old.find((s) => s.id === data.settings[key]);
  const at = data.servers.findIndex((s) => s.groupId === sub.id);
  const others = data.servers.filter((s) => s.groupId !== sub.id);
  others.splice(at < 0 ? others.length : Math.min(at, others.length), 0, ...fresh);
  data.servers = others;
  if (picked && !fresh.some((s) => s.id === picked.id)) data.settings[key] = fresh.find((s) => s.name === picked.name && s.outbound)?.id || '';
  if (!sub.proxy && !data.settings.selected) data.settings.selected = fresh.find((s) => s.outbound)?.id || '';
  const title = headers['profile-title'];
  if (title && !sub.renamed) sub.name = (/^base64:/i.test(title) ? b64decode(title.slice(7)) : title)?.trim().slice(0, 80) || sub.name;
  sub.info = parseUserInfo(headers['subscription-userinfo']) || sub.info || null;
  sub.updatedAt = Date.now();
  sub.error = null;
  return { count: fresh.length, unsupported: fresh.filter((s) => !s.outbound).length, errors: parsed.errors.length };
}

/**
 * Reads servers again from their original text: those an older version could not use, or with
 * `all` every one of them (after an update, and for a backup file, whose ready-made part is not trusted).
 */
function revive(data, { all = false } = {}) {
  for (const s of data.servers) {
    if ((s.outbound && !all) || !s.raw) continue;
    try {
      const again = parseText(s.raw).servers[0];
      if (again?.outbound) {
        if (!s.outbound) delete s.delay;
        s.outbound = again.outbound;
        delete s.unsupported;
      } else if (again?.unsupported) { delete s.outbound; s.unsupported = again.unsupported; }
    } catch { /* unreadable; keep what there is */ }
  }
}

function newSub(data, url, name, proxy = false) {
  if (!isUrl(url)) throw new Error(tr('لینک ساب باید با http یا https شروع شود'));
  const sid = id(proxy ? 'proxy-sub' : 'sub', url);
  if (data.subs.some((s) => s.id === sid)) throw new Error(tr('این ساب قبلاً اضافه شده است'));
  const label = String(name || '').trim();
  return { id: sid, url, name: label || new URL(url).hostname, renamed: !!label, info: null, updatedAt: 0, ...(proxy ? { proxy } : {}) };
}

function removeServers(data, pred) {
  data.servers = data.servers.filter((s) => !pred(s));
  const sel = data.settings.selected;
  if (sel && !['auto', 'warp'].includes(sel) && !data.servers.some((s) => s.id === sel)) data.settings.selected = '';
  if (!data.servers.some((s) => s.id === data.settings.poolMain)) data.settings.poolMain = '';
}

module.exports = { proxyServers, vpnServers, copyToProxy, splitProxy, classify, addManual, applySub, newSub, removeServers, revive, isUrl };
