// Matchmaking global: fila de busca, formação de partidas com jogadores reais e bots do servidor.
// Lógica pura: recebe o Rooms e funções de envio, por isso pode ser testada sem rede.
const { BotSim } = require('./bots');
const { buildIslandObstacles } = require('./island');
const { Duel2v2 } = require('./duel2v2');

const DUEL_SIZE = 4;          // 2v2: 2 jogadores por time
const DUEL_WAIT_MS = 10000;   // tempo para completar a partida 2v2 com bots

const MAX = 16;             // participantes por partida
const MIN_TOTAL = 2;        // mínimo para começar (reais + bots)
const WAIT_MS = 10000;      // tempo de espera por jogadores reais antes de completar com bots
const BOT_NAMES = ['Nova', 'Rex', 'Luna', 'Kai', 'Ayla', 'Drako', 'Mira', 'Vex', 'Orion', 'Sol', 'Nyx', 'Bruno', 'Iris', 'Ares', 'Zed', 'Taro'];

class Matchmaker {
  constructor(rooms, send, broadcastRoom, rng = Math.random) {
    this.rooms = rooms;
    this.send = send;               // send(player, msg)
    this.broadcastRoom = broadcastRoom; // broadcastRoom(roomId, msg)
    this.rng = rng;
    this.queue = [];                // [{token, t0}]
    this.q2 = [];                   // fila 2v2
    this.sims = new Map();          // roomId -> { sim, humans: Map(token->{x,z,alive}) }
    this.botSeq = 0;
  }
  enqueue(token, now = Date.now()) {
    const p = this.rooms.players.get(token);
    if (!p) return { ok: false, err: 'sem_jogador' };
    if (p.roomId) {
      // ainda marcado numa sala: só bloqueia se a partida está de fato rodando com alguém conectado
      const r = this.rooms.rooms.get(p.roomId);
      const sim = r && this.sims.get(p.roomId);
      const others = r ? [...r.players].filter(t => t !== token && this.rooms.players.get(t)?.connected) : [];
      const recent = sim && sim.humans.get(token) && (now - (sim.humans.get(token).seen || 0)) < 3000;
      if (r && recent && others.length) return { ok: false, err: 'ja_em_partida' };
      this.rooms.leave(token); // partida antiga parada: solta o jogador e deixa buscar de novo
    }
    if (this.queue.some(q => q.token === token)) return { ok: false, err: 'ja_na_fila' };
    this.queue.push({ token, t0: now });
    return { ok: true };
  }
  dequeue(token) {
    const i = this.queue.findIndex(q => q.token === token);
    if (i >= 0) this.queue.splice(i, 1);
    return i >= 0;
  }
  inQueue(token) { return this.queue.some(q => q.token === token); }

  tick(now = Date.now()) {
    this.tickDuel(now);
    // remove da fila quem saiu ou já entrou numa sala
    this.queue = this.queue.filter(q => {
      const p = this.rooms.players.get(q.token);
      return p && p.connected && !p.roomId;
    });
    // limpa partidas que acabaram (sala removida)
    for (const id of [...this.sims.keys()]) if (!this.rooms.rooms.has(id)) this.sims.delete(id);
    if (!this.queue.length) return;
    const waited = now - this.queue[0].t0;
    if (this.queue.length < MAX && waited < WAIT_MS) {
      for (const q of this.queue) this.send(this.rooms.players.get(q.token), {
        t: 'queue', count: this.queue.length, waited: Math.floor(waited / 1000),
        bots: Math.max(0, MAX - this.queue.length),
      });
      return;
    }
    const take = this.queue.splice(0, MAX);
    this.startMatch(take);
    // quem ficou na fila continua procurando
  }

