// Rotas HTTP das contas (/api/...). O jogo (APK) chama estas rotas com o token no cabeçalho Authorization.
const MAX_BODY = 400 * 1024;
const STATUS = { nome_invalido: 400, email_invalido: 400, senha_fraca: 400, save_invalido: 400, codigo_invalido: 400,
  credenciais_invalidas: 401, nao_autenticado: 401, email_em_uso: 409, conta_ja_vinculada: 409, versao_conflito: 409,
  muitas_tentativas: 429, email_indisponivel: 503 };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS', 'Access-Control-Allow-Headers': 'Authorization,Content-Type', 'Access-Control-Max-Age': '86400' };

function createApi(accounts, store) {
  const reply = (res, obj, code) => { res.writeHead(code || (obj.ok ? 200 : (STATUS[obj.err] || 400)), { 'Content-Type': 'application/json; charset=utf-8', ...CORS }); res.end(JSON.stringify(obj)); };
  const readBody = (req) => new Promise((ok, no) => {
    let n = 0, over = false; const c = [];
    // corpo grande demais: responde 413 e descarta o resto do envio (sem derrubar a conexão antes da resposta)
    req.on('data', b => { n += b.length; if (over) { if (n > 8 * MAX_BODY) req.destroy(); return; } if (n > MAX_BODY) { over = true; c.length = 0; no(new Error('grande')); return; } c.push(b); });
    req.on('end', () => { try { ok(c.length ? JSON.parse(Buffer.concat(c).toString()) : {}); } catch (e) { no(new Error('json')); } });
    req.on('error', no);
  });
  const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const tokenOf = (req) => { const h = req.headers.authorization || ''; return h.startsWith('Bearer ') ? h.slice(7) : ''; };

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/api/')) return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return true; }
    try {
      const p = url.pathname, m = req.method, ip = ipOf(req);
      if (p === '/api/status' && m === 'GET') return reply(res, { ok: true, db: store.kind, persistent: !!store.persistent, mapas: ['ilha', 'cidade'] }), true;   // mapas: mostra se o servidor já aceita a Cidade Nova
      const body = m === 'GET' ? {} : await readBody(req);
      if (p === '/api/register' && m === 'POST') return reply(res, await accounts.register(body, ip)), true;
      if (p === '/api/guest' && m === 'POST') return reply(res, await accounts.guest(body, ip)), true;
      if (p === '/api/login' && m === 'POST') return reply(res, await accounts.login(body, ip)), true;
      if (p === '/api/forgot' && m === 'POST') return reply(res, await accounts.forgot(body, ip)), true;
      if (p === '/api/reset' && m === 'POST') return reply(res, await accounts.reset(body, ip)), true;
      // daqui para baixo é preciso estar logado
      const acc = await accounts.auth(tokenOf(req));
      if (!acc) return reply(res, { ok: false, err: 'nao_autenticado' }), true;
      if (p === '/api/me' && m === 'GET') return reply(res, { ok: true, account: accounts.view(acc) }), true;
      if (p === '/api/logout' && m === 'POST') return reply(res, await accounts.logout(tokenOf(req))), true;
      if (p === '/api/link' && m === 'POST') return reply(res, await accounts.link(acc, body)), true;
      if (p === '/api/save' && m === 'GET') return reply(res, accounts.getSave(acc)), true;
      if (p === '/api/save' && m === 'PUT') return reply(res, await accounts.putSave(acc, body)), true;
      return reply(res, { ok: false, err: 'rota_inexistente' }, 404), true;
    } catch (e) {
      reply(res, { ok: false, err: e.message === 'grande' ? 'corpo_grande' : 'requisicao_invalida' }, e.message === 'grande' ? 413 : 400);
      return true;
    }
  };
}
module.exports = { createApi };
