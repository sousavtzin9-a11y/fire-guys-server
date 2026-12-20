// Amigos do Fire Guys: lista, busca por nome ou ID, solicitações, convites para a sala e status online em tempo real.
// Usa as contas existentes (ID público de 8 dígitos) e as salas existentes; o status online vem das conexões autenticadas.
const { MODES } = require('./rooms');

const MAX_FRIENDS = 100, MAX_REQUESTS = 50, INVITE_MS = 90000, MAX_RESULTS = 15;
const nameKey = (n) => String(n || '').toLowerCase();

class Friends {
  // deps: send(accId, msg) entrega a mensagem a todas as conexões da conta; joinRoom(token, roomId) e createRoom(token) entram/criam sala e avisam os jogadores
  constructor(store, rooms, deps = {}) {
    this.store = store; this.rooms = rooms;
    this.send = deps.send || (() => {});
    this.joinRoom = deps.joinRoom; this.createRoom = deps.createRoom;
    this.now = deps.now || (() => Date.now());
    this.conns = new Map();     // accId -> Set(tokens das conexões)
    this.invites = new Map();   // `${destino}:${origem}` -> { room, exp }
  }

  // ---------- dados ----------
  async acct(id) { return id ? this.store.get('acc:' + id) : null; }
  async rel(id) { return (await this.store.get('fr:' + id)) || { f: [], i: [], o: [] }; }
  async saveRel(id, r) { await this.store.set('fr:' + id, r); }
  isOnline(id) { const s = this.conns.get(id); return !!(s && s.size); }
  async byPid(pid) { return /^\d{8}$/.test(String(pid)) ? this.store.get('pid:' + pid) : null; }
  levelOf(acc) { const d = acc && acc.save; if (!d) return 1; if (typeof d.lv === 'number') return d.lv; return Math.floor((+d.xp || 0) / 100) + 1; }
  async profile(id) {
    const a = await this.acct(id); if (!a) return null;
    return { id: a.pid, name: a.name, lv: this.levelOf(a), sk: a.save && a.save.sk != null ? a.save.sk : 0, online: this.isOnline(id) };
  }

  // ---------- índice de nomes (busca por nome) ----------
  async idxEnsure(acc) {
    const low = nameKey(acc.name);
    if (acc.nmi === low) return;
    const L = (await this.store.get('idx:names')) || [];
    const i = L.findIndex(x => x[1] === acc.id);
    if (i >= 0) L.splice(i, 1);
    L.push([low, acc.id]);
    await this.store.set('idx:names', L);
    acc.nmi = low;
    await this.store.set('acc:' + acc.id, acc);
  }
  async search(selfId, q) {
    q = String(q || '').trim(); if (q.length < 2) return { ok: true, results: [] };
    let ids = [];
    if (/^\d{8}$/.test(q)) { const id = await this.byPid(q); if (id) ids = [id]; }
    else {
      const low = nameKey(q);
      const L = (await this.store.get('idx:names')) || [];
      ids = L.filter(x => x[0].includes(low)).sort((a, b) => (a[0] === low ? -1 : 0) - (b[0] === low ? -1 : 0) || a[0].localeCompare(b[0])).map(x => x[1]);
    }
    const me = await this.rel(selfId), out = [];
    for (const id of ids) {
      if (out.length >= MAX_RESULTS) break;
      const p = await this.profile(id); if (!p) continue;
      p.rel = id === selfId ? 'self' : me.f.includes(id) ? 'friend' : me.o.includes(id) ? 'sent' : me.i.includes(id) ? 'received' : 'none';
      out.push(p);
    }
    return { ok: true, results: out };
  }

  // ---------- presença (online/offline em tempo real) ----------
  async connect(accId, token) {
    let s = this.conns.get(accId); const first = !s || !s.size;
    if (!s) this.conns.set(accId, s = new Set());
    s.add(token);
    if (first) await this.notifyStatus(accId, true);
  }
  async disconnect(accId, token) {
    const s = this.conns.get(accId); if (!s) return;
    s.delete(token);
    if (!s.size) { this.conns.delete(accId); await this.notifyStatus(accId, false); }
  }
  async notifyStatus(accId, online) {
    const a = await this.acct(accId); if (!a) return;
    for (const fid of (await this.rel(accId)).f) this.send(fid, { t: 'f_status', id: a.pid, online });
  }

  // ---------- lista ----------
  async list(accId) {
    const r = await this.rel(accId);
    const pf = async (ids) => (await Promise.all(ids.map(i => this.profile(i)))).filter(Boolean);
    const friends = await pf(r.f);
    friends.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
    return { ok: true, friends, incoming: await pf(r.i), outgoing: await pf(r.o), onlineCount: friends.filter(f => f.online).length };
  }

