// Armazenamento das contas. Três opções, na ordem:
//  1) Upstash Redis (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN): banco online permanente (recomendado)
//  2) Arquivo (DATA_FILE): só permanente se o servidor tiver disco persistente; no Render gratuito é apagado ao reiniciar
//  3) Memória: só para testes
const fs = require('fs');
const path = require('path');

class MemoryStore {
  constructor() { this.m = new Map(); this.persistent = false; this.kind = 'memoria'; }
  async get(k) { return this.m.has(k) ? JSON.parse(this.m.get(k)) : null; }
  async set(k, v) { this.m.set(k, JSON.stringify(v)); }
  async setNX(k, v) { if (this.m.has(k)) return false; this.m.set(k, JSON.stringify(v)); return true; }
  async del(k) { this.m.delete(k); }
  dump() { return [...this.m.values()].join('\n'); }
}

class FileStore extends MemoryStore {
  constructor(file) {
    super(); this.file = file; this.kind = 'arquivo'; this.t = null;
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); for (const k of Object.keys(j)) this.m.set(k, j[k]); } catch (e) { /* arquivo novo */ }
  }
  async set(k, v) { await super.set(k, v); this._flush(); }
  async setNX(k, v) { const ok = await super.setNX(k, v); if (ok) this._flush(); return ok; }
  async del(k) { await super.del(k); this._flush(); }
  _flush() {
    if (this.t) return;
    this.t = setTimeout(() => { this.t = null; this.flushNow(); }, 400);
    if (this.t.unref) this.t.unref();
  }
  flushNow() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.m)));
      fs.renameSync(tmp, this.file);
    } catch (e) { console.error('store: falha ao gravar', e.message); }
  }
}

class UpstashStore {
  constructor(url, token) { this.url = url.replace(/\/$/, ''); this.token = token; this.persistent = true; this.kind = 'upstash'; }
  async cmd(args) {
    const r = await fetch(this.url, { method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    const j = await r.json();
    if (j.error) throw new Error('upstash: ' + j.error);
    return j.result;
  }
  async get(k) { const r = await this.cmd(['GET', k]); return r == null ? null : JSON.parse(r); }
  async set(k, v) { await this.cmd(['SET', k, JSON.stringify(v)]); }
  async setNX(k, v) { return (await this.cmd(['SET', k, JSON.stringify(v), 'NX'])) === 'OK'; }
  async del(k) { await this.cmd(['DEL', k]); }
}

function createStore(env = process.env) {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) return new UpstashStore(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN);
  return new FileStore(env.DATA_FILE || path.join(__dirname, 'data', 'fireguys-data.json'));
}

module.exports = { MemoryStore, FileStore, UpstashStore, createStore };
