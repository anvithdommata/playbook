import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from './backend/api.mjs';
import { openDatabase } from './backend/db.mjs';
import { jobId, retryDelay, startLeagueJobs } from './backend/league-jobs.mjs';
import { registry } from './backend/metrics.mjs';
import { createRedis } from './backend/redis.mjs';

const row = { kind: 'autopick', league: 'secret:id', deadline: 1 };
assert.deepEqual([1, 2, 3, 4].map(retryDelay), [1000, 5000, 15000, -1]);
assert(!jobId(row).includes(':'));
assert.notEqual(jobId(row), jobId({ ...row, deadline: 2 }));
assert.notEqual(jobId(row), jobId({ ...row, kind: 'waiver' }));

const db = await openDatabase(':memory:');
try {
  let draining = false;
  const web = await createApi(db, { role: 'web', draining: () => draining, maxInFlight: 1 });
  const worker = await createApi(db, { role: 'worker' });
  async function get(api, path) {
    let status;
    await api({ method: 'GET', headers: {} }, { writeHead(n) { status = n; }, end() {} },
      new URL('/api/' + path, 'http://localhost'));
    return status;
  }
  assert.equal(await get(web, 'health'), 200);
  assert.equal(await get(worker, 'health'), 503);
  assert.equal(await get(worker, 'ready'), 200);
  assert.equal(await get(worker, 'catalog'), 404);
  const origin = 'http://127.0.0.1:4173';
  const gate = Promise.withResolvers();
  const pending = web({ method: 'POST', headers: { origin, 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { await gate.promise; yield '{}'; } },
    { writeHead() {}, end() {} }, new URL('/api/auth/login', origin));
  assert.equal(await get(web, 'leagues/secret/season'), 503);
  assert.equal(await get(web, 'unknown-secret'), 503);
  gate.resolve();
  await pending;
  draining = true;
  assert.equal(await get(web, 'ready'), 503);
  assert.equal(await get(web, 'live'), 200);
  const output = await registry.metrics();
  assert.match(output, /route="\/api\/leagues\/:id\/season"/);
  assert.match(output, /route="other"/);
  assert.doesNotMatch(output, /secret/);
  assert.match(output, /playbook_http_shed_total 2/);
  assert.match(output, /playbook_http_in_flight 0/);

  const jobs = startLeagueJobs(worker.engine, null);
  await db.exec("INSERT INTO leagues VALUES('x','x',NULL,'x','{}',0); INSERT INTO waiver_runs VALUES('x',2)");
  const [due] = await worker.engine.findDue();
  await worker.engine.runLeague({ ...due, deadline: 1 });
  assert.deepEqual(await worker.engine.findDue(), [due]);
  await jobs.tick();
  await jobs.close();
  assert.deepEqual(await worker.engine.findDue(), []);
  assert.equal(await worker.engine.runLeague(due), undefined);
  console.log('PASS role health, metrics labels, retry delays, stale deadline and direct settlement');
} finally { await db.close(); }

async function checkServer(role, database) {
  const sockets = [0, 1].map(() => createServer().listen(0, '127.0.0.1'));
  await Promise.all(sockets.map(s => once(s, 'listening')));
  const [port, metricsPort] = sockets.map(s => s.address().port);
  await Promise.all(sockets.map(s => new Promise(resolve => s.close(resolve))));
  // Windows kill() bypasses JS signal handlers. Trigger the same handler over IPC.
  const script = "await import('./server.mjs');process.once('message',()=>{process.disconnect();process.emit('SIGTERM')})";
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    env: { ...process.env, ROLE: role, DATABASE_URL: database, REDIS_URL: process.env.TEST_REDIS_URL,
      AUTO_STATS: 'false', HOST: '127.0.0.1', PORT: port, METRICS_PORT: metricsPort },
  });
  const exit = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 22000);
  try {
    await Promise.race([once(child.stdout, 'data'), exit]);
    const get = path => fetch('http://127.0.0.1:' + port + path);
    for (const path of ['/api/live', '/api/ready', '/api/health']) assert.equal((await get(path)).status, 200);
    assert.equal((await get('/')).status, role === 'web' ? 200 : 404);
    assert.equal((await get('/api/catalog')).status, role === 'web' ? 200 : 404);
    const metrics = await fetch('http://127.0.0.1:' + metricsPort + '/metrics');
    assert.match(await metrics.text(), /playbook_http_request_duration_seconds_count/);
    const start = Date.now();
    child.send('stop');
    assert.deepEqual(await exit, [0, null]);
    assert(Date.now() - start < 14000);
    console.log(role, 'health, routes and metrics passed, shutdown', Date.now() - start, 'ms');
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
  }
}

