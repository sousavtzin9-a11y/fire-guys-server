// Bots controlados pelo servidor: voam no tapete, caem, pegam arma, procuram kit quando estão fracos e lutam.
// Lógica pura (sem rede): o servidor chama tick() e envia as mensagens geradas.
const LIMIT = 114;          // limite da ilha (igual ao cliente)
const BOT_HP = 200;
const CARPET_S = 12;        // tempo mínimo no tapete (o cliente usa o mesmo número)
const DMG = [12, 14, 16, 22, 60]; // dano por arma: pistola, UMP, AK, espingarda, sniper
const LOW_HP = 60;          // abaixo disso o bot procura kit
const KIT_HEAL = 60;
const FALL_S = 1.6;         // duração da queda do pulo (o cliente mostra a mesma queda)
const JUMP_MIN = 2, JUMP_MAX = 10; // cada bot pula em um ponto diferente do trajeto

class BotSim {
  constructor(bots, rng = Math.random, carpet = null) {
    this.rng = rng;
    this.t = 0;
    this.carpet = carpet || { cs: { x: -100, z: 0 }, ce: { x: 100, z: 0 } };
    this.bots = bots.map(b => ({
      token: b.token, name: b.name, x: b.x, z: b.z, a: 0, hp: BOT_HP,
      alive: true, cd: 0.5 + rng(), wp: null, sk: b.sk | 0,
      w: -1,                                   // sem arma até pegar uma no chão
      jumpT: JUMP_MIN + rng() * (JUMP_MAX - JUMP_MIN), // ponto diferente do trajeto em que pula
      ox: (rng() * 2 - 1) * 3, falling: false, fallT: 0, y: 41.1,
      landed: false,
    }));
  }
  randomPoint() {
    return { x: (this.rng() * 2 - 1) * (LIMIT - 10), z: (this.rng() * 2 - 1) * (LIMIT - 10) };
  }
  has(token) { return this.bots.some(b => b.token === token); }
  alive() { return this.bots.filter(b => b.alive).length; }
  // devolve true quando o bot morre com este dano
  damage(token, dmg) {
    const b = this.bots.find(x => x.token === token);
    if (!b || !b.alive) return false;
    b.hp = Math.max(0, b.hp - Math.max(0, dmg));
    if (b.hp <= 0) { b.alive = false; return true; }
    return false;
  }
  // posição no trajeto do tapete no tempo t (reta de cs até ce em 12 s, igual ao cliente)
  // cada bot tem a sua faixa do tapete (ox), para não voarem um sobre o outro
  carpetPos(t, ox = 0) {
    const f = Math.min(1, t / CARPET_S), { cs, ce } = this.carpet;
    return { x: cs.x + (ce.x - cs.x) * f, z: cs.z + (ce.z - cs.z) * f + ox };
  }
  // item de loot não pego mais próximo do bot
  nearest(list, b) {
    let best = null, bd = Infinity;
    for (const it of list) {
      if (it.taken) continue;
      const d = Math.hypot(it.x - b.x, it.z - b.z);
      if (d < bd) { bd = d; best = it; }
    }
    return best;
  }
  // humans: [{token,x,z,alive,onC}]; loot: {w:[{id,x,z,k,taken}], k:[{id,x,z,taken}]}; send(msg) envia cada evento
  tick(dt, humans, send, loot = { w: [], k: [] }) {
    this.t += dt;
    const events = [];
    for (const b of this.bots) {
      if (!b.alive) continue;
      // no tapete: acompanha o trajeto; no pulo: cai com animação; só depois age
      if (!b.landed) {
        if (!b.falling && this.t < b.jumpT) {
          const p = this.carpetPos(this.t, b.ox); b.x = p.x; b.z = p.z; b.y = 41.1;
          continue;
        }
        if (!b.falling) { b.falling = true; b.fallT = 0; }
        b.fallT += dt;
        const k = Math.min(1, b.fallT / FALL_S);
        b.y = 41.1 * (1 - k);
        if (k < 1) continue;
        b.landed = true; b.y = 0;
      }
      // 1) fraco: procura kit; 2) sem arma: procura arma
      let goal = null, kind = null;
      if (b.hp < LOW_HP) { goal = this.nearest(loot.k, b); kind = 'k'; }
      if (!goal && b.w < 0) { goal = this.nearest(loot.w, b); kind = 'w'; }
      if (goal) {
        const dx = goal.x - b.x, dz = goal.z - b.z, d = Math.hypot(dx, dz);
        b.a = Math.atan2(dx, dz);
        if (d < 1.5) {
          goal.taken = true;
          events.push({ t: 'loot_gone', id: goal.id });
          if (kind === 'w') b.w = goal.k;
          else b.hp = Math.min(BOT_HP, b.hp + KIT_HEAL);
        } else {
          const step = Math.min(d, 5 * dt);
          b.x = Math.max(-LIMIT, Math.min(LIMIT, b.x + dx / d * step));
          b.z = Math.max(-LIMIT, Math.min(LIMIT, b.z + dz / d * step));
        }
        continue;
      }
      // 3) combate: alvo mais próximo vivo, em terra
      let best = null, bd = 70;
      const cands = humans.filter(h => h.alive && !h.onC)
        .concat(this.bots.filter(o => o.alive && o.landed && o !== b).map(o => ({ token: o.token, x: o.x, z: o.z, alive: true, bot: true })));
      for (const h of cands) {
        const d = Math.hypot(h.x - b.x, h.z - b.z);
        if (d < bd) { bd = d; best = h; }
      }
      let tx, tz, speed = 4.5;
      if (best && bd < 60) {
        tx = best.x; tz = best.z;
        b.a = Math.atan2(tx - b.x, tz - b.z);
        if (bd < 6) speed = 0;   // para perto do alvo e continua atirando
      } else {
        if (!b.wp || Math.hypot(b.wp.x - b.x, b.wp.z - b.z) < 2 || this.rng() < 0.002) b.wp = this.randomPoint();
        tx = b.wp.x; tz = b.wp.z;
        b.a = Math.atan2(tx - b.x, tz - b.z);
      }
      const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
      if (d > 0.01 && speed > 0) {
        const step = Math.min(d, speed * dt);
        b.x = Math.max(-LIMIT, Math.min(LIMIT, b.x + dx / d * step));
        b.z = Math.max(-LIMIT, Math.min(LIMIT, b.z + dz / d * step));
      }
      // tiro (só com arma)
      b.cd -= dt;
      if (b.w >= 0 && best && bd < 60 && b.cd <= 0) {
        b.cd = (b.w === 4 ? 1.6 : 0.9) + this.rng() * 0.4;
        const acc = Math.max(0.15, 0.75 - bd / 100);
        events.push({ t: 'shot', token: b.token, a: +b.a.toFixed(3), pit: 0, w: b.w, x: +b.x.toFixed(2), y: 1.5, z: +b.z.toFixed(2) });
        if (this.rng() < acc) {
          const dmg = DMG[b.w] + Math.floor(this.rng() * 4);
          events.push({ t: 'hit', from: b.token, target: best.token, dmg, hs: false });
          // bot atingido por outro bot: a vida é descontada no servidor e a morte é avisada
          if (best.bot && this.damage(best.token, dmg)) events.push({ t: 'kill', from: b.token, target: best.token });
        }
      }
    }
    for (const e of events) send(e);
  }
  // estado de todos os bots (chamado a cada tick)
  states() {
    return this.bots.map(b => ({
      t: 'state', token: b.token, x: +b.x.toFixed(2), z: +b.z.toFixed(2), a: +b.a.toFixed(3), pit: 0, e: 0,
      y: +b.y.toFixed(2), onC: !b.landed && !b.falling, hp: Math.round(b.hp), w: b.w, alive: b.alive, sk: b.sk,
    }));
  }
}

module.exports = { BotSim, BOT_HP, LIMIT, CARPET_S, DMG };
