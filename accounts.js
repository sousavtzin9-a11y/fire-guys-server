// Contas do Fire Guys: cadastro, login, convidado, vínculo, sessões, salvamento na nuvem e recuperação de senha.
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const SESSION_DAYS = 90;
const RESET_MIN = 15;
const MAX_SAVE_BYTES = 300 * 1024;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const cleanName = (n) => String(n || '').replace(/[<>&"']/g, '').trim().slice(0, 12);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

class Accounts {
  constructor(store, mailer = async () => ({ ok: false }), opts = {}) {
    this.store = store; this.mailer = mailer;
    this.now = opts.now || (() => Date.now());
    this.hits = new Map();   // limite de tentativas: chave -> [horários]
    this.hooks = {};         // ganchos (ex.: o sistema de amigos indexa os nomes)
  }

  // ---------- limite de tentativas (login, recuperação) ----------
  limited(key, max = 8, windowMs = 15 * 60 * 1000) {
    const t = this.now(); const a = (this.hits.get(key) || []).filter(x => t - x < windowMs);
    this.hits.set(key, a);
    return a.length >= max;
  }
  hit(key) { const a = this.hits.get(key) || []; a.push(this.now()); this.hits.set(key, a); }

  // ---------- senha ----------
  async hashPw(pw, salt = crypto.randomBytes(16).toString('hex')) {
    const h = (await scrypt(pw, salt, 64)).toString('hex');
    return { salt, h };
  }
  async checkPw(acc, pw) {
    if (!acc || !acc.ph) return false;
    const { h } = await this.hashPw(pw, acc.salt);
    const a = Buffer.from(h, 'hex'), b = Buffer.from(acc.ph, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  checkEmail(e) { const m = String(e || '').trim().toLowerCase(); return m.length <= 254 && EMAIL_RE.test(m) ? m : null; }
  checkPass(p, email) { const s = String(p || ''); return s.length >= 8 && s.length <= 72 && s.toLowerCase() !== String(email || '').toLowerCase(); }

  // ---------- conta e ID público ----------
  async newPublicId(accId) {
    for (let i = 0; i < 50; i++) {
      const pid = String(10000000 + crypto.randomInt(0, 90000000));
      if (await this.store.setNX('pid:' + pid, accId)) return pid;
    }
    throw new Error('sem_id_livre');
  }
  async createAccount({ name, email = null, pw = null, guest, save }) {
    const id = crypto.randomBytes(12).toString('hex');
    const acc = { id, pid: await this.newPublicId(id), name: cleanName(name) || 'Jogador', email, guest: !!guest, created: this.now(), tv: 0, sv: 0, flags: 0, ph: null, salt: null };
    if (pw) { const { salt, h } = await this.hashPw(pw); acc.salt = salt; acc.ph = h; }
    acc.save = (save && this.validSave(save)) ? save : null;
    if (acc.save) acc.sv = 1;
    acc.savedAt = acc.save ? this.now() : 0;
    await this.store.set('acc:' + id, acc);
    return acc;
  }
  validSave(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
    try { return JSON.stringify(d).length <= MAX_SAVE_BYTES; } catch (e) { return false; }
  }

  // ---------- sessões ----------
  async newSession(acc) {
    const token = crypto.randomBytes(32).toString('base64url');
    await this.store.set('sess:' + sha(token), { acc: acc.id, tv: acc.tv, exp: this.now() + SESSION_DAYS * 86400000 });
    return token;
  }
  async auth(token) {
    if (!token) return null;
    const s = await this.store.get('sess:' + sha(token));
    if (!s || s.exp < this.now()) return null;
    const acc = await this.store.get('acc:' + s.acc);
    return acc && acc.tv === s.tv ? acc : null;
  }
  async logout(token) { if (token) await this.store.del('sess:' + sha(token)); return { ok: true }; }
  view(acc) { return { id: acc.pid, name: acc.name, guest: acc.guest, email: acc.email ? acc.email.replace(/^(.).*(@.*)$/, '$1***$2') : null }; }

  // ---------- cadastro, convidado, login ----------
  async register({ name, email, password, save }, ip = '') {
    const n = cleanName(name); if (n.length < 3) return { ok: false, err: 'nome_invalido' };
    const em = this.checkEmail(email); if (!em) return { ok: false, err: 'email_invalido' };
    if (!this.checkPass(password, em)) return { ok: false, err: 'senha_fraca' };
    if (this.limited('reg:' + ip, 10, 60 * 60 * 1000)) return { ok: false, err: 'muitas_tentativas' };
    this.hit('reg:' + ip);
    const acc = await this.createAccount({ name: n, email: em, pw: password, guest: false, save });
    if (!(await this.store.setNX('email:' + sha(em), acc.id))) {
      await this.store.del('acc:' + acc.id); await this.store.del('pid:' + acc.pid);
      return { ok: false, err: 'email_em_uso' };
    }
    if (this.hooks.created) await this.hooks.created(acc);
    return { ok: true, token: await this.newSession(acc), account: this.view(acc), save: acc.save ? { d: acc.save, v: acc.sv } : null };
  }
  async guest({ name, save }, ip = '') {
    if (this.limited('gst:' + ip, 20, 60 * 60 * 1000)) return { ok: false, err: 'muitas_tentativas' };
    this.hit('gst:' + ip);
    const acc = await this.createAccount({ name, guest: true, save });
    if (this.hooks.created) await this.hooks.created(acc);
    return { ok: true, token: await this.newSession(acc), account: this.view(acc), save: acc.save ? { d: acc.save, v: acc.sv } : null };
  }
  async login({ email, password }, ip = '') {
    const em = this.checkEmail(email);
    const keyE = 'login:' + (em || 'x'), keyI = 'loginip:' + ip;
    if (this.limited(keyE) || this.limited(keyI, 30)) return { ok: false, err: 'muitas_tentativas' };
    const id = em ? await this.store.get('email:' + sha(em)) : null;
    const acc = id ? await this.store.get('acc:' + id) : null;
    // a mesma conta de custo é feita mesmo sem conta, para não revelar se o e-mail existe pelo tempo de resposta
    const ok = acc ? await this.checkPw(acc, String(password || '')) : (await this.hashPw(String(password || ''), 'x'.repeat(32)), false);
    if (!ok) { this.hit(keyE); this.hit(keyI); return { ok: false, err: 'credenciais_invalidas' }; }
    this.hits.delete(keyE);
    return { ok: true, token: await this.newSession(acc), account: this.view(acc), save: acc.save ? { d: acc.save, v: acc.sv } : null };
  }

  // ---------- vincular conta de convidado (preserva todo o progresso) ----------
  async link(acc, { email, password, name }) {
    if (!acc.guest) return { ok: false, err: 'conta_ja_vinculada' };
    const em = this.checkEmail(email); if (!em) return { ok: false, err: 'email_invalido' };
    if (!this.checkPass(password, em)) return { ok: false, err: 'senha_fraca' };
    if (!(await this.store.setNX('email:' + sha(em), acc.id))) return { ok: false, err: 'email_em_uso' };
    const { salt, h } = await this.hashPw(password);
    const n = cleanName(name);
    Object.assign(acc, { email: em, ph: h, salt, guest: false }); if (n.length >= 3) acc.name = n;
    await this.store.set('acc:' + acc.id, acc);
    if (this.hooks.renamed) await this.hooks.renamed(acc);
    return { ok: true, account: this.view(acc) };
  }

  // ---------- salvamento na nuvem ----------
  getSave(acc) { return { ok: true, d: acc.save, v: acc.sv }; }
  // limites de plausibilidade (o jogo calcula a economia no aparelho; o servidor barra saltos impossíveis e perdas)
  sanitize(prev, next, dtSec) {
    const out = JSON.parse(JSON.stringify(next)); let adj = false;
    if (!prev) return { d: out, adj };
    const min = Math.max(0, dtSec) / 60;
    const growth = { coins: 30000 + 3000 * min, gems: 3000 + 100 * min, xp: 20000 + 2000 * min, kills: 300 + 30 * min, wins: 60 + 6 * min, lv: 30 + 3 * min };
    for (const k of Object.keys(growth)) {
      if (typeof prev[k] === 'number' && typeof out[k] === 'number') {
        const lim = prev[k] + growth[k];
        if (out[k] > lim) { out[k] = Math.floor(lim); adj = true; }
        if (k !== 'coins' && k !== 'gems' && out[k] < prev[k]) { out[k] = prev[k]; adj = true; }   // xp, abates e vitórias nunca diminuem
      }
    }
    // as posições das skins mudaram quando algumas foram removidas: a numeração antiga e a nova não se misturam
    if (prev.skv !== 2 && out.skv === 2) return { d: out, adj };              // primeira gravação já convertida: vale a nova
    if (prev.skv === 2 && out.skv !== 2) { out.own = prev.own; out.sk = prev.sk; out.skv = 2; adj = true; }  // aparelho antigo: não volta a numeração antiga
    for (const k of Object.keys(prev)) {   // o que já foi comprado nunca é perdido por uma gravação antiga
      if (/own/i.test(k) && Array.isArray(prev[k])) {
        const u = new Set([...(Array.isArray(out[k]) ? out[k] : []), ...prev[k]]);
        if (!Array.isArray(out[k]) || u.size !== out[k].length) adj = true;
        out[k] = [...u];
      }
    }
    return { d: out, adj };
  }
  async putSave(acc, { d, base }) {
    if (!this.validSave(d)) return { ok: false, err: 'save_invalido' };
    if (Number(base) !== acc.sv) return { ok: false, err: 'versao_conflito', server: { d: acc.save, v: acc.sv } };
    const t = this.now();
    const { d: clean, adj } = this.sanitize(acc.save, d, acc.savedAt ? (t - acc.savedAt) / 1000 : 1e9);
    acc.save = clean; acc.sv += 1; acc.savedAt = t; if (adj) acc.flags++;
    const nn = cleanName(clean.name), renamed = nn.length >= 3 && nn !== acc.name;   // o nome do jogo vale também para a busca de amigos
    if (renamed) acc.name = nn;
    await this.store.set('acc:' + acc.id, acc);
    if (renamed && this.hooks.renamed) await this.hooks.renamed(acc);
    return { ok: true, v: acc.sv, adjusted: adj, d: adj ? clean : undefined };
  }

  // ---------- recuperação de senha por e-mail ----------
  async forgot({ email }, ip = '') {
    const em = this.checkEmail(email);
    const generic = { ok: true };   // a resposta é sempre a mesma: não revela se o e-mail tem conta
    if (!em) return generic;
    if (this.limited('fg:' + em, 3, 60 * 60 * 1000) || this.limited('fgip:' + ip, 10, 60 * 60 * 1000)) return { ok: false, err: 'muitas_tentativas' };
    this.hit('fg:' + em); this.hit('fgip:' + ip);
    const id = await this.store.get('email:' + sha(em)); const acc = id ? await this.store.get('acc:' + id) : null;
    if (!acc) return generic;
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await this.store.set('rst:' + acc.id, { h: sha(code + acc.id), exp: this.now() + RESET_MIN * 60000, tries: 0 });
    const r = await this.mailer({ to: em, subject: 'Fire Guys: código para redefinir a senha', text: 'Seu código é ' + code + '. Ele vale por ' + RESET_MIN + ' minutos. Se não foi você, ignore este e-mail.' });
    if (!r.ok) return { ok: false, err: 'email_indisponivel' };
    return generic;
  }
  async reset({ email, code, password }, ip = '') {
    const em = this.checkEmail(email);
    if (!em || !this.checkPass(password, em)) return { ok: false, err: !em ? 'email_invalido' : 'senha_fraca' };
    if (this.limited('rs:' + em, 8) || this.limited('rsip:' + ip, 30)) return { ok: false, err: 'muitas_tentativas' };
    const id = await this.store.get('email:' + sha(em)); const acc = id ? await this.store.get('acc:' + id) : null;
    const r = acc ? await this.store.get('rst:' + acc.id) : null;
    if (!acc || !r || r.exp < this.now() || r.tries >= 5) { this.hit('rs:' + em); this.hit('rsip:' + ip); return { ok: false, err: 'codigo_invalido' }; }
    if (sha(String(code || '').trim() + acc.id) !== r.h) { r.tries++; await this.store.set('rst:' + acc.id, r); this.hit('rs:' + em); return { ok: false, err: 'codigo_invalido' }; }
    const { salt, h } = await this.hashPw(password);
    Object.assign(acc, { salt, ph: h }); acc.tv++;   // todas as sessões antigas deixam de valer
    await this.store.set('acc:' + acc.id, acc); await this.store.del('rst:' + acc.id);
    return { ok: true };
  }
}

module.exports = { Accounts, cleanName };
