'use strict';
// Takes files out of a zip; Linux has no program for it that is always there.
const zlib = require('zlib');

/** @returns {Map<string, Buffer>} the files whose name `want` accepts */
function unzip(buf, want = () => true, max = 200e6) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip file');
  const out = new Map();
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip file');
    const [method, packed, size, nameLen, extra, comment, local] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 24), buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32), buf.readUInt32LE(at + 42)];
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extra + comment;
    if (name.endsWith('/') || !want(name)) continue;
    if (size > max) throw new Error('too large');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const part = buf.subarray(start, start + packed);
    const data = method === 0 ? part : method === 8 ? zlib.inflateRawSync(part, { maxOutputLength: Math.max(size, 1) }) : null;
    if (data?.length !== size) throw new Error('damaged zip file');
    out.set(name, data);
  }
  return out;
}

module.exports = { unzip };
