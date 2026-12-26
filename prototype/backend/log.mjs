import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

const context = new AsyncLocalStorage();
const host = hostname();
const valid = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
export const requestId = () => context.getStore()?.requestId;

export function traceRequest(req, res, work) {
  const incoming = req.headers['x-request-id'];
  const id = process.env.TRUST_PROXY === '1' && valid(incoming) ? incoming : randomUUID().replaceAll('-', '');
  res.setHeader?.('X-Request-ID', id);
  return context.run({ requestId: id }, work);
}

export function traceJob({ requestId, kind }, jobId, attempt, work) {
  return context.run({ requestId: valid(requestId) ? requestId : undefined, kind, jobId, attempt }, work);
}

// Only fixed event names, known route patterns and operational counters. Never serialize an error.
export function log(level, event, { route, status, ms, lagMs, count, port, result, kind } = {}) {
  const role = process.env.ROLE || 'all';
  const time = new Date().toISOString();
  const fields = { ...context.getStore(), route, status, ms, lagMs, count, port, result };
  if (kind) fields.kind = kind;
  if ((process.env.LOG_FORMAT || (role === 'all' ? 'pretty' : 'json')) === 'json') {
    console.log(JSON.stringify({ time, level, event, role, host, ...fields }));
  } else {
    const details = Object.entries(fields).filter(([, v]) => v !== undefined).map(([k,v]) => k + '=' + v);
    console.log(time, level, role, host, event, ...details);
  }
}

// Fixed keys only. Keep the first example's context for the whole window.
const windows = new Map();
export function summarize(event, fields, delay = 5000) {
  const pending = windows.get(event);
  if (pending) { pending.count++; return; }
  const summary = { ...fields, count: 1 };
  windows.set(event, summary);
  setTimeout(() => {
    windows.delete(event);
    log('warn', event, summary);
  }, delay).unref();
}

export function availability(service) {
  let healthy = true, next = 0, changes = 0;
  const report = () => {
    if (!healthy) next = Date.now() + 5000;
    log(healthy ? 'info' : 'error', service + (healthy ? '.recovered' : '.unavailable'),
      { count: changes || undefined });
    changes = 0;
  };
  return up => {
    if (up === healthy) return;
    healthy = up;
    // Report the first outage and recovery immediately. Collapse flapping into the final state.
    if (changes) { changes++; return; }
    const delay = next - Date.now();
    if (up || delay <= 0) return report();
    changes = 1;
    setTimeout(report, delay).unref();
  };
}
