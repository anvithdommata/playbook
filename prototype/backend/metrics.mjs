import http from 'node:http';
import client from '@prometheus-io/client';

// Metric names are a contract with infra/ dashboards. Labels must stay few and fixed:
// never a user, league, token or raw URL.
const { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } = client;
export const registry = new Registry();
const add = (Type, name, help, labelNames = [], extra = {}) =>
  new Type({ name: 'playbook_' + name, help, labelNames, registers: [registry], ...extra });
const seconds = [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5, 10];

export const metrics = {
  httpDuration: add(Histogram, 'http_request_duration_seconds', 'API time by route pattern', ['route', 'method', 'status'], { buckets: seconds }),
  httpInFlight: add(Gauge, 'http_in_flight', 'API requests being worked on'),
  httpShed: add(Counter, 'http_shed_total', 'Requests refused with 503 because the server was full'),
  rateLimited: add(Counter, 'rate_limited_total', 'Requests refused with 429', ['scope']),
  cache: add(Counter, 'cache_requests_total', 'Cache lookups', ['cache', 'result']),
  redisUp: add(Gauge, 'redis_up', '1 when Redis answers'),
  dbPool: add(Gauge, 'db_pool_connections', 'Database connections', ['state']),
  wsConnections: add(Gauge, 'ws_connections', 'Open live-draft connections'),
  wsMessages: add(Counter, 'ws_messages_total', 'Live-draft messages', ['direction']),
  pickDelivery: add(Histogram, 'draft_pick_delivery_seconds', 'Pick saved to pick sent to a browser', [], { buckets: seconds }),
  jobs: add(Counter, 'jobs_total', 'League jobs finished', ['kind', 'result']),
  jobDuration: add(Histogram, 'job_duration_seconds', 'League job time', ['kind'], { buckets: seconds }),
  jobLag: add(Histogram, 'job_lag_seconds', 'Deadline to job finished', ['kind'], { buckets: [...seconds, 20, 30, 60] }),
  jobsWaiting: add(Gauge, 'jobs_waiting', 'Jobs in the queue', ['kind', 'state']),
};

/** Metrics get their own port so the public address can never serve them. Off unless METRICS_PORT is set. */
export function startMetrics({ port = process.env.METRICS_PORT, host = process.env.HOST || '127.0.0.1' } = {}) {
  if (!port) return null;
  collectDefaultMetrics({ register: registry, prefix: 'playbook_' });
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/metrics') return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': registry.contentType });
    res.end(await registry.metrics());
  });
  server.listen(Number(port), host);
  return server;
}
