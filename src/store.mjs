// The bot's whole state as one small JSON file, replaced atomically.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(dir) {
    this.file = dir ? path.join(dir, 'state.json') : null; // no dir: memory only (tests)
    this.data = {};
    this.timer = null;
    if (this.file) {
      fs.mkdirSync(dir, { recursive: true });
      try {
        this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      } catch (e) {
        // A file that exists but cannot be read is not thrown away: it may hold a channel's saved permissions.
        if (e.code !== 'ENOENT') throw new Error(`cannot read ${this.file}: ${e.message}`);
      }
    }
  }

  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 400);
  }

  flush() {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}