  // roomId: sala que já existe (criada manualmente); sem roomId, cria uma sala nova para a busca
  startMatch(entries, roomId = null) {
    const id = roomId || this.rooms.createRoom('solo');
    const r = this.rooms.rooms.get(id);
    if (!roomId) for (const e of entries) this.rooms.join(e.token, id);
    const real = entries.map(e => this.rooms.players.get(e.token));
    const botCount = Math.max(0, MAX - real.length);
    const bots = [];
    for (let i = 0; i < botCount; i++) {
      this.botSeq++;
      bots.push({ token: 'bot' + this.botSeq, name: BOT_NAMES[i % BOT_NAMES.length], sk: Math.floor(this.rng() * 4) });
    }
    const lim = 100;
    const pts = bots.map(b => ({ ...b, x: (this.rng() * 2 - 1) * lim, z: (this.rng() * 2 - 1) * lim }));
    const z0 = (this.rng() * 2 - 1) * 50, z1 = (this.rng() * 2 - 1) * 50;
    const carpet = { cs: { x: -100, z: z0 }, ce: { x: 100, z: z1 } };
    const sim = new BotSim(pts, this.rng, carpet, buildIslandObstacles());
    // armas e kits do mapa: o servidor é a fonte da verdade, todos veem os mesmos itens
    const loot = { w: [], k: [] };
    for (let i = 0; i < 40; i++) loot.w.push({ id: 'w' + i, x: (this.rng() * 2 - 1) * lim, z: (this.rng() * 2 - 1) * lim, k: Math.floor(this.rng() * 5), taken: false });
    for (let i = 0; i < 30; i++) loot.k.push({ id: 'k' + i, x: (this.rng() * 2 - 1) * lim, z: (this.rng() * 2 - 1) * lim, taken: false });
    const humans = new Map();
    for (const p of real) humans.set(p.token, { token: p.token, x: (this.rng() * 2 - 1) * lim, z: (this.rng() * 2 - 1) * lim, alive: true });
    this.sims.set(id, { sim, humans, loot, carpet });
    r.started = true;
    r.bots = bots.length;
    const roster = [
      ...real.map(p => ({ token: p.token, name: p.name, connected: true, bot: false })),
      // faixa de cada bot no avião: a mesma que o servidor usa (lox = lateral, lal = à frente/atrás)
      ...bots.map((b, i) => ({ token: b.token, name: '🤖 ' + b.name, connected: true, bot: true, lox: ((i % 4) - 1.5) * 1.6, lal: (Math.floor(i / 4) % 4 - 1.5) * 2.2 })),
    ];
    const lootOut = { w: loot.w.map(i => ({ id: i.id, x: +i.x.toFixed(2), z: +i.z.toFixed(2), k: i.k })), k: loot.k.map(i => ({ id: i.id, x: +i.x.toFixed(2), z: +i.z.toFixed(2) })) };
    for (const p of real) this.send(p, { t: 'start', room: id, roster, loot: lootOut, carpet });
    return id;
  }

  onState(token, roomId, x, z, alive, onC) {
    const s = this.sims.get(roomId);
    if (!s) return;
    const h = s.humans.get(token);
    if (h) { h.x = x; h.z = z; h.alive = alive !== false; h.onC = !!onC; h.seen = Date.now(); }
  }

  // um tiro/acerto de jogador contra um bot: aplica o dano no servidor e avisa a morte
  onHit(roomId, fromToken, targetToken, dmg) {
    const s = this.sims.get(roomId);
    if (!s || !s.sim.has(targetToken)) return false;
    const died = s.sim.damage(targetToken, dmg);
    if (died) { if (s.duel) s.duel.kill(fromToken, targetToken); else this.broadcastRoom(roomId, { t: 'kill', from: fromToken, target: targetToken }); }
    return died;
  }

  // barricada de um jogador: os bots passam a respeitá-la
  onWall(roomId, x, z, hw, hd) {
    const s = this.sims.get(roomId);
    if (!s) return;
    s.sim.addWall(Number(x) || 0, Number(z) || 0, Math.max(0.3, Math.min(4, Number(hw) || 1)), Math.max(0.3, Math.min(4, Number(hd) || 0.3)));
  }

  // jogador pegou um item: o primeiro a pegar leva, os outros recebem que o item sumiu
  onPick(roomId, id) {
    const s = this.sims.get(roomId);
    if (!s) return false;
    const it = s.loot.w.find(i => i.id === id) || s.loot.k.find(i => i.id === id);
    if (!it || it.taken) return false;
    it.taken = true;
    this.broadcastRoom(roomId, { t: 'loot_gone', id });
    return true;
  }

  // avança a simulação dos bots (chamado a cada 100 ms)
  tickBots(dt) {
    for (const [id, s] of [...this.sims]) {
      // sem jogadores reais na sala: encerra a partida e os bots param de rodar
      const alive = [...this.rooms.rooms.get(id)?.players || []].some(t => this.rooms.players.get(t)?.connected);
      if (!alive) { this.sims.delete(id); if (this.rooms.rooms.has(id)) this.rooms.rooms.delete(id); continue; }
      const humans = [...s.humans.values()];
      // jogadores reais que saíram não aparecem mais como alvo
      for (const [tok, h] of s.humans) {
        const p = this.rooms.players.get(tok);
        if (!p || p.roomId !== id) s.humans.delete(tok);
      }
      if (s.duel) { s.duel.tick(dt); s.sim.frozen = s.duel.phase !== 'fight'; }
      s.sim.tick(dt, [...s.humans.values()], msg => {
        if (s.duel && msg.t === 'kill') s.duel.kill(msg.from, msg.target); else this.broadcastRoom(id, msg);
      }, s.loot);
      // uma única mensagem com o estado de todos os bots (antes eram 16 mensagens por tick)
      this.broadcastRoom(id, { t: 'states', list: s.sim.states() });
    }
  }

