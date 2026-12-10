// Lógica pura de salas, matchmaking e reconexão (sem rede, testável sozinha).
const MODES = { solo: 16, '4v4': 8 };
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
  createRoom(mode) {
    if (!MODES[mode]) return null;
    const id = 'R' + (this.nextId++).toString(36).toUpperCase();
    this.rooms.set(id, { id, mode, players: new Set(), created: Date.now(), started: false });
    return id;
  }
  join(token, roomId) {
    const p = this.players.get(token), r = this.rooms.get(roomId);
    if (!p || !r) return { ok: false, err: 'sala_inexistente' };
    if (r.started && !r.players.has(token)) return { ok: false, err: 'partida_em_andamento' };
    if (!r.players.has(token) && r.players.size >= MODES[r.mode]) return { ok: false, err: 'sala_cheia' };
    this.leave(token);
    r.players.add(token);
    p.roomId = roomId; p.lastSeen = Date.now();
    return { ok: true, room: r };
  }
  // matchmaking: entra na sala aberta mais cheia do modo; se não houver, cria uma
  quick(token, mode) {
    if (!MODES[mode]) return { ok: false, err: 'modo_invalido' };
    let best = null;
    for (const r of this.rooms.values()) {
      if (r.mode !== mode || r.started || r.players.size >= MODES[mode]) continue;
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
  list() {
    return [...this.rooms.values()].map(r => ({
      id: r.id, mode: r.mode, count: r.players.size, max: MODES[r.mode], started: r.started,
      names: [...r.players].map(t => this.players.get(t)?.name || '?')
    }));
  }
}

module.exports = { Rooms, MODES, RECONNECT_MS };
