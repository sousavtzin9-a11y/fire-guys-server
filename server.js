// Servidor de multiplayer do Fire Guys: salas, matchmaking, sincronização e reconexão.
// Requer: npm install (instala o pacote "ws"). Roda com: node server.js
const http = require('http');
const WebSocket = require('ws');
const { Rooms } = require('./rooms');
const { Matchmaker } = require('./matchmaker');

const PORT = process.env.PORT || 3000;
const rooms = new Rooms();

// Contas e salvamento na nuvem (HTTP): /api/...
const { createStore } = require('./store');
const { Accounts } = require('./accounts');
const { sendMail } = require('./mailer');
const { createApi } = require('./api');
const store = createStore();
const accounts = new Accounts(store, sendMail);
const api = createApi(accounts, store);
if (!store.persistent) console.warn('AVISO: banco de dados NÃO permanente (' + store.kind + '). Configure UPSTASH_REDIS_REST_URL e UPSTASH_REDIS_REST_TOKEN para guardar as contas.');

// HTTP: rotas /api e, nas outras, uma resposta simples para o Render saber que o servidor está vivo
const server = http.createServer(async (req, res) => {
  if (await api(req, res)) return;
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Fire Guys server ok');
});
const wss = new WebSocket.Server({ server });

const send = (player, msg) => {
  if (player && player.socket && player.socket.readyState === WebSocket.OPEN) {
    player.socket.send(JSON.stringify(msg));
  }
};

function broadcastRoom(roomId, msg, exceptToken) {
  const r = rooms.rooms.get(roomId);
  if (!r) return;
  for (const t of r.players) {
    if (t === exceptToken) continue;
    send(rooms.players.get(t), msg);
  }
}
const mm = new Matchmaker(rooms, (p, msg) => send(p, msg), (roomId, msg) => broadcastRoom(roomId, msg));

// Amigos: lista, busca, solicitações, convites e status online (usa as contas e as salas)
const { Friends, makeHandler } = require('./friends');
function joinAndNotify(token, roomId, invite = false) {   // entra na sala e avisa quem já está nela (convite de amigo entra mesmo com senha)
  const res = rooms.join(token, roomId, '', invite);
  if (!res.ok) return res;
  const p = rooms.players.get(token);
  send(p, { t: 'joined', room: roomId, mode: res.room.mode, roster: roster(roomId), started: res.room.started, custom: roomInfo(res.room) });
  broadcastRoom(roomId, { t: 'peer_joined', token, name: p.name }, token);
  return res;
}
function createAndJoin(token) { const id = rooms.createRoom('solo'); return id ? joinAndNotify(token, id) : { ok: false, err: 'modo_invalido' }; }
const friends = new Friends(store, rooms, {
  send: (accId, msg) => { for (const t of friends.tokensOf(accId)) send(rooms.players.get(t), msg); },
  joinRoom: joinAndNotify, createRoom: createAndJoin,
});
accounts.hooks = { created: (a) => friends.idxEnsure(a), renamed: (a) => friends.idxEnsure(a) };

const handleFriends = makeHandler({ friends, accounts, mm, send });

function roster(roomId) {
  const r = rooms.rooms.get(roomId);
  if (!r) return [];
  return [...r.players].map(t => {
    const p = rooms.players.get(t);
    return { token: t, name: p.name, connected: p.connected, owner: !!r.custom && r.owner === t };
  });
}

// informações da sala para quem entrou (sala personalizada mostra nome, mapa, limite e código)
function roomInfo(r) {
  if (!r.custom) return null;
  return { name: r.name, map: r.map, max: r.max, pub: r.pub, locked: !!r.pass, owner: r.owner, code: r.id, wallUnl: !!r.wallUnl };
}

