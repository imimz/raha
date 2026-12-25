'use strict';
// The few things of Node that the code shared with Raha for Windows (src/lib) uses, for a web page.

class Buffer extends Uint8Array {
  static from(v, enc) {
    if (typeof v !== 'string') return super.from(v);
    if (enc !== 'base64') return super.from(new TextEncoder().encode(v));
    // Like Node: both alphabets, and an end that does not come out even is ignored.
    let s = v.split('=')[0].replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
    if (s.length % 4 === 1) s = s.slice(0, -1);
    return super.from(atob(s), (c) => c.charCodeAt(0));
  }
  toString(enc) {
    if (enc === 'base64') return btoa(Array.from(this, (b) => String.fromCharCode(b)).join(''));
    if (enc === 'hex') return Array.from(this, (b) => b.toString(16).padStart(2, '0')).join('');
    return new TextDecoder().decode(this);
  }
}

function sha1(bytes) {
  const words = new Uint32Array(((bytes.length + 8) >> 6 << 4) + 16);
  bytes.forEach((b, i) => { words[i >> 2] |= b << (24 - (i % 4) * 8); });
  words[bytes.length >> 2] |= 0x80 << (24 - (bytes.length % 4) * 8);
  words[words.length - 1] = bytes.length * 8;
  const h = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const w = new Uint32Array(80);
  const rot = (x, n) => (x << n) | (x >>> (32 - n));
  for (let at = 0; at < words.length; at += 16) {
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      w[i] = i < 16 ? words[at + i] : rot(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rot(a, 5) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = rot(b, 30) >>> 0; b = a; a = t;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
  }
  return Buffer.from(Array.from(h).flatMap((x) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]));
}

const crypto = {
  createHash: () => { const parts = []; return { update(s) { parts.push(...Buffer.from(s)); return this; }, digest(enc) { const d = sha1(parts); return enc ? d.toString(enc) : d; } }; },
};

const isIPv4 = (h) => /^(\d{1,3}\.){3}\d{1,3}$/.test(h) && h.split('.').every((x) => Number(x) < 256 && !/^0\d/.test(x));
function isIPv6(h) {
  if (typeof h !== 'string' || !/^[0-9a-f:.]+(%\w+)?$/i.test(h) || !h.includes(':')) return false;
  try { return !!new URL(`http://[${h.replace(/%.*/, '')}]`); } catch { return false; }
}
const net = { isIPv4, isIPv6, isIP: (h) => (isIPv4(h) ? 4 : isIPv6(h) ? 6 : 0) };

module.exports = { Buffer, crypto, net, sha1 };

// Android's own timeouts apply on the phone; an older WebView may not know this one.
if (!AbortSignal.timeout) AbortSignal.timeout = () => new AbortController().signal;
if (!Object.hasOwn) Object.hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
