// The Redis client never blocks the app: no URL means null, and a dead server means a fast error.
// With TEST_REDIS_URL it also checks a real server.
import assert from 'node:assert/strict';
import { createRedis } from './backend/redis.mjs';
import { metrics, registry, startMetrics } from './backend/metrics.mjs';

assert.equal(createRedis(''), null);
const dead = createRedis('redis://127.0.0.1:1');
const started = Date.now();
await assert.rejects(dead.client.get('x'));
assert(Date.now() - started < 1000, 'a dead Redis fails fast');
assert.equal(dead.ok(), false);
dead.close();

metrics.jobs.inc({ kind: 'waiver', result: 'done' });
assert.match(await registry.metrics(), /playbook_jobs_total\{kind="waiver",result="done"\} 1/);
assert.equal(startMetrics({ port: '' }), null);
const server = startMetrics({ port: '0', host: '127.0.0.1' });
await new Promise((r) => server.once('listening', r));
const at = 'http://127.0.0.1:' + server.address().port;
assert.equal((await fetch(at + '/metrics')).status, 200);
assert.equal((await fetch(at + '/')).status, 404);
server.close();

if (process.env.TEST_REDIS_URL) {
  const redis = createRedis(process.env.TEST_REDIS_URL);
  await new Promise((r) => redis.client.once('ready', r));
  const sub = redis.subscriber(), got = new Promise((r) => sub.once('message', (channel, text) => r(text)));
  await sub.subscribe('pb:test');
  await redis.client.publish('pb:test', 'hello');
  assert.equal(await got, 'hello');
  redis.close();
}
console.log('PASS redis client and metrics', process.env.TEST_REDIS_URL ? 'with a real Redis' : '(no TEST_REDIS_URL)');
