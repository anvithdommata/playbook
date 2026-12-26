import { metrics } from './metrics.mjs';

export function observeRequest(method, route, status, start) {
  if (route.startsWith('/api/leagues/') && route !== '/api/leagues/join') route = '/api/leagues/:id/' + route.slice(route.lastIndexOf('/') + 1);
  else if (route.startsWith('/api/players/')) route = '/api/players/:id/research';
  else if (route.startsWith('/api/stats/')) route = '/api/stats/:id';
  if (!['GET', 'POST', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH'].includes(method)) method = 'other';
  metrics.httpInFlight.dec();
  metrics.httpDuration.observe({ method, route, status: String(status) }, (performance.now() - start) / 1000);
}

export function monitorConnections(db, redis) {
  async function sample() {
    const pool = db.poolStats?.();
    if (pool) {
      if (!pool.waiting && pool.active < pool.max) void db.probe();
      for (const state of ['active', 'idle', 'waiting', 'max']) metrics.dbPool.set({ state }, pool[state]);
    }
    let up = false;
    if (redis?.ok()) {
      up = await redis.client.ping().catch(() => false);
      redis.report(!!up);
    }
    metrics.redisUp.set(up ? 1 : 0);
  }
  sample();
  return setInterval(sample, 2000).unref();
}
