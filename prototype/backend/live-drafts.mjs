import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { draftPhase, onClock } from './lifecycles.mjs';
import { metrics } from './metrics.mjs';

const buses = new WeakMap();
const prefix = 'pb:draft:';

export function createLiveDrafts({ db, redis, acceptsOrigin, cookieSessionRe, rateLimit, idleMs }) {
  if (!buses.has(db)) buses.set(db, new EventEmitter());
  const bus = buses.get(db);

  async function publish(league, d, picked) {
    const { revision, status, deadline, teams, rounds, clock, picks } = d;
    const message = JSON.stringify({
      revision, status, deadline, phase: draftPhase(d), onClock: onClock(d),
      count: picks.length, savedAt: Date.now(),
      ...(revision === 1 && { teams, rounds, clock }),
      ...(picked && { pick: picks.at(-1) }),
    });
    if (!redis) return bus.emit('draft', league, message);
    try { await redis.client.publish(prefix + league, message); } catch {
      // Other servers also reconcile revisions during their membership checks.
      bus.emit('draft', league, message);
    }
  }

  function attach(server, helper) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
    const sessions = new Map(), rooms = new Map();
    const sub = redis?.subscriber();
    let ready = !redis, closing = false, pending = 0;

    function send(ws, text) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 65536) return ws.terminate();
      ws.send(text);
      metrics.wsMessages.inc({direction: 'out'});
    }
    function deliver(league, text) {
      const room = rooms.get(league);
      if (!room) return;
      let event;
      try { event = JSON.parse(text); } catch { return; }
      for (const ws of room) {
        send(ws, text);
        if (event.pick) metrics.pickDelivery.observe(Math.max(0, Date.now() - event.savedAt) / 1000);
      }
    }
    bus.on('draft', deliver);
    function restart() {
      ready = false;
      for (const ws of wss.clients) ws.close(1012);
    }
    if (sub) {
      sub.on('pmessage', (_, channel, text) => deliver(channel.slice(prefix.length), text));
      sub.on('close', restart);
      redis.client.on('close', restart);
      const subscribe = async () => {
        if (sub.status !== 'ready' || !redis.ok() || closing) return;
        try {
          await sub.psubscribe(prefix + '*');
          ready = sub.status === 'ready' && redis.ok();
        } catch { restart(); }
      };
      sub.on('ready', subscribe);
      redis.client.on('ready', subscribe);
      wss.once('close', () => {
        redis.client.off('ready', subscribe);
        redis.client.off('close', restart);
        sub.disconnect();
      });
    }

    async function membership(hash, league) {
      const now = Date.now();
      return db.one(`SELECT (d.state::json->>'revision') AS revision
        FROM sessions s JOIN members m ON m.user_id=s.user_id
        LEFT JOIN drafts d ON d.league=m.league_id
        WHERE s.hash=? AND m.league_id=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)`,
        hash, league, now, now - idleMs);
    }
    async function check(ws) {
      const row = await membership(ws.hash, ws.league);
      if (!row) return ws.close(1008);
      send(ws, JSON.stringify({sync: Number(row.revision || 0)}));
    }

    async function upgrade(req, socket, head) {
      socket.on('error', () => socket.destroy());
      const reject = status => socket.end('HTTP/1.1 ' + status + ' Rejected\r\nConnection: close\r\n\r\n');
      try {
        const url = new URL(req.url, 'http://localhost');
        if (helper && url.pathname === '/helper') return helper.upgrade(req, socket, head, rateLimit);
        if (url.pathname !== '/ws' || !acceptsOrigin(req.headers.origin)) return reject(403);
        if (closing || !ready || wss.clients.size + pending >= 5000) return reject(503);
        const token = cookieSessionRe.exec(req.headers.cookie || '')?.[1];
        if (!token) return reject(401);
        const league = url.searchParams.get('league');
        pending++;
        try {
          await rateLimit(req, '/ws', Date.now(), token);
          const hash = createHash('sha256').update(token).digest('hex');
          if (!league || !await membership(hash, league)) return reject(403);
          if ((sessions.get(hash) || 0) >= 5) return reject(429);
          if (closing || !ready) return reject(503);
          wss.handleUpgrade(req, socket, head, ws => {
            Object.assign(ws, {hash, league, alive: true});
            sessions.set(hash, (sessions.get(hash) || 0) + 1);
            if (!rooms.has(league)) rooms.set(league, new Set());
            const room = rooms.get(league);
            room.add(ws);
            metrics.wsConnections.inc();
            ws.on('error', () => ws.terminate());
            ws.on('pong', () => { ws.alive = true; });
            ws.on('message', () => {
              metrics.wsMessages.inc({direction: 'in'});
              ws.close(1008);
            });
            // Stagger checks by connection time instead of querying every session at once.
            const pulse = setInterval(() => {
              if (!ws.alive) return ws.terminate();
              ws.alive = false;
              ws.ping();
              check(ws).catch(() => ws.close(1012));
            }, 30000).unref();
            ws.on('close', () => {
              clearInterval(pulse);
              metrics.wsConnections.dec();
              room.delete(ws);
              if (!room.size) rooms.delete(league);
              const n = sessions.get(hash) - 1;
              if (n) sessions.set(hash, n);
              else sessions.delete(hash);
            });
            // Check after joining so no commit slips between the page read and subscription.
            check(ws).catch(() => ws.close(1012));
          });
        } finally { pending--; }
      } catch (error) { reject(error.status === 429 ? 429 : 503); }
    }
    server.on('upgrade', upgrade);
    return () => {
      if (closing) return;
      closing = true;
      bus.off('draft', deliver);
      restart();
      setTimeout(() => { for (const ws of wss.clients) ws.terminate(); }, 1500).unref();
      wss.close();
    };
  }
  return { publish, attach };
}