  // ---------- solicitações ----------
  async add(selfId, pid) {
    const tid = await this.byPid(pid); if (!tid) return { ok: false, err: 'nao_encontrado' };
    if (tid === selfId) return { ok: false, err: 'voce_mesmo' };
    const me = await this.rel(selfId), th = await this.rel(tid);
    if (me.f.includes(tid)) return { ok: false, err: 'ja_amigos' };
    if (me.o.includes(tid)) return { ok: false, err: 'ja_enviada' };
    if (me.i.includes(tid)) return this.accept(selfId, pid);          // a outra pessoa já tinha pedido: viram amigos
    if (me.f.length >= MAX_FRIENDS) return { ok: false, err: 'limite_amigos' };
    if (th.i.length >= MAX_REQUESTS || me.o.length >= MAX_REQUESTS) return { ok: false, err: 'limite_solicitacoes' };
    me.o.push(tid); th.i.push(selfId);
    await this.saveRel(selfId, me); await this.saveRel(tid, th);
    this.send(tid, { t: 'f_req', from: await this.profile(selfId) });
    return { ok: true, sent: await this.profile(tid) };
  }
  async accept(selfId, fromPid) {
    const fid = await this.byPid(fromPid); if (!fid) return { ok: false, err: 'nao_encontrado' };
    const me = await this.rel(selfId), th = await this.rel(fid);
    if (!me.i.includes(fid) && !th.o.includes(fid) && !me.f.includes(fid)) return { ok: false, err: 'sem_solicitacao' };
    if (me.f.includes(fid)) return { ok: true, friend: await this.profile(fid) };
    if (me.f.length >= MAX_FRIENDS || th.f.length >= MAX_FRIENDS) return { ok: false, err: 'limite_amigos' };
    const rm = (a, x) => { const k = a.indexOf(x); if (k >= 0) a.splice(k, 1); };
    rm(me.i, fid); rm(me.o, fid); rm(th.o, selfId); rm(th.i, selfId);
    me.f.push(fid); th.f.push(selfId);
    await this.saveRel(selfId, me); await this.saveRel(fid, th);
    const a = await this.profile(selfId), b = await this.profile(fid);
    this.send(fid, { t: 'f_new', friend: a }); this.send(selfId, { t: 'f_new', friend: b });
    return { ok: true, friend: b };
  }
  async decline(selfId, fromPid) {
    const fid = await this.byPid(fromPid); if (!fid) return { ok: false, err: 'nao_encontrado' };
    const me = await this.rel(selfId), th = await this.rel(fid);
    if (!me.i.includes(fid)) return { ok: false, err: 'sem_solicitacao' };
    me.i = me.i.filter(x => x !== fid); th.o = th.o.filter(x => x !== selfId);
    await this.saveRel(selfId, me); await this.saveRel(fid, th);
    return { ok: true };
  }
  async cancel(selfId, toPid) {
    const tid = await this.byPid(toPid); if (!tid) return { ok: false, err: 'nao_encontrado' };
    const me = await this.rel(selfId), th = await this.rel(tid);
    if (!me.o.includes(tid)) return { ok: false, err: 'sem_solicitacao' };
    me.o = me.o.filter(x => x !== tid); th.i = th.i.filter(x => x !== selfId);
    await this.saveRel(selfId, me); await this.saveRel(tid, th);
    this.send(tid, { t: 'f_req_gone', id: (await this.acct(selfId)).pid });
    return { ok: true };
  }
  async remove(selfId, pid) {
    const fid = await this.byPid(pid); if (!fid) return { ok: false, err: 'nao_encontrado' };
    const me = await this.rel(selfId), th = await this.rel(fid);
    if (!me.f.includes(fid)) return { ok: false, err: 'nao_sao_amigos' };
    me.f = me.f.filter(x => x !== fid); th.f = th.f.filter(x => x !== selfId);
    await this.saveRel(selfId, me); await this.saveRel(fid, th);
    this.send(fid, { t: 'f_gone', id: (await this.acct(selfId)).pid });
    return { ok: true };
  }

