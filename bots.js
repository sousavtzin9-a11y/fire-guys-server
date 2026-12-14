// Bots controlados pelo servidor: voam no tapete, pulam, caem, pegam arma, buscam kit e lutam.
// Respeitam casas, árvores, caixas e barricadas: não atravessam e não atiram através delas.
const LIMIT = 114;
const BOT_HP = 200;
const CARPET_S = 12;
const DMG = [12, 14, 16, 22, 60];   // pistola, UMP, AK, espingarda, sniper
const LOW_HP = 60;
const KIT_HEAL = 60;
const FALL_S = 1.6;
const JUMP_MIN = 2, JUMP_MAX = 10;
const BOT_R = 0.7;                  // raio do corpo do bot (distância mínima até uma parede)
const WALL_LIFE = 25;               // barricadas somem após 25 s (igual ao cliente)

const CELL = 10;
// índice espacial: cada obstáculo fica nas células que ele ocupa; a consulta só olha as células perto do ponto
function buildGrid(obs) {
  const g = new Map();
  const put = (k, o) => { let a = g.get(k); if (!a) g.set(k, a = []); a.push(o); };
  for (const o of obs) {
    const x0 = o.hw ? o.x - o.hw : o.x - o.r, x1 = o.hw ? o.x + o.hw : o.x + o.r;
    const z0 = o.hw ? o.z - o.hd : o.z - o.r, z1 = o.hw ? o.z + o.hd : o.z + o.r;
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) put(cx + ',' + cz, o);
  }
  return g;
}
// o obstáculo bloqueia o ponto (x,z) com folga r?
function hitsObs(o, x, z, r) {
  return o.hw ? (Math.abs(x - o.x) < o.hw + r && Math.abs(z - o.z) < o.hd + r) : (Math.hypot(x - o.x, z - o.z) < o.r + r);
}