wss.on('connection', (ws) => {
  let me = null;      // jogador associado a esta conexão
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;

    // primeiro passo obrigatório: identificar-se (ou reconectar com o token)
    if (m.t === 'hello') {
      me = rooms.hello(m.name, m.token);
      me.socket = ws; me.connected = true;
      send(me, { t: 'welcome', token: me.token, name: me.name });
      // reconexão: se já estava numa sala, volta para ela
      if (me.roomId && rooms.rooms.has(me.roomId)) {
        send(me, { t: 'joined', room: me.roomId, mode: rooms.rooms.get(me.roomId).mode, roster: roster(me.roomId), resumed: true });
        broadcastRoom(me.roomId, { t: 'peer_back', token: me.token, name: me.name }, me.token);
      }
      return;
    }
    if (!me) return; // exige hello antes do resto
    if (m.t === 'auth' || m.t.startsWith('f_')) { handleFriends(me, m).catch(e => console.error('amigos:', e.message)); return; }

    switch (m.t) {
      // matchmaking: JOGAR entra na fila global; a partida junta jogadores reais e completa com bots
      case 'play': {
        const r = mm.enqueue(me.token);
        if (!r.ok) return send(me, { t: 'error', err: r.err });
        return send(me, { t: 'queue', count: mm.queue.length, waited: 0, bots: 0 });
      }
      case 'pick':
        if (!me.roomId) return;
        return mm.onPick(me.roomId, String(m.id || '')), undefined;
      case 'cancel':
        mm.dequeue(me.token);
        return send(me, { t: 'cancelled' });
      case 'list':
        return send(me, { t: 'rooms', rooms: rooms.list() });
      case 'create':
      case 'quick':
      case 'join': {
        const res = m.t === 'create'
          ? (() => { const id = rooms.createRoom(m.mode); return id ? rooms.join(me.token, id) : { ok: false, err: 'modo_invalido' }; })()
          : m.t === 'quick'
            ? rooms.quick(me.token, m.mode)
            : rooms.join(me.token, String(m.room || ''), String(m.pass || ''));
        if (!res.ok) return send(me, { t: 'error', err: res.err });
        const id = res.room.id;
        send(me, { t: 'joined', room: id, mode: res.room.mode, roster: roster(id), started: res.room.started, custom: roomInfo(res.room) });
        broadcastRoom(id, { t: 'peer_joined', token: me.token, name: me.name }, me.token);
        return;
      }
      case 'room_create': {
        // sala personalizada: quem cria é o dono; sem bots, limite de 2 a 16, senha opcional
        const id = rooms.createRoom('custom', { name: m.name, map: m.map, max: m.max, pass: m.pass, pub: m.pub !== false, wallUnl: m.wallUnl === true });
        if (!id) return send(me, { t: 'error', err: 'modo_invalido' });
        const res = rooms.join(me.token, id);
        if (!res.ok) return send(me, { t: 'error', err: res.err });
        res.room.duo = m.duo === true;
        return send(me, { t: 'joined', room: id, mode: 'custom', roster: roster(id), started: false, custom: roomInfo(res.room) });
      }
      case 'duo_start': {
        mm.dequeue(me.token);   // partida normal em dupla: com o amigo da sala, ou com um bot de parceiro
        let r = rooms.roomOf(me.token);
        if (r && (r.custom || r.players.size > 2)) return send(me, { t: 'error', err: 'sala_cheia' });
        if (!r) { rooms.join(me.token, rooms.createRoom('solo')); r = rooms.roomOf(me.token); }
        const s = mm.sims.get(r.id);
        if (r.started && s && [...s.humans.values()].some(h => h.alive && h.token !== me.token)) return send(me, { t: 'error', err: 'partida_em_andamento' });
        r.started = false; r.duo = true;
        return mm.startMatch([...r.players].map(token => ({ token })), r.id);
      }
      case 'room_list':
        return send(me, { t: 'room_list', rooms: rooms.listPublic() });
      case 'room_join': {
        // entra pelo código da sala (pública ou privada) e pela senha, se tiver
        const res = rooms.join(me.token, String(m.room || '').toUpperCase(), String(m.pass || ''));
        if (!res.ok) return send(me, { t: 'error', err: res.err });
        const id = res.room.id;
        send(me, { t: 'joined', room: id, mode: res.room.mode, roster: roster(id), started: res.room.started, custom: roomInfo(res.room) });
        broadcastRoom(id, { t: 'peer_joined', token: me.token, name: me.name }, me.token);
        return;
      }
      case 'leave': {
        const id = me.roomId;
        rooms.leave(me.token);
        if (id) {
          broadcastRoom(id, { t: 'peer_left', token: me.token, name: me.name });
          const rr = rooms.rooms.get(id);
          if (rr && rr.custom) broadcastRoom(id, { t: 'room_owner', owner: rr.owner });   // se o dono saiu, todos veem o novo dono
        }
        return send(me, { t: 'left' });
      }
      case 'start': {
        const r = rooms.roomOf(me.token);
        if (!r || r.players.size < 2) return send(me, { t: 'error', err: 'precisa_de_2_jogadores' });
        if (r.started) return send(me, { t: 'error', err: 'partida_em_andamento' });
        if (r.custom && r.owner !== me.token) return send(me, { t: 'error', err: 'so_o_dono_inicia' });
        // a sala manual usa o mesmo início da busca: bots, tapete e itens iguais para todos
        const entries = [...r.players].map(t => ({ token: t }));
        mm.startMatch(entries, r.id);
        return;
      }
      // Ações de jogo: o servidor só repassa para quem está na mesma sala.
      case 'state':
        if (!me.roomId) return;
        mm.onState(me.token, me.roomId, Number(m.x) || 0, Number(m.z) || 0, m.alive, m.onC);
        return broadcastRoom(me.roomId, { t: 'state', token: me.token, x: m.x, z: m.z, a: m.a, pit: m.pit, e: m.e, y: m.y, onC: !!m.onC, hp: m.hp, w: m.w, alive: m.alive, sk: m.sk }, me.token);
      case 'shot':
        if (!me.roomId) return;
        return broadcastRoom(me.roomId, { t: 'shot', token: me.token, a: m.a, pit: m.pit, w: m.w, x: m.x, y: m.y, z: m.z }, me.token);
      case 'hit': {
        if (!me.roomId) return;
        // anti-trapaça: no máximo 30 acertos por segundo por jogador
        if (!me.hitW || Date.now() - me.hitW > 1000) { me.hitW = Date.now(); me.hitN = 0; }
        if (++me.hitN > 30) return;
        const dmgBot = Math.max(0, Math.min(200, Number(m.dmg) || 0)); // bot tem 200 de vida: um tiro forte pode matar de uma vez
        if (String(m.target || '').startsWith('bot')) { // acerto em bot: o servidor controla a vida do bot
          mm.onHit(me.roomId, me.token, String(m.target), dmgBot);
          return broadcastRoom(me.roomId, { t: 'hit', from: me.token, target: String(m.target), dmg: dmgBot, hs: !!m.hs });
        }
        const target = rooms.players.get(String(m.target || ''));
        if (!target || target.roomId !== me.roomId) return;
        const dmg = Math.max(0, Math.min(200, Number(m.dmg) || 0)); // limite por tiro (a sniper causa até 110, ou mais no headshot)
        return broadcastRoom(me.roomId, { t: 'hit', from: me.token, target: target.token, dmg, hs: !!m.hs });
      }
      case 'chat': {   // chat da sala (ou do lobby), 1 mensagem a cada 1,5 s
        if (Date.now() - (me.chatAt || 0) < 1500) return;
        const text = String(m.text || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80);
        if (!text) return;
        me.chatAt = Date.now();
        const msg = { t: 'chat', name: me.name, text };
        if (me.roomId) return broadcastRoom(me.roomId, msg);
        for (const p of rooms.players.values()) if (!p.roomId) send(p, msg);
        return;
      }
      case 'wall': {
        // barreira criada por um jogador: repassa para os outros da sala (posição limitada ao mapa)
        if (!me.roomId) return;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
        mm.onWall(me.roomId, clamp(m.x, -150, 150), clamp(m.z, -150, 150), clamp(m.hw, .3, 3), clamp(m.hd, .3, 3)); // os bots respeitam a barricada
        return broadcastRoom(me.roomId, { t: 'wall', token: me.token, x: clamp(m.x, -150, 150), z: clamp(m.z, -150, 150), hw: clamp(m.hw, .3, 3), hd: clamp(m.hd, .3, 3), k: clamp(m.k, 0, 19) | 0 }, me.token);
      }
      case 'kill':
        if (!me.roomId) return;
        return broadcastRoom(me.roomId, { t: 'kill', from: String(m.from || ''), target: String(m.target || '') });
      case 'ping':
        return send(me, { t: 'pong', at: m.at });
      default:
        return;
    }
  });

  ws.on('close', () => {
    if (!me) return;
    if (me.accId) friends.disconnect(me.accId, me.token).catch(() => {});
    mm.dequeue(me.token);
    rooms.disconnected(me.token);
    if (me.roomId) broadcastRoom(me.roomId, { t: 'peer_gone', token: me.token, name: me.name });
  });
});

// Mantém conexões vivas (o Render e as redes móveis derrubam conexões paradas)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 20000);

// Matchmaking e bots: 10 vezes por segundo
setInterval(() => { mm.tick(Date.now()); mm.tickBots(0.1); }, 100);

// Remove reconexões expiradas
setInterval(() => rooms.sweep(), 10000);

server.listen(PORT, () => console.log('Fire Guys server na porta ' + PORT));