  // ---------- convites para jogar ----------
  tokensOf(accId) { return [...(this.conns.get(accId) || [])]; }
  busy(accId) { return this.tokensOf(accId).some(t => { const p = this.rooms.players.get(t); return p && p.roomId; }); }
  async invite(selfId, token, pid) {
    const tid = await this.byPid(pid); if (!tid) return { ok: false, err: 'nao_encontrado' };
    if (tid === selfId) return { ok: false, err: 'voce_mesmo' };
    if (!(await this.rel(selfId)).f.includes(tid)) return { ok: false, err: 'nao_sao_amigos' };
    if (!this.isOnline(tid)) return { ok: false, err: 'amigo_offline' };
    if (this.busy(tid)) return { ok: false, err: 'amigo_ocupado' };
    let room = this.rooms.roomOf(token), created = false;
    if (!room) {
      const r = this.createRoom ? this.createRoom(token) : { ok: false, err: 'sala_indisponivel' };
      if (!r.ok) return { ok: false, err: r.err || 'sala_indisponivel' };
      room = this.rooms.roomOf(token); created = true;
    }
    if (!room) return { ok: false, err: 'sala_indisponivel' };
    if (room.started) return { ok: false, err: 'partida_em_andamento' };
    if (room.players.size >= (room.custom ? room.max : MODES[room.mode])) return { ok: false, err: 'sala_cheia' };
    const exp = this.now() + INVITE_MS;
    this.invites.set(tid + ':' + selfId, { room: room.id, exp });
    this.send(tid, { t: 'f_inv', from: await this.profile(selfId), room: room.id, exp });
    return { ok: true, room: room.id, created };
  }
  async acceptInvite(selfId, token, fromPid) {
    const fid = await this.byPid(fromPid); if (!fid) return { ok: false, err: 'nao_encontrado' };
    const key = selfId + ':' + fid, inv = this.invites.get(key);
    if (!inv) return { ok: false, err: 'convite_expirado' };
    this.invites.delete(key);
    if (inv.exp < this.now()) return { ok: false, err: 'convite_expirado' };
    const room = this.rooms.rooms.get(inv.room);
    if (!room) return { ok: false, err: 'sala_indisponivel' };
    if (room.started) return { ok: false, err: 'partida_em_andamento' };
    if (!room.players.has(token) && room.players.size >= (room.custom ? room.max : MODES[room.mode])) return { ok: false, err: 'sala_cheia' };
    const r = this.joinRoom(token, inv.room, true);   // convite de amigo: entra mesmo com senha
    if (!r.ok) return { ok: false, err: r.err };
    this.send(fid, { t: 'f_inv_ok', id: (await this.acct(selfId)).pid });
    return { ok: true, room: inv.room };
  }
  async declineInvite(selfId, fromPid) {
    const fid = await this.byPid(fromPid); if (!fid) return { ok: false, err: 'nao_encontrado' };
    if (!this.invites.delete(selfId + ':' + fid)) return { ok: false, err: 'convite_expirado' };
    this.send(fid, { t: 'f_inv_no', id: (await this.acct(selfId)).pid });
    return { ok: true };
  }
}


// Trata as mensagens do jogo ('auth' e 'f_...'): liga a conexão à conta e executa cada ação de amigos.
function makeHandler({ friends, accounts, mm, send }) {
  return async function handle(me, m) {
    if (m.t === 'auth') {                      // liga esta conexão à conta (a sessão vem do login)
      const acc = await accounts.auth(String(m.session || ''));
      if (!acc) return send(me, { t: 'auth_fail' });
      if (me.accId && me.accId !== acc.id) await friends.disconnect(me.accId, me.token);
      me.accId = acc.id;
      await friends.idxEnsure(acc);
      await friends.connect(acc.id, me.token);
      send(me, { t: 'auth_ok', id: acc.pid, name: acc.name });
      return send(me, Object.assign({ t: 'f_list' }, await friends.list(acc.id)));
    }
    if (m.t === 'f_logout') {                  // saiu da conta: a conexão deixa de contar como online para os amigos
      if (me.accId) { const id = me.accId; me.accId = null; await friends.disconnect(id, me.token); }
      return send(me, { t: 'f_res', op: 'logout', ok: true });
    }
    if (!me.accId) return send(me, { t: 'f_res', op: m.t, ok: false, err: 'nao_autenticado' });
    const id = String(m.id || '');
    const reply = (op, r) => send(me, Object.assign({ t: 'f_res', op }, r));
    switch (m.t) {
      case 'f_list': return send(me, Object.assign({ t: 'f_list' }, await friends.list(me.accId)));
      case 'f_search': return send(me, Object.assign({ t: 'f_search' }, await friends.search(me.accId, m.q)));
      case 'f_add': return reply('add', await friends.add(me.accId, id));
      case 'f_accept': return reply('accept', await friends.accept(me.accId, id));
      case 'f_decline': return reply('decline', await friends.decline(me.accId, id));
      case 'f_cancel': return reply('cancel', await friends.cancel(me.accId, id));
      case 'f_remove': return reply('remove', await friends.remove(me.accId, id));
      case 'f_invite': return reply('invite', await friends.invite(me.accId, me.token, id));
      case 'f_inv_accept': mm.dequeue(me.token); return reply('inv_accept', await friends.acceptInvite(me.accId, me.token, id));
      case 'f_inv_decline': return reply('inv_decline', await friends.declineInvite(me.accId, id));
      default: return;
    }
  };
}

module.exports = { Friends, makeHandler, MAX_FRIENDS, INVITE_MS };
