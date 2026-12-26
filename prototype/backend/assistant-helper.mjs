import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { CLI_PROVIDERS } from './assistant-cli-providers.mjs';
import { createRouter, nonce, unavailable } from './helper-router.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = bytes => randomBytes(bytes).toString('hex');
const recent = () => Date.now() - 35000;

export function createHelper(db, redis, env = process.env) {
  if (env.ASSISTANT_HELPER !== 'true') return null;
  const allowed = (env.ASSISTANT_HELPER_PROVIDERS ?? 'claude,codex,agy').split(',').map(s => s.trim());
  const entries = CLI_PROVIDERS.filter(p => allowed.includes(p.id));
  const router = createRouter(db, redis);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 + 1024 });

  async function issue(user) {
    const selector = secret(4).toUpperCase(), code = selector + '-' + secret(6).toUpperCase();
    const expires = Date.now() + 300000;
    await db.run('INSERT INTO helper_codes VALUES(?,?,?,?,0) ON CONFLICT(user_id) DO UPDATE SET ' +
      'selector=excluded.selector,digest=excluded.digest,expires=excluded.expires,attempts=0', user.id, selector, hash(code), expires);
    return { code, expires };
  }

  async function pair(code) {
    if (typeof code !== 'string' || !/^[A-F0-9]{8}-[A-F0-9]{12}$/.test(code)) return;
    return db.transaction(async () => {
      const row = await db.one('UPDATE helper_codes SET attempts=attempts+1 WHERE selector=? AND expires>? ' +
        'AND attempts<5 RETURNING user_id,digest', code.slice(0, 8), Date.now());
      if (!row || row.digest !== hash(code)) return;
      await db.run('DELETE FROM helper_codes WHERE user_id=?', row.user_id);
      const token = secret(32);
      await db.run('INSERT INTO helper_devices(id,user_id,digest,created) VALUES(?,?,?,?)',
        nonce(), row.user_id, hash(token), Date.now());
      return token;
    });
  }

  async function remove(user, id) {
    if (typeof id !== 'string') throw unavailable('Select a computer.', 400);
    const device = await db.one('DELETE FROM helper_devices WHERE id=? AND user_id=? RETURNING host,connection', id, user.id);
    if (device?.connection) await router.remove(device).catch(() => {});
  }

  async function devices(user) {
    if (!user) return [];
    const rows = await db.all('SELECT id,user_id,created,host,connection,seen,health FROM helper_devices ' +
      'WHERE user_id=? ORDER BY created DESC', user.id);
    return rows.map(row => ({ ...row, connected: Boolean(router.ready() && row.seen > recent() &&
      (redis || router.sockets.has(row.connection))), health: JSON.parse(row.health || '[]') }));
  }

  function sanitize(health) {
    if (!Array.isArray(health) || health.length > entries.length) throw Error();
    return entries.map(({ id }) => {
      const h = health.find(item => item?.id === id);
      const installed = h?.installed === true;
      const version = typeof h?.version === 'string' && /^v?\d+(?:\.\d+)+(?:-[\w.-]+)?$/.test(h.version) &&
        h.version.length <= 64 ? h.version : null;
      return { id, installed, usable: installed && h.usable === true, version };
    });
  }

  async function login(ws, m) {
    const token = m.code ? await pair(m.code) : m.token;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return ws.close(4001);
    const connection = nonce();
    const device = await db.one('UPDATE helper_devices SET host=?,connection=?,seen=?,health=NULL WHERE digest=? ' +
      'AND (seen IS NULL OR seen<?) RETURNING user_id', router.host, connection, Date.now(), hash(token), recent());
    if (!device) {
      const exists = await db.one('SELECT 1 FROM helper_devices WHERE digest=?', hash(token));
      return ws.close(exists ? 4002 : 4001);
    }
    Object.assign(ws, { connection, user: device.user_id, alive: true });
    router.sockets.set(connection, ws);
    const drop = () => {
      clearInterval(pulse);
      router.sockets.delete(connection);
      router.finish(ws);
      db.run('UPDATE helper_devices SET connection=NULL,host=NULL,seen=NULL,health=NULL WHERE connection=?', connection).catch(() => {});
    };
    const pulse = setInterval(async () => {
      if (!ws.alive) return ws.terminate();
      ws.alive = false;
      ws.ping();
      try {
        if (!await db.run('UPDATE helper_devices SET seen=? WHERE connection=?', Date.now(), connection)) ws.close(4001);
      } catch { ws.terminate(); }
    }, 15000).unref();
    if (ws.readyState !== 1 || !router.ready()) { drop(); return ws.terminate(); }
    ws.once('close', drop);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (data, binary) => {
      try {
        if (binary) return ws.close(1008);
        const msg = JSON.parse(data);
        if (msg.type === 'health' && data.length <= 4096) {
          const health = sanitize(msg.health);
          db.run('UPDATE helper_devices SET health=? WHERE connection=?', JSON.stringify(health), connection)
            .catch(() => ws.terminate());
        } else if (ws.task && msg.id === ws.task.id) {
          const text = msg.type === 'answer' && typeof msg.text === 'string' &&
            Buffer.byteLength(msg.text) <= 2 * 1024 * 1024 ? msg.text : null;
          router.finish(ws, text);
        }
      } catch { ws.close(1008); }
    });
    if (!await db.one('SELECT 1 FROM helper_devices WHERE connection=?', connection)) return ws.close(4001);
    ws.send(JSON.stringify({ type: 'ready', providers: entries.map(p => p.id), ...(m.code && { token }) }));
  }

  async function upgrade(req, socket, head, rateLimit) {
    socket.on('error', () => socket.destroy());
    if (req.headers.origin || req.headers.cookie || req.url !== '/helper' || !router.ready()) return socket.destroy();
    try {
      await rateLimit(req, '/api/auth/helper', Date.now());
      wss.handleUpgrade(req, socket, head, ws => {
        ws.on('error', () => ws.terminate());
        const timeout = setTimeout(() => ws.terminate(), 10000).unref();
        ws.once('close', () => clearTimeout(timeout));
        ws.once('message', (data, binary) => {
          try {
            if (binary || data.length > 128) return ws.close(1008);
            login(ws, JSON.parse(data)).catch(() => ws.terminate()).finally(() => clearTimeout(timeout));
          } catch { ws.close(1008); }
        });
      });
    } catch { socket.destroy(); }
  }

  return {
    enabled: true, remote: true, clearCache() {}, issue, remove, upgrade,
    close() { router.close(); for (const ws of wss.clients) ws.terminate(); wss.close(); },
    async list(user) {
      return (await devices(user)).map(({ id, created, connected }) => ({ id, created, connected }));
    },
    async checkAll(user) {
      const online = (await devices(user)).filter(d => d.connected);
      return entries.map(entry => {
        const reports = online.flatMap(d => d.health).filter(h => h.id === entry.id);
        const h = reports.find(h => h.usable) || reports.find(h => h.installed);
        return { ...entry, installed: false, usable: false, version: null, ...h,
          disconnected: !online.length,
          auth: h?.usable ? 'authenticated' : h?.installed ? 'unauthenticated' : 'unknown', authDetail: null,
          hint: !online.length ? 'Connect your computer and refresh providers.' : h?.usable ? null :
            h?.installed ? 'Sign in: ' + entry.loginHint : 'Check ' + entry.label + ' on your computer.' };
      });
    },
    async call({ provider, model, effort }, { system, user, signal }, owner) {
      const entry = entries.find(p => p.id === provider);
      if (!entry?.models.some(m => m.id === model) || !entry.efforts.includes(effort))
        throw unavailable('Select a supported model and effort.', 400);
      const device = (await devices(owner)).find(d => d.connected && d.health.some(h => h.id === provider && h.usable));
      if (!device) throw unavailable();
      return router.request(device, { provider, model, effort, system, user }, signal);
    },
  };
}
