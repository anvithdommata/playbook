import { randomBytes } from 'node:crypto';

export const nonce = () => randomBytes(16).toString('hex');
export const unavailable = (message = 'Computer disconnected. Restart the helper and refresh providers.', status = 503) =>
  Object.assign(Error(message), { safe: true, status });

const prefix = 'pb:helper:';
const outage = () => unavailable('Computer connection interrupted. Reconnect and try again.');

export function createRouter(db, redis) {
  const host = nonce(), sockets = new Map(), waiting = new Map();
  const sub = redis?.subscriber();
  let ready = !redis, closed = false;

  async function send(target, id, message) {
    if (!ready) throw outage();
    if (target === host) return deliver(id, message);
    if (!redis || !await redis.client.publish(prefix + target + ':' + id, JSON.stringify(message)))
      throw unavailable();
  }

  function finish(ws, text) {
    const task = ws.task;
    if (!task) return;
    ws.task = null;
    clearTimeout(task.timer);
    send(task.from, task.id, { type: 'result', text }).catch(() => {});
  }

  async function deliver(id, m) {
    if (m.type === 'result') return waiting.get(id)?.(m.text);
    const ws = sockets.get(m.connection);
    if (m.type === 'remove') return ws?.close(4001);
    if (m.type === 'cancel') {
      if (ws?.task?.id === id) {
        if (ws.task.sent) ws.send(JSON.stringify({ type: 'cancel', id }));
        else finish(ws);
      }
      return;
    }
    if (m.type !== 'run') return;
    // Recheck the binding after routing, including races with removal or a new login.
    if (!ws || ws.user !== m.user || ws.readyState !== 1 || ws.task)
      return send(m.from, id, { type: 'result' });
    ws.task = { from: m.from, id, timer: setTimeout(() => ws.terminate(), 46000) };
    const allowed = await db.one('SELECT 1 FROM helper_devices d JOIN helper_requests r ON r.user_id=d.user_id ' +
      'WHERE d.connection=? AND d.user_id=? AND r.request=?', m.connection, m.user, id).catch(() => null);
    if (ws.task?.id !== id) return;
    if (!allowed || ws.readyState !== 1 || Date.now() >= m.deadline) return finish(ws);
    ws.task.sent = true;
    ws.send(JSON.stringify({ ...m.prompt, type: 'run', id }));
  }

  function interrupt() {
    ready = false;
    for (const done of waiting.values()) done(null, outage());
    for (const ws of sockets.values()) ws.terminate();
  }
  async function subscribe() {
    if (closed || !redis.ok() || sub.status !== 'ready') return;
    try {
      await sub.psubscribe(prefix + host + ':*');
      ready = !closed && redis.ok() && sub.status === 'ready';
    } catch { interrupt(); }
  }
  if (sub) {
    sub.on('pmessage', (_, channel, text) => {
      try { deliver(channel.split(':').at(-1), JSON.parse(text)).catch(() => {}); } catch {}
    });
    for (const client of [redis.client, sub]) {
      client.on('ready', subscribe);
      client.on('close', interrupt);
    }
  }

  async function request(device, prompt, signal) {
    const { user_id: user, connection, host: target } = device;
    const id = nonce(), deadline = Date.now() + 45000;
    if (!ready) throw outage();
    // A crashed API process must not leave a permanent reservation.
    const held = await db.one(
      'INSERT INTO helper_requests VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET request=excluded.request,' +
      'expires=excluded.expires WHERE helper_requests.expires<=? RETURNING request', user, id, deadline + 3000, Date.now());
    if (!held) throw unavailable('Your previous assistant request is still running.', 429);
    let timer, abort, cancellation, grace;
    try {
      if (signal?.aborted) throw unavailable('Request cancelled.');
      return await new Promise((resolve, reject) => {
        const done = (text, error) => {
          if (!waiting.delete(id)) return;
          if (cancellation) reject(cancellation);
          else if (text) resolve({ text });
          else reject(error || unavailable('Helper disconnected or the CLI failed. Check your computer.'));
        };
        waiting.set(id, done);
        abort = () => {
          if (cancellation) return;
          cancellation = signal?.aborted ? unavailable('Request cancelled.') : unavailable('Helper timed out.', 504);
          // Keep the reservation until the helper confirms the child stopped.
          grace = setTimeout(() => done(), 1500);
          send(target, id, { type: 'cancel', connection }).catch(() => done());
        };
        signal?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
        send(target, id, { type: 'run', connection, user, prompt, from: host, deadline })
          .catch(() => done(null, outage()));
      });
    } finally {
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', abort);
      await db.run('DELETE FROM helper_requests WHERE user_id=? AND request=?', user, id);
    }
  }

  return {
    host, sockets, finish, request, ready: () => ready,
    remove: device => send(device.host, nonce(), { type: 'remove', connection: device.connection }),
    close() {
      closed = true;
      interrupt();
      redis?.client.off('ready', subscribe);
      redis?.client.off('close', interrupt);
      sub?.disconnect();
    },
  };
}
