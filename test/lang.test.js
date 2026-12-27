'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const lang = require('../src/lib/lang');
const en = require('../src/lib/lang/en');

const { tr } = lang;
const FA = /[\u0600-\u06FF]/;
const say = (l, fn) => { lang.setLang(l); try { return fn(); } finally { lang.setLang('fa'); } };

test('every text in the code goes through tr() and has its English', () => {
  const { keys, bare } = JSON.parse(execFileSync(process.execPath, ['--expose-internals', path.join(__dirname, 'texts.js')], { encoding: 'utf8', maxBuffer: 1e7 }));
  assert.deepEqual(bare, []);
  assert.ok(Object.keys(keys).length > 700);
  assert.deepEqual(Object.keys(keys).filter((k) => !(k in en)).map((k) => `${keys[k]} ${k}`), [], 'missing in lang/en.js');
  assert.deepEqual(Object.keys(en).filter((k) => !(k in keys)), [], 'no longer in the code');
});

test('the English texts are whole', () => {
  const holes = (s) => [...new Set(s.match(/\{\d+\}/g))].sort().join();
  for (const [k, v] of Object.entries(en)) {
    assert.ok(v.trim() || !k.trim(), k);
    if (k !== 'زبان / Language') assert.doesNotMatch(v, /[\u0600-\u06FF\u06F0-\u06F9]/, k);
    for (const one of v.split('|')) assert.equal(holes(one), holes(k), k);
  }
});

test('texts, numbers and countries follow the language', () => {
  const servers = (n) => tr`${lang.num(n)} سرور`;
  assert.equal(servers(12), '۱۲ سرور');
  say('en', () => {
    assert.equal(servers(1), '1 server'); assert.equal(servers(12), '12 servers'); assert.equal(servers(1200), '1,200 servers');
    assert.equal(tr('یک متن تازه'), 'یک متن تازه');
    assert.equal(lang.country('DE'), 'Germany'); assert.equal(lang.digits('01:02'), '01:02'); assert.equal(lang.dir(), 'ltr');
  });
  assert.equal(lang.country('DE'), 'آلمان'); assert.equal(lang.digits('01:02'), '۰۱:۰۲');
  say('xx', () => assert.equal(lang.getLang(), 'fa'));
});

test('the first language is that of the user', () => {
  for (const [l, zone, want] of [[['fa-IR'], 'Europe/Berlin', 'fa'], [['en-US', 'fa'], 'UTC', 'fa'], [['en-US'], 'Asia/Tehran', 'fa'], [['en-IR'], 'UTC', 'fa'], [['de-DE', 'en'], 'Europe/Berlin', 'en'], [['fake'], 'UTC', 'en'], [[], 'UTC', 'en']]) assert.equal(lang.guess(l, zone), want, `${l} ${zone}`);
});

test('what Android shows has both languages', () => {
  const dir = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'app', 'raha', 'android');
  for (const f of fs.readdirSync(dir)) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
      const rest = line.replace(/Lang\.t\("[^"]*"(?: \+ [\w.]+ \+ "[^"]*")*, "[^"]*"/g, (m) => { assert.doesNotMatch(m.slice(m.lastIndexOf(', "')), FA); return ''; });
      assert.ok(!FA.test(rest), `${f}:${i + 1} ${line.trim()}`);
    });
  }
});
