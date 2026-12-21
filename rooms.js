// Lógica pura de salas, matchmaking e reconexão (sem rede, testável sozinha).
const MODES = { solo: 16, '4v4': 8, custom: 16 };   // custom: sala personalizada (limite por sala, até 16)
const CUSTOM_MAPS = ['ilha', 'cidade'];
const CUSTOM_MAX = [2, 4, 6, 8, 10, 12, 14, 16];
const RECONNECT_MS = 60000;

class Rooms {
  constructor() {
    this.rooms = new Map();   // roomId -> { id, mode, players: Set<token>, created }
    this.players = new Map(); // token -> { token, name, roomId, lastSeen, connected, socket }
    this.nextId = 1;
  }
  newToken() { return 'p' + Math.random().toString(36).slice(2) + Date.now().toString(36); }
  hello(name, token) {
    const clean = String(name || 'Jogador').replace(/[<>&"']/g, '').slice(0, 12) || 'Jogador';
    if (token && this.players.has(token)) {
      const p = this.players.get(token);
      p.name = clean; p.lastSeen = Date.now(); p.connected = true;
      return p;
    }
    const p = { token: this.newToken(), name: clean, roomId: null, lastSeen: Date.now(), connected: true, socket: null };
    this.players.set(p.token, p);
    return p;
  }
  // createRoom(mode) para as salas de sempre; createRoom('custom', opts) para a sala personalizada
  createRoom(mode, opts = null) {
    if (!MODES[mode]) return null;
    const id = 'R' + (this.nextId++).toString(36).toUpperCase();
    const room = { id, mode, players: new Set(), created: Date.now(), started: false };
    if (mode === 'custom') {
      const o = opts || {};
      room.custom = true;
      room.name = String(o.name || '').replace(/[<>&"']/g, '').trim().slice(0, 20) || 'Sala';
      room.map = CUSTOM_MAPS.includes(o.map) ? o.map : 'ilha';
      room.max = CUSTOM_MAX.includes(Number(o.max)) ? Number(o.max) : 8;
      room.pass = String(o.pass || '').slice(0, 12);
      room.pub = o.pub !== false;   // pública: aparece na lista (pode ter senha). privada: só entra pelo código da sala
      room.wallUnl = !!o.wallUnl;   // barricadas ilimitadas: sem limite de quantidade (cada uma ainda some em 25 s)
      room.owner = null;
    }
    this.rooms.set(id, room);
    return id;
  }
  capacity(r) { return r.custom ? r.max : MODES[r.mode]; }
  // pass: senha digitada; invite: entrar por convite de um amigo (não pede a senha)
  join(token, roomId, pass = '', invite = false) {
    const p = this.players.get(token), r = this.rooms.get(roomId);
    if (!p || !r) return { ok: false, err: 'sala_inexistente' };
    if (r.started && !r.players.has(token)) return { ok: false, err: 'partida_em_andamento' };
    if (!r.players.has(token) && r.players.size >= this.capacity(r)) return { ok: false, err: 'sala_cheia' };
    if (r.custom && !r.players.has(token) && !invite && r.pass && String(pass) !== r.pass) return { ok: false, err: 'senha_errada' };
    this.leave(token);
    r.players.add(token);
    if (r.custom && !r.owner) r.owner = token;
    p.roomId = roomId; p.lastSeen = Date.now();
    return { ok: true, room: r };
  }
  // matchmaking: entra na sala aberta mais cheia do modo; se não houver, cria uma
  quick(token, mode) {
    if (!MODES[mode]) return { ok: false, err: 'modo_invalido' };
    let best = null;
    for (const r of this.rooms.values()) {
      if (r.mode !== mode || r.custom || r.started || r.players.size >= MODES[mode]) continue;   // a busca rápida nunca entra em sala personalizada
      if (!best || r.players.size > best.players.size) best = r;
    }
    const roomId = best ? best.id : this.createRoom(mode);
    return this.join(token, roomId);
  }
  leave(token) {
    const p = this.players.get(token);
    if (!p || !p.roomId) return;
    const r = this.rooms.get(p.roomId);
    if (r) {
      r.players.delete(token);
      if (r.players.size === 0) this.rooms.delete(r.id);
      else if (r.custom && r.owner === token) r.owner = [...r.players][0];   // o dono sai: passa para o próximo
    }
    p.roomId = null;
  }
  disconnected(token) {
    const p = this.players.get(token);
    if (!p) return;
    p.connected = false; p.socket = null; p.lastSeen = Date.now();
  }
  // remove quem ficou desconectado tempo demais (reconexão expirada)
  sweep(now = Date.now()) {
    for (const p of [...this.players.values()]) {
      if (!p.connected && now - p.lastSeen > RECONNECT_MS) { this.leave(p.token); this.players.delete(p.token); }
    }
  }
  peersOf(token) {
    const p = this.players.get(token);
    if (!p || !p.roomId) return [];
    const r = this.rooms.get(p.roomId);
    return r ? [...r.players].filter(t => t !== token).map(t => this.players.get(t)).filter(Boolean) : [];
  }
  roomOf(token) {
    const p = this.players.get(token);
    return p && p.roomId ? this.rooms.get(p.roomId) : null;
  }
  // salas personalizadas públicas, para a lista "SALAS"
  listPublic() {
    return [...this.rooms.values()].filter(r => r.custom && r.pub && !r.started && r.players.size > 0).map(r => ({
      id: r.id, name: r.name, map: r.map, count: r.players.size, max: r.max, locked: !!r.pass, wallUnl: !!r.wallUnl,
      owner: (this.players.get(r.owner) || {}).name || '?'
    }));
  }
  list() {
    return [...this.rooms.values()].map(r => ({
      id: r.id, mode: r.mode, count: r.players.size, max: MODES[r.mode], started: r.started,
      names: [...r.players].map(t => this.players.get(t)?.name || '?')
    }));
  }
}

module.exports = { Rooms, MODES, RECONNECT_MS };