  // ---------- 2v2 ----------
  enqueue2(token, now = Date.now()) {
    const p = this.rooms.players.get(token);
    if (!p) return { ok: false, err: 'sem_jogador' };
    if (p.roomId) return { ok: false, err: 'ja_em_partida' };
    if (this.q2.some(q => q.token === token) || this.queue.some(q => q.token === token)) return { ok: false, err: 'ja_na_fila' };
    this.q2.push({ token, t0: now });
    return { ok: true };
  }
  dequeue2(token) {
    const i = this.q2.findIndex(q => q.token === token);
    if (i >= 0) this.q2.splice(i, 1);
    return i >= 0;
  }
  tickDuel(now = Date.now()) {
    this.q2 = this.q2.filter(q => { const p = this.rooms.players.get(q.token); return p && p.connected && !p.roomId; });
    if (!this.q2.length) return;
    const waited = now - this.q2[0].t0;
    if (this.q2.length < DUEL_SIZE && waited < DUEL_WAIT_MS) return;
    this.startDuel(this.q2.splice(0, DUEL_SIZE));
  }
  spawnOf(team, rng = this.rng) { return { x: team === 0 ? -100 : 100, z: (rng() * 2 - 1) * 30 }; }
  startDuel(entries) {
    const id = this.rooms.createRoom('solo');
    const r = this.rooms.rooms.get(id);
    r.duel = true;
    for (const e of entries) this.rooms.join(e.token, id);
    const humans = entries.map(e => this.rooms.players.get(e.token));
    const nBots = DUEL_SIZE - humans.length;
    const players = [
      ...humans.map(p => ({ token: p.token, name: p.name, bot: false })),
    ];
    for (let i = 0; i < nBots; i++) { this.botSeq++; players.push({ token: 'bot' + this.botSeq, name: BOT_NAMES[i % BOT_NAMES.length], bot: true }); }
    players.forEach((p, i) => { p.team = i % 2; });            // 2 contra 2
    const teams = new Map(players.map(p => [p.token, p.team]));
    const botPts = players.filter(p => p.bot).map((p, i) => ({ token: p.token, name: p.name, sk: Math.floor(this.rng() * 4), ...this.spawnOf(p.team) }));
    const sim = new BotSim(botPts, this.rng, null, buildIslandObstacles());
    sim.teams = teams;
    sim.zoneFn = () => Infinity;   // 2v2 não tem zona que encolhe
    const humanPos = new Map(players.filter(p => !p.bot).map(p => [p.token, { token: p.token, ...this.spawnOf(p.team), alive: true }]));
    this.sims.set(id, { sim, humans: humanPos, loot: { w: [], k: [] }, carpet: null, duel: null, teams });
    const game = new Duel2v2(players.map(p => ({ token: p.token, team: p.team, name: p.name, bot: p.bot })), ev => this.onDuelEvent(id, ev));
    this.sims.get(id).duel = game;
    r.started = true;
    r.bots = nBots;
    const roster = players.map(p => ({ token: p.token, name: p.bot ? '🤖 ' + p.name : p.name, connected: true, bot: p.bot, team: p.team }));
    const spawn = { 0: { x: -100, z: 0 }, 1: { x: 100, z: 0 } };
    for (const p of humans) this.send(p, { t: 'start', room: id, mode: '2v2', roster, team: teams.get(p.token), spawn });
    return id;
  }
  // a cada round a partida volta a posicionar bots e jogadores nos seus lados
  resetRound(id) {
    const s = this.sims.get(id);
    if (!s) return;
    for (const b of s.sim.bots) {
      const sp = this.spawnOf(s.teams.get(b.token));
      Object.assign(b, { x: sp.x, z: sp.z, hp: 200, alive: true, y: 0, landed: true, falling: false, cd: 1, wp: null });
    }
    for (const [tok, h] of s.humans) { const sp = this.spawnOf(s.teams.get(tok)); Object.assign(h, { x: sp.x, z: sp.z, alive: true }); }
  }
  onDuelEvent(id, ev) {
    if (ev.t === 'round') this.resetRound(id);
    this.broadcastRoom(id, ev);
  }
  onDuelReady(roomId, token) {
    const s = this.sims.get(roomId);
    return !!(s && s.duel && s.duel.ready(token));
  }
  // abate de um jogador humano (a própria vítima avisa, como no 4v4)
  onDuelKill(roomId, from, target) {
    const s = this.sims.get(roomId);
    return !!(s && s.duel && s.duel.kill(from, target));
  }

}

module.exports = { Matchmaker, MAX, MIN_TOTAL, WAIT_MS };
