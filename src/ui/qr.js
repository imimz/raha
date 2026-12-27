'use strict';
// QR codes, on Windows and on the phone: finds them in a picture, the screen or the camera's image, and draws them.
// All of it happens here; no picture leaves the device. The two libraries in vendor/ are loaded when first needed.
(() => {
  const loaded = {};
  const need = (file, name) => (loaded[name] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `vendor/${file}`;
    s.onload = () => resolve(window[name]);
    s.onerror = () => { delete loaded[name]; reject(new Error(`${file} is missing`)); };
    document.head.append(s);
  }));

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    return c.getContext('2d', { willReadFrequently: true });
  }

  /** The codes in one part of a picture. Each one found is painted over, so that the next can be seen. */
  function search(jsQR, src, x, y, w, h, scale) {
    const g = canvas(w * scale, h * scale);
    g.fillStyle = '#fff'; g.fillRect(0, 0, g.canvas.width, g.canvas.height); // a see-through ground counts as paper
    g.drawImage(src, x, y, w, h, 0, 0, g.canvas.width, g.canvas.height);
    const out = [];
    for (let i = 0; i < 10; i++) {
      const p = g.getImageData(0, 0, g.canvas.width, g.canvas.height);
      const r = jsQR(p.data, p.width, p.height, { inversionAttempts: 'attemptBoth' });
      if (!r) break;
      if (r.data.trim()) out.push(r.data.trim());
      const l = r.location;
      g.beginPath();
      for (const c of [l.topLeftCorner, l.topRightCorner, l.bottomRightCorner, l.bottomLeftCorner]) g.lineTo(c.x, c.y);
      g.closePath(); g.lineWidth = 6; g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.fill(); g.stroke();
    }
    return out;
  }

  /** Every code in a picture given as a data: address. A small code on a large screen is only seen from close by. */
  async function read(url) {
    const jsQR = await need('jsQR.js', 'jsQR');
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { return []; }
    const W = img.naturalWidth; const H = img.naturalHeight;
    const long = Math.max(W, H);
    const found = new Set();
    for (const size of [1000, 1800, 500]) {
      if (size > long && size !== 1000) continue;
      for (const t of search(jsQR, img, 0, 0, W, H, Math.min(1, size / long))) found.add(t);
      if (found.size) return [...found];
    }
    if (long < 900) for (const t of search(jsQR, img, 0, 0, W, H, 2)) found.add(t);
    const PART = 700; const STEP = 450;
    for (let y = 0; long >= 900 && (y === 0 || y < H - (PART - STEP)); y += STEP) {
      for (let x = 0; x === 0 || x < W - (PART - STEP); x += STEP) {
        for (const t of search(jsQR, img, x, y, Math.min(PART, W - x), Math.min(PART, H - y), 1)) found.add(t);
        await new Promise((r) => setTimeout(r)); // the window stays alive meanwhile
      }
    }
    return [...found];
  }

  /** What the camera shows right now: one code, or ''. */
  async function look(video) {
    const jsQR = await need('jsQR.js', 'jsQR');
    const { videoWidth: w, videoHeight: h } = video;
    if (!w) return '';
    const side = Math.min(w, h);
    const g = canvas(Math.min(side, 720), Math.min(side, 720));
    g.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, g.canvas.width, g.canvas.height);
    const p = g.getImageData(0, 0, g.canvas.width, g.canvas.height);
    return jsQR(p.data, p.width, p.height, { inversionAttempts: 'attemptBoth' })?.data.trim() || '';
  }

  /** @returns {Promise<HTMLCanvasElement|null>} null if the text is longer than a code can hold */
  async function draw(text) {
    const make = await need('qrcode.js', 'qrcode');
    make.stringToBytes = make.stringToBytesFuncs['UTF-8'];
    let q;
    // The less there is in it, the more damage it may take.
    for (const level of text.length < 300 ? ['M', 'L'] : ['L']) { try { q = make(0, level); q.addData(text); q.make(); break; } catch { q = null; } }
    if (!q) return null;
    const n = q.getModuleCount();
    const dot = Math.max(3, Math.floor(720 / (n + 8)));
    const g = canvas((n + 8) * dot, (n + 8) * dot);
    g.fillStyle = '#fff'; g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    g.fillStyle = '#000';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect((x + 4) * dot, (y + 4) * dot, dot, dot);
    return g.canvas;
  }

  const all = { read, look, draw };
  if (typeof module === 'object') module.exports = all; else window.RahaQr = all;
})();
