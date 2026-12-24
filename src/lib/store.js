'use strict';
const fs = require('fs');
const path = require('path');

/** Small JSON store with atomic writes and a backup of the last good file. */
class Store {
  constructor(file, defaults) {
    this.file = file;
    const main = this.load(file);
    this.good = !!main;
    this.saved = '';
    // Never overwrite the only copy of someone's servers just because it could not be read.
    if (!main && fs.existsSync(file)) fs.copyFileSync(file, `${file}.damaged`);
    this.data = { ...structuredClone(defaults), ...(main || this.load(`${file}.bak`) || {}) };
  }

  load(file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch { return null; }
  }

  save() {
    const text = JSON.stringify(this.data, null, 1);
    if (text === this.saved) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    // Flushed to the disk before the rename, or a power cut can leave an empty file behind.
    fs.writeFileSync(tmp, text, { mode: 0o600, flush: true });
    if (this.good && fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
    fs.renameSync(tmp, this.file);
    this.good = true;
    this.saved = text;
  }
}

module.exports = { Store };
