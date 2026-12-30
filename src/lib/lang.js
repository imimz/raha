'use strict';
// The languages of Raha. The texts stand in the code in Persian, inside tr('…') or tr`… ${x} …`; lang/en.js has the English
// for each. Another language is one more file like that one, and its name in LANGS. Works in Node, in the window and on Android.
(() => {
  const inPage = typeof document !== 'undefined';
  // Where Linux is different from Windows, a text has another wording there.
  const LINUX_TEXTS = typeof module === 'object' ? require('./lang/linux') : window.RahaTexts.linux;
  let linux = inPage ? new URLSearchParams(window.location.search).get('os') === 'linux' : require('./os').LINUX;
  const LANGS = {
    fa: { name: 'فارسی', dir: 'rtl', locale: 'fa-IR', texts: null },
    en: { name: 'English', dir: 'ltr', locale: 'en-US', texts: typeof module === 'object' ? require('./lang/en') : window.RahaTexts.en },
  };
  let lang = 'fa';
  const now = () => LANGS[lang];
  const setLang = (l) => { lang = LANGS[l] ? l : 'fa'; };

  /**
   * The text in the language of the user. In a text for English, "{0} server|{0} servers" is for one and for more.
   * A text that is missing stays Persian rather than getting lost; a test finds those.
   */
  function tr(s, ...v) {
    const key = typeof s === 'string' ? s : s.reduce((all, part, i) => `${all}{${i - 1}}${part}`);
    let text = (linux && LINUX_TEXTS[key]?.[lang]) || (now().texts?.[key] ?? key);
    if (text.includes('|') && v.length) { const [one, many] = text.split('|'); text = v.map(String).find((x) => /^[\d,.]+$/.test(x)) === '1' ? one : many; }
    return v.length ? text.replace(/\{(\d+)\}/g, (_, i) => v[i]) : text;
  }
  const num = (n, o) => Number(n).toLocaleString(now().locale, o);
  const digits = (s) => (lang === 'fa' ? String(s).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]) : String(s));
  const country = (c) => { try { return new Intl.DisplayNames(lang, { type: 'region' }).of(c); } catch { return c || ''; } };

  /** Before the user has chosen: Persian for whoever has it among the languages of the system, or lives in Iran. */
  function guess(locales, zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    return locales.some((l) => /^fa\b|[-_]IR\b/i.test(l)) || zone === 'Asia/Tehran' ? 'fa' : 'en';
  }

  if (inPage) {
    setLang(new URLSearchParams(window.location.search).get('lang'));
    Object.assign(document.documentElement, { lang, dir: now().dir });
    // What already stands in index.html.
    window.addEventListener('DOMContentLoaded', () => {
      document.title = tr(document.title);
      for (const e of document.querySelectorAll('[aria-label]')) e.setAttribute('aria-label', tr(e.getAttribute('aria-label')));
      for (const e of document.querySelectorAll('[data-t]')) e.textContent = tr(e.textContent);
    });
  }
  const all = { setLinux: (yes) => { linux = yes; }, tr, num, digits, country, guess, setLang, getLang: () => lang, dir: () => now().dir, LANGS };
  if (typeof module === 'object') module.exports = all; else window.RahaLang = all;
})();
