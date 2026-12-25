// Matchmaking global: fila de busca, formação de partidas com jogadores reais e bots do servidor.
// Lógica pura: recebe o Rooms e funções de envio, por isso pode ser testada sem rede.
const { BotSim } = require('./bots');
const { buildIslandObstacles } = require('./island');
const CIDADE_OBS = require('./map_cidade');
const EXTRA = { cidade: CIDADE_OBS, base: require('./map_base') };
const mapObstacles = (map) => (EXTRA[map] ? EXTRA[map].map(o => Object.assign({}, o)) : buildIslandObstacles());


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
  // ponto sorteado que não cai dentro de prédio, caixa, árvore ou pedra
  freeSpot(sim, lim, lz = lim) {
    for (let i = 0; i < 60; i++) {
      const x = (this.rng() * 2 - 1) * lim, z = (this.rng() * 2 - 1) * lz;
      if (!sim.blocked(x, z, 1)) return { x, z };
    }
    return { x: 0, z: 0 };
  }

  startMatch(entries, roomId = null) {
    const id = roomId || this.rooms.createRoom('solo');
    const r = this.rooms.rooms.get(id);
    if (!roomId) for (const e of entries) this.rooms.join(e.token, id);
    const real = entries.map(e => this.rooms.players.get(e.token));
    // sala personalizada: nunca tem bots (só jogadores reais). Salas de sempre completam até o máximo.
    const botCount = r && r.custom ? 0 : Math.max(0, MAX - real.length);
    const bots = [];
    for (let i = 0; i < botCount; i++) {
      this.botSeq++;
      bots.push({ token: 'bot' + this.botSeq, name: BOT_NAMES[i % BOT_NAMES.length], sk: Math.floor(this.rng() * 4) });
    }
    const lim = 100;
    // sala personalizada: o mapa da sala. Busca rápida (Jogar): sorteia 50% Ilha e 50% Cidade Nova. Sala normal: Ilha.
    const mapId = r && r.custom ? r.map : (roomId && !(r && r.duo) ? 'ilha' : ['ilha', 'cidade', 'base'][Math.floor(this.rng() * 3)]);
    const bx = EXTRA[mapId] ? EXTRA[mapId].BOUNDS.x : lim, bz = EXTRA[mapId] ? EXTRA[mapId].BOUNDS.z : lim;
    const pts = bots.map(b => ({ ...b, x: (this.rng() * 2 - 1) * bx, z: (this.rng() * 2 - 1) * bz }));
    const z0 = (this.rng() * 2 - 1) * 50, z1 = (this.rng() * 2 - 1) * 50;
    const carpet = { cs: { x: -100, z: z0 }, ce: { x: 100, z: z1 } };
    const sim = new BotSim(pts, this.rng, carpet, mapObstacles(mapId));
    // armas e kits do mapa: o servidor é a fonte da verdade, todos veem os mesmos itens
    const loot = { w: [], k: [], s: [] };
    const lz = bz;
    const lx = bx;
    for (let i = 0; i < 40; i++) { const p = this.freeSpot(sim, lx, lz); loot.w.push({ id: 'w' + i, x: p.x, z: p.z, k: Math.floor(this.rng() * 6), taken: false }); }
    for (let i = 0; i < 30; i++) { const p = this.freeSpot(sim, lx, lz); loot.k.push({ id: 'k' + i, x: p.x, z: p.z, taken: false }); }
    for (let i = 0; i < 22; i++) { const p = this.freeSpot(sim, lx, lz); loot.s.push({ id: 's' + i, x: p.x, z: p.z, taken: false }); }   // escudos no chão (só jogadores pegam)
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
    const lootOut = { w: loot.w.map(i => ({ id: i.id, x: +i.x.toFixed(2), z: +i.z.toFixed(2), k: i.k })), k: loot.k.map(i => ({ id: i.id, x: +i.x.toFixed(2), z: +i.z.toFixed(2) })), s: loot.s.map(i => ({ id: i.id, x: +i.x.toFixed(2), z: +i.z.toFixed(2) })) };
    const wallUnl = !!(r && r.custom && r.wallUnl);
    const mapOut = mapId;
    if (r && r.duo) { roster.forEach((e, i) => { e.team = i >> 1; }); sim.team = new Map(roster.map(e => [e.token, e.team])); }
    if (sim.team) sim.rev = [[-45, 20], [45, -20]].map(([x, z]) => { for (let d = 0; d < 30; d++) for (let k = 0; k < 8; k++) { const a = x + d * Math.cos(k * .785), b = z + d * Math.sin(k * .785); if (!sim.blocked(a, b, 2)) return { x: +a.toFixed(1), z: +b.toFixed(1) }; } return { x, z }; });
    for (const p of real) this.send(p, { t: 'start', room: id, roster, loot: lootOut, carpet, wallUnl, map: mapOut, rev: sim.rev });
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
    if (s.sim.team && s.sim.team.get(fromToken) === s.sim.team.get(targetToken)) return false;   // sem fogo amigo
    const died = s.sim.damage(targetToken, dmg);
    if (died) this.broadcastRoom(roomId, { t: 'kill', from: fromToken, target: targetToken });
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
    const it = s.loot.w.find(i => i.id === id) || s.loot.k.find(i => i.id === id) || (s.loot.s || []).find(i => i.id === id);
    if (!it || it.taken) return false;
    it.taken = true;
    this.broadcastRoom(roomId, { t: 'loot_gone', id });
    return true;
  }

  // avança a simulação dos bots (chamado a cada 100 ms)
  // duplas: o parceiro vivo fica 15 s num ponto de resgate e o morto volta, caindo do céu
  tickRevive(id, s, dt) {
    const all = [...[...s.humans].map(([token, o]) => ({ token, o })), ...s.sim.bots.map(o => ({ token: o.token, o }))];
    s.revT = s.revT || new Map();
    for (const d of all) {
      if (d.o.alive !== false) { s.revT.delete(d.token); continue; }
      const team = s.sim.team.get(d.token);
      const mate = all.find(m => m.token !== d.token && s.sim.team.get(m.token) === team && m.o.alive !== false && !m.o.onC);
      const pt = mate && s.sim.rev.find(p => Math.hypot(p.x - mate.o.x, p.z - mate.o.z) <= 4);
      const before = s.revT.get(d.token) || 0, t = pt ? before + dt : 0;
      s.revT.set(d.token, t);
      if (Math.ceil(t) !== Math.ceil(before)) this.broadcastRoom(id, { t: 'rev_p', id: d.token, by: mate && mate.token, left: t ? Math.ceil(15 - t) : 0 });
      if (t >= 15) {
        Object.assign(d.o, { alive: true, hp: 200, x: pt.x, z: pt.z });
        s.revT.delete(d.token);
        this.broadcastRoom(id, { t: 'revive', id: d.token, x: pt.x, z: pt.z });
      }
    }
  }

  tickBots(dt) {
    for (const [id, s] of [...this.sims]) {
      // sem jogadores reais na sala: encerra a partida e os bots param de rodar
      const alive = [...this.rooms.rooms.get(id)?.players || []].some(t => this.rooms.players.get(t)?.connected);
      if (!alive) { this.sims.delete(id); if (this.rooms.rooms.has(id)) this.rooms.rooms.delete(id); continue; }
      if (s.sim.team) this.tickRevive(id, s, dt);
      const humans = [...s.humans.values()];
      // jogadores reais que saíram não aparecem mais como alvo
      for (const [tok, h] of s.humans) {
        const p = this.rooms.players.get(tok);
        if (!p || p.roomId !== id) s.humans.delete(tok);
      }
      s.sim.tick(dt, [...s.humans.values()], msg => this.broadcastRoom(id, msg), s.loot);
      // uma única mensagem com o estado de todos os bots (antes eram 16 mensagens por tick)
      this.broadcastRoom(id, { t: 'states', list: s.sim.states() });
    }
  }


}

module.exports = { Matchmaker, MAX, MIN_TOTAL, WAIT_MS };