if (process.env.TEST_REDIS_URL && process.env.TEST_DATABASE_URL) {
  const url = new URL(process.env.TEST_DATABASE_URL);
  const admin = await openDatabase(url.href, { migrations: 'none' });
  const name = 'jobs_' + randomUUID().replaceAll('-', '');
  url.pathname = '/' + name;
  await admin.exec('CREATE DATABASE ' + name);
  const redis = createRedis(process.env.TEST_REDIS_URL);
  const queue = new Queue('autopick', { prefix: 'pb', connection: redis.queue() });
  const broken = jobId({ kind: 'autopick', league: name, deadline: 0 });
  let pool, jobs;
  try {
    pool = await openDatabase(url.href, { migrations: 'apply' });
    for (const role of ['web', 'worker']) await checkServer(role, url.href);
    const api = await createApi(pool);
    jobs = startLeagueJobs(api.engine, redis, pool.poolStats().max);
    const until = async (check, ms = 5000) => {
      const end = Date.now() + ms;
      while (!await check()) {
        assert(Date.now() < end, 'timeout: ' + check);
        await sleep(25);
      }
    };
    await until(() => redis.ok());
    await pool.exec("INSERT INTO users VALUES('u','u','x','USER',1,0); INSERT INTO leagues VALUES('x','x','u','x','{}',0)");
    const draft = { status: 'ACTIVE', deadline: Date.now(), clock: 1, teams: ['u'], rounds: 2, picks: [], revision: 0 };
    await pool.run("INSERT INTO drafts(league,state) VALUES('x',?)", JSON.stringify(draft));
    const [first] = await api.engine.findDue();
    await jobs.tick();
    const revision = async () => JSON.parse((await pool.one("SELECT state FROM drafts WHERE league='x'")).state).revision;
    await until(async () => await revision() === 1);
    console.log('First queued autopick lag', Date.now() - draft.deadline, 'ms');
    await sleep(1050);
    assert.equal(await api.engine.runLeague(first), undefined);
    await jobs.tick();
    await until(async () => await revision() === 2);
    await until(async () => !await redis.client.exists('pb:autopick:' + jobId(first)));
    assert.equal((await pool.one("SELECT count(*) n FROM audit WHERE action='draft.pick'")).n, 2);
    await pool.run("INSERT INTO drafts(league,state) VALUES(?,'bad')", name);
    await jobs.tick();
    await until(async () => await queue.getJobState(broken) === 'failed', 30000);
    assert.equal((await pool.one("SELECT count(*) n FROM audit WHERE action='worker.failure'")).n, 1);
    console.log('PASS queued successive picks, cleanup, exhausted retries and failure audit');

    await jobs.close();
    const busy = { kind: 'autopick', league: name + '-busy', deadline: Date.now() };
    let runs = 0;
    jobs = startLeagueJobs({
      findDue: async () => runs ? [] : [busy],
      runLeague: async () => { if (++runs === 1) throw Object.assign(Error('busy'), { status: 503 }); return true; },
      recordFailure: async () => assert.fail('A busy database is not a league failure'),
    }, redis);
    await jobs.tick();
    await until(async () => await queue.getJobState(jobId(busy)) === 'delayed');
    assert.equal((await queue.getJob(jobId(busy))).attemptsMade, 0);
    await until(async () => runs === 2 && !await queue.getJob(jobId(busy)), 9000);
    console.log('PASS a busy database delays the job without using a retry');
  } finally {
    await jobs?.close();
    await queue.remove(broken);
    await queue.close();
    redis.close();
    await pool?.close();
    await admin.exec('DROP DATABASE ' + name);
    await admin.close();
  }
}
