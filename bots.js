// Bots controlados pelo servidor: todos os jogadores veem a mesma partida.
// Lógica pura (sem rede): o servidor chama tick() e envia as mensagens geradas.
const LIMIT = 114;          // limite da ilha (igual ao cliente)
const BOT_HP = 200;

class BotSim {
  constructor(bots, rng = Math.random) {
    this.rng = rng;
    this.bots = bots.map(b => ({
      token: b.token, name: b.name, x: b.x, z: b.z, a: 0, hp: BOT_HP,
      alive: true, cd: 0.5 + rng(), wp: null, sk: b.sk | 0, w: 0,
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
  // humans: [{token,x,z,alive}]; send(msg) é chamado para cada evento (tiro, acerto, morte)
  tick(dt, humans, send) {
    const events = [];
    for (const b of this.bots) {
      if (!b.alive) continue;
      // alvo mais próximo vivo (jogador real ou outro bot)
      let best = null, bd = 70;
      const cands = humans.filter(h => h.alive).concat(this.bots.filter(o => o.alive && o !== b).map(o => ({ token: o.token, x: o.x, z: o.z, alive: true, bot: true })));
      for (const h of cands) {
        const d = Math.hypot(h.x - b.x, h.z - b.z);
        if (d < bd) { bd = d; best = h; }
      }
      let tx, tz, speed = 4.5;
      if (best && bd < 60) {
        tx = best.x; tz = best.z;
        b.a = Math.atan2(tx - b.x, tz - b.z);
        if (bd < 6) speed = 0; // para perto do alvo e continua atirando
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
      // tiro
      b.cd -= dt;
      if (best && bd < 60 && b.cd <= 0) {
        b.cd = 0.9 + this.rng() * 0.4;
        const acc = Math.max(0.15, 0.75 - bd / 100);
        events.push({ t: 'shot', token: b.token, a: +b.a.toFixed(3), pit: 0, w: 0, x: +b.x.toFixed(2), y: 1.5, z: +b.z.toFixed(2) });
        if (this.rng() < acc) {
          events.push({ t: 'hit', from: b.token, target: best.token, dmg: 12 + Math.floor(this.rng() * 6), hs: false });
        }
      }
    }
    for (const e of events) send(e);
  }
  // estado de todos os bots (chamado a cada tick)
  states() {
    return this.bots.map(b => ({ t: 'state', token: b.token, x: +b.x.toFixed(2), z: +b.z.toFixed(2), a: +b.a.toFixed(3), pit: 0, e: 0, y: 0, onC: false, hp: Math.round(b.hp), w: 0, alive: b.alive, sk: b.sk }));
  }
}

module.exports = { BotSim, BOT_HP, LIMIT };
