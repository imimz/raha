'use strict';
// A single WireGuard handshake, used to find out whether an endpoint really
// answers (a TCP ping says nothing about a UDP service) and how fast.
const crypto = require('crypto');
const dgram = require('dgram');
const net = require('net');

const IV = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

/** Keyed BLAKE2s (Node's crypto has no keyed mode, which WireGuard's MAC1 needs). */
function blake2s(data, key = Buffer.alloc(0), outLen = 32) {
  const h = Uint32Array.from(IV);
  h[0] ^= 0x01010000 ^ (key.length << 8) ^ outLen;
  let input = Buffer.from(data);
  if (key.length) input = Buffer.concat([key, Buffer.alloc(64 - key.length), input]);
  const blocks = Math.max(1, Math.ceil(input.length / 64));
  const v = new Uint32Array(16);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let b = 0; b < blocks; b++) {
    const chunk = Buffer.alloc(64);
    input.copy(chunk, 0, b * 64, (b + 1) * 64);
    const last = b === blocks - 1;
    const m = new Uint32Array(16).map((_, i) => chunk.readUInt32LE(i * 4));
    v.set(h); v.set(IV, 8);
    v[12] ^= last ? input.length : (b + 1) * 64;
    if (last) v[14] = ~v[14];
    const g = (a, c, d, e, x, y) => {
      v[a] += v[c] + x; v[e] = rot(v[e] ^ v[a], 16);
      v[d] += v[e]; v[c] = rot(v[c] ^ v[d], 12);
      v[a] += v[c] + y; v[e] = rot(v[e] ^ v[a], 8);
      v[d] += v[e]; v[c] = rot(v[c] ^ v[d], 7);
    };
    for (const s of SIGMA) {
      g(0, 4, 8, 12, m[s[0]], m[s[1]]); g(1, 5, 9, 13, m[s[2]], m[s[3]]);
      g(2, 6, 10, 14, m[s[4]], m[s[5]]); g(3, 7, 11, 15, m[s[6]], m[s[7]]);
      g(0, 5, 10, 15, m[s[8]], m[s[9]]); g(1, 6, 11, 12, m[s[10]], m[s[11]]);
      g(2, 7, 8, 13, m[s[12]], m[s[13]]); g(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const out = Buffer.alloc(32);
  h.forEach((x, i) => out.writeUInt32LE(x, i * 4));
  return out.subarray(0, outLen);
}

const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const privKey = (raw) => crypto.createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: 'der', type: 'pkcs8' });
const pubKey = (raw) => crypto.createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
const pubOf = (priv) => crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);

function generateKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  return {
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('base64'),
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
  };
}

const hash = (...p) => blake2s(Buffer.concat(p));
const hmac = (k, d) => crypto.createHmac('blake2s256', k).update(d).digest();
function kdf(key, input, n) {
  const prk = hmac(key, input);
  const out = [hmac(prk, Buffer.from([1]))];
  while (out.length < n) out.push(hmac(prk, Buffer.concat([out.at(-1), Buffer.from([out.length + 1])])));
  return out;
}
function seal(key, plain, aad) {
  const c = crypto.createCipheriv('chacha20-poly1305', key, Buffer.alloc(12), { authTagLength: 16 });
  c.setAAD(aad, { plaintextLength: plain.length });
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

function initiation({ privateKey, peerKey, reserved }) {
  const stat = privKey(Buffer.from(privateKey, 'base64'));
  const peerRaw = Buffer.from(peerKey, 'base64');
  const peer = pubKey(peerRaw);
  const eph = crypto.generateKeyPairSync('x25519').privateKey;
  const ephPub = pubOf(eph);
  const index = crypto.randomBytes(4);

  let ck = hash(Buffer.from('Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s'));
  let h = hash(ck, Buffer.from('WireGuard v1 zx2c4 Jason@zx2c4.com'));
  h = hash(h, peerRaw);
  [ck] = kdf(ck, ephPub, 1);
  h = hash(h, ephPub);
  let k;
  [ck, k] = kdf(ck, crypto.diffieHellman({ privateKey: eph, publicKey: peer }), 2);
  const encStatic = seal(k, pubOf(stat), h);
  h = hash(h, encStatic);
  [ck, k] = kdf(ck, crypto.diffieHellman({ privateKey: stat, publicKey: peer }), 2);
  const ts = Buffer.alloc(12);
  const now = Date.now();
  ts.writeBigUInt64BE(0x400000000000000an + BigInt(Math.floor(now / 1000)), 0);
  ts.writeUInt32BE((now % 1000) * 1e6, 8);
  const encTs = seal(k, ts, h);

  const msg = Buffer.concat([Buffer.from([1, 0, 0, 0]), index, ephPub, encStatic, encTs]);
  const mac1 = blake2s(msg, hash(Buffer.from('mac1----'), peerRaw), 16);
  const packet = Buffer.concat([msg, mac1, Buffer.alloc(16)]);
  if (reserved) Buffer.from(reserved).copy(packet, 1);
  return { packet, index };
}

/** Resolves to the handshake time in ms, or null when the endpoint does not answer. */
function wgPing({ host, port, privateKey, peerKey, reserved, timeout = 2500 }) {
  return new Promise((resolve) => {
    let packet; let index;
    try { ({ packet, index } = initiation({ privateKey, peerKey, reserved })); } catch { resolve(null); return; }
    const sock = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    let start = 0;
    const done = (v) => { clearTimeout(timer); try { sock.close(); } catch { /* already closed */ } resolve(v); };
    const timer = setTimeout(done, timeout, null);
    sock.on('error', () => done(null));
    sock.on('message', (m) => {
      if (m[0] === 2 && m.length === 92 && m.subarray(8, 12).equals(index)) done(Math.max(1, Math.round(performance.now() - start)));
    });
    start = performance.now();
    sock.send(packet, Number(port), host, (err) => { if (err) done(null); });
  });
}

module.exports = { wgPing, generateKeys, blake2s };