class BotSim {
  constructor(bots, rng = Math.random, carpet = null, obstacles = []) {
    this.rng = rng;
    this.t = 0;
    this.carpet = carpet || { cs: { x: -100, z: 0 }, ce: { x: 100, z: 0 } };
    this.obs = obstacles.slice();   // mapa da ilha (depois entram as barricadas)
    this._grid = null;
    this.walls = [];                // {obj, until}
    this.teams = null;              // partida 2v2: token -> time (ninguém acerta o próprio time)
    this.frozen = false;            // preso na área de nascimento (compra e 8 s)
    this.zoneFn = (t) => Math.max(8, 180 - Math.max(0, t - 14) * 1.2);   // mesmo encolhimento do jogo
    this.bots = bots.map((b, i) => ({
      token: b.token, name: b.name, x: b.x, z: b.z, a: 0, hp: BOT_HP,
      alive: true, cd: 0.5 + rng(), wp: null, sk: b.sk | 0,
      w: -1,
      jumpT: JUMP_MIN + rng() * (JUMP_MAX - JUMP_MIN),
      // faixa no tapete: lateral (ox) e à frente/atrás (al), em grade de 4 colunas
      ox: ((i % 4) - 1.5) * 1.6, al: (Math.floor(i / 4) % 4 - 1.5) * 2.2, falling: false, fallT: 0, y: 41.1,
      landed: false,
    }));
  }
  // obstáculos perto de (x,z): só os que estão nas células da área
  near(x, z, r) {
    if (!this._grid) this._grid = buildGrid(this.obs);
    const out = new Set();
    for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++)
      for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) {
        const a = this._grid.get(cx + ',' + cz); if (a) for (const o of a) out.add(o);
      }
    return out;
  }
  blocked(x, z, r = BOT_R) { for (const o of this.near(x, z, r)) if (hitsObs(o, x, z, r)) return true; return false; }
  // linha de tiro livre entre dois pontos?
  clearLine(ax, az, bx, bz) {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.ceil(d / 0.75));
    for (let i = 1; i < n; i++) {
      const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      if (this.blocked(x, z, 0)) return false;
    }
    return true;
  }
  // ponto livre (fora das paredes) perto de (x,z)
  freeNear(x, z) {
    if (!this.blocked(x, z)) return { x, z };
    for (let r = 1; r < 30; r += 1) for (let k = 0; k < 12; k++) {
      const a = k / 12 * Math.PI * 2, nx = x + Math.cos(a) * r, nz = z + Math.sin(a) * r;
      if (Math.abs(nx) < LIMIT && Math.abs(nz) < LIMIT && !this.blocked(nx, nz)) return { x: nx, z: nz };
    }
    return { x, z };
  }
  randomPoint() {
    for (let i = 0; i < 25; i++) {
      const p = { x: (this.rng() * 2 - 1) * (LIMIT - 10), z: (this.rng() * 2 - 1) * (LIMIT - 10) };
      if (!this.blocked(p.x, p.z, 2)) return p;
    }
    return { x: 0, z: 0 };
  }
  // barricada criada por um jogador: vira obstáculo por WALL_LIFE segundos
  addWall(x, z, hw, hd) {
    const obj = { x, z, hw, hd, h: 3, wall: true };
    this.obs.push(obj);
    this._grid = null;
    this.walls.push({ obj, until: this.t + WALL_LIFE });
  }
  expireWalls() {
    for (let i = this.walls.length - 1; i >= 0; i--) {
      if (this.t >= this.walls[i].until) {
        const idx = this.obs.indexOf(this.walls[i].obj);
        if (idx >= 0) { this.obs.splice(idx, 1); this._grid = null; }
        this.walls.splice(i, 1);
      }
    }
  }
  has(token) { return this.bots.some(b => b.token === token); }
  alive() { return this.bots.filter(b => b.alive).length; }
  damage(token, dmg) {
    const b = this.bots.find(x => x.token === token);
    if (!b || !b.alive) return false;
    b.hp = Math.max(0, b.hp - Math.max(0, dmg));
    if (b.hp <= 0) { b.alive = false; return true; }
    return false;
  }
  nearest(list, b) {
    let best = null, bd = Infinity;
    for (const it of list) {
      if (it.taken) continue;
      const d = Math.hypot(it.x - b.x, it.z - b.z);
      if (d < bd) { bd = d; best = it; }
    }
    return best;
  }
  // anda até (tx,tz) sem atravessar paredes; deslizando pela parede quando possível
  stepTo(b, tx, tz, speed, dt) {
    const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
    if (d < 0.01) return;
    const step = Math.min(d, speed * dt), base = Math.atan2(dx, dz);
    // tenta o caminho direto e depois desvios cada vez maiores (contorna casas, árvores e caixas)
    for (const off of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.1, -2.1, 2.6, -2.6, Math.PI]) {
      const a = base + off, nx = b.x + Math.sin(a) * step, nz = b.z + Math.cos(a) * step;
      if (!this.blocked(nx, nz)) { b.x = nx; b.z = nz; b.stuck = 0; return; }
    }
    // nenhum caminho livre: depois de um tempo parado, escolhe outro destino
    b.stuck = (b.stuck || 0) + dt;
    if (b.stuck > 1.2) { b.wp = null; b.stuck = 0; b.strafeT = 0; }
  }
  // humans: [{token,x,z,alive,onC}]; loot: {w:[{id,x,z,k,taken}], k:[{id,x,z,taken}]}; send(msg) envia cada evento
  tick(dt, humans, send, loot = { w: [], k: [] }) {
    this.t += dt;
    this.expireWalls();
    if (this.frozen) return;   // compra e área presa: os bots não se mexem nem atiram
    const events = [];
    for (const b of this.bots) {
      if (!b.alive) continue;
      // no tapete: acompanha o trajeto; no pulo: cai com animação; só depois age
      if (!b.landed) {
        if (!b.falling && this.t < b.jumpT) {
          const p = this.carpetPos(this.t, b.ox, b.al); b.x = p.x; b.z = p.z; b.y = 41.1;
          continue;
        }
        if (!b.falling) { b.falling = true; b.fallT = 0; const f = this.freeNear(b.x, b.z); b.x = f.x; b.z = f.z; }
        b.fallT += dt;
        const k = Math.min(1, b.fallT / FALL_S);
        b.y = 41.1 * (1 - k);
        if (k < 1) continue;
        b.landed = true; b.y = 0;
      }
      // 1) fraco: kit; 2) sem arma: arma no chão
      let goal = null, kind = null;
      if (b.hp < LOW_HP) { goal = this.nearest(loot.k, b); kind = 'k'; }
      if (!goal && b.w < 0) { goal = this.nearest(loot.w, b); kind = 'w'; }
      if (goal) {
        const dx = goal.x - b.x, dz = goal.z - b.z, d = Math.hypot(dx, dz);
        b.a = Math.atan2(dx, dz);
        if (d < 1.5) {
          goal.taken = true;
          events.push({ t: 'loot_gone', id: goal.id });
          if (kind === 'w') b.w = goal.k; else b.hp = Math.min(BOT_HP, b.hp + KIT_HEAL);
        } else this.stepTo(b, goal.x, goal.z, 5, dt);
        continue;
      }
      // zona: fora dela (ou na borda) o bot vai para o centro; fora da zona ele perde vida
      const R = this.zoneFn(this.t), dist = Math.hypot(b.x, b.z);
      if (dist > R - 12) {
        this.stepTo(b, 0, 0, 6, dt);
        if (dist > R && this.damage(b.token, 4 * dt)) events.push({ t: 'kill', from: '', target: b.token });
        b.cd = Math.max(b.cd, 0.3);
        continue;
      }
      // 3) combate: escolhe o alvo (perto, com linha de tiro livre, e fraco de preferência)
      const enemy = h => !this.teams || this.teams.get(h.token) !== this.teams.get(b.token);
      const pool = humans.filter(h => h.alive && !h.onC && enemy(h))
        .concat(this.bots.filter(o => o.alive && o.landed && o !== b && enemy(o)).map(o => ({ token: o.token, x: o.x, z: o.z, alive: true, bot: true, hp: o.hp })));
      let best = null, bs = Infinity, bd = 70, seen = false;
      for (const h of pool) {
        const d = Math.hypot(h.x - b.x, h.z - b.z);
        if (d >= 70) continue;
        const clear = d < 60 && this.clearLine(b.x, b.z, h.x, h.z);
        const score = d + (clear ? 0 : 14) + (h.hp !== undefined ? h.hp * 0.05 : 0) + (b.target === h.token ? -4 : 0);
        if (score < bs) { bs = score; best = h; bd = d; seen = clear; }
      }
      if (best) {
        if (b.target !== best.token) { b.target = best.token; b.reactT = 0.35 + this.rng() * 0.3; } // tempo de reação
        b.reactT = Math.max(0, (b.reactT || 0) - dt);
        b.a = Math.atan2(best.x - b.x, best.z - b.z);
        if (b.hp < 40 && bd < 25) {
          // pouca vida e inimigo perto: recua
          this.stepTo(b, b.x - (best.x - b.x), b.z - (best.z - b.z), 4.5, dt);
        } else if (seen && bd < 32) {
          // atira enquanto se mexe de lado, trocando de direção de vez em quando
          if (!b.strafeT || b.strafeT <= 0) { b.strafeDir = this.rng() < 0.5 ? 1 : -1; b.strafeT = 0.8 + this.rng() * 1.2; }
          b.strafeT -= dt;
          const px = -(best.z - b.z) / (bd || 1), pz = (best.x - b.x) / (bd || 1);
          this.stepTo(b, b.x + px * b.strafeDir * 4, b.z + pz * b.strafeDir * 4, 3.5, dt);
        } else if (bd >= 6) {
          // sem linha de tiro: aproxima
          this.stepTo(b, best.x, best.z, 4.5, dt);
        }
      } else {
        if (!b.wp || Math.hypot(b.wp.x - b.x, b.wp.z - b.z) < 2 || this.rng() < 0.002) b.wp = this.randomPoint();
        b.a = Math.atan2(b.wp.x - b.x, b.wp.z - b.z);
        this.stepTo(b, b.wp.x, b.wp.z, 4.5, dt);
      }
      // tiro: só com arma, linha livre e depois do tempo de reação
      b.cd -= dt;
      const muzzleFree = !this.blocked(b.x + Math.sin(b.a) * 1.0, b.z + Math.cos(b.a) * 1.0, 0.2);
      if (b.w >= 0 && best && seen && muzzleFree && bd < 60 && b.cd <= 0 && (b.reactT || 0) <= 0) {
        b.cd = (b.w === 4 ? 1.6 : 0.9) + this.rng() * 0.4;
        const acc = Math.max(0.15, 0.75 - bd / 100);
        events.push({ t: 'shot', token: b.token, a: +b.a.toFixed(3), pit: 0, w: b.w, x: +b.x.toFixed(2), y: 1.5, z: +b.z.toFixed(2) });
        if (this.rng() < acc) {
          const dmg = DMG[b.w] + Math.floor(this.rng() * 4);
          events.push({ t: 'hit', from: b.token, target: best.token, dmg, hs: false });
          if (best.bot && this.damage(best.token, dmg)) events.push({ t: 'kill', from: b.token, target: best.token });
        }
      }
    }
    for (const e of events) send(e);
  }
  carpetPos(t, ox = 0, al = 0) {
    const f = Math.min(1, t / CARPET_S), { cs, ce } = this.carpet;
    const L = Math.hypot(ce.x - cs.x, ce.z - cs.z) || 1, ux = (ce.x - cs.x) / L, uz = (ce.z - cs.z) / L;
    const px = -uz, pz = ux; // perpendicular ao trajeto
    return { x: cs.x + (ce.x - cs.x) * f + px * ox + ux * al, z: cs.z + (ce.z - cs.z) * f + pz * ox + uz * al };
  }
  states() {
    return this.bots.map(b => ({
      t: 'state', token: b.token, x: +b.x.toFixed(2), z: +b.z.toFixed(2), a: +b.a.toFixed(3), pit: 0, e: 0,
      y: +b.y.toFixed(2), onC: !b.landed && !b.falling, hp: Math.round(b.hp), w: b.w, alive: b.alive, sk: b.sk,
    }));
  }
}

module.exports = { BotSim, BOT_HP, LIMIT, CARPET_S, DMG };
