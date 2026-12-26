// node scripts/crash-test.mjs [leagues]. Uses only fresh disposable Docker containers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import pg from 'pg';
import { openDatabase } from '../backend/db.mjs';

const leagues = Number(process.argv[2] || 200);
assert(Number.isSafeInteger(leagues) && leagues >= 8);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true }).trim();
const containers = [];
async function start(name, port, ...args) {
  // Docker can reassign an automatically published port when the container restarts.
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const hostPort = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const id = docker('run', '-d', '--name', 'pbcrash-' + name + '-' + process.pid,
    ...process.env.CRASH_CPUSET ? ['--cpuset-cpus', process.env.CRASH_CPUSET] : [],
    '-p', '127.0.0.1:' + hostPort + ':' + port, ...args);
  containers.push(id);
  return { id, port: hostPort };
}
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(50);
  }
  throw Error('Timed out waiting for ' + check);
}

async function seed(db) {
  await db.exec(`
    TRUNCATE users, audit, notifications, waiver_runs CASCADE;
    INSERT INTO users SELECT 'u'||i,'u'||i,'x','USER',1,0 FROM generate_series(1,12) i;
    INSERT INTO leagues SELECT 'l'||i,'League','u1','code'||i,'{}',0 FROM generate_series(1,${leagues}) i;
    INSERT INTO members SELECT l.id,u.id,100 FROM leagues l CROSS JOIN users u;
    INSERT INTO claims(id,league_id,user_id,player,bid,status,created,priority)
      SELECT league_id||'-'||user_id||'-'||p,league_id,user_id,'p'||p,
        substring(user_id from 2)::int,'PENDING',p,p
      FROM members CROSS JOIN generate_series(1,3) p;`);
}

async function verify(db) {
  const count = async sql => (await db.one('SELECT count(*) n FROM ' + sql)).n;
  assert.equal(await count("claims WHERE status='WON'"), leagues * 3);
  assert.equal(await count("claims WHERE status='LOST'"), leagues * 33);
  assert.equal(await count(`leagues l WHERE (SELECT count(*) FROM audit
    WHERE league=l.id AND action='waiver.resolve')<>1`), 0);
  assert.equal(await count(`members WHERE faab<0 OR faab<>CASE WHEN user_id='u12' THEN 64 ELSE 100 END`), 0);
  assert.equal(await count('(SELECT league_id,player FROM ownership GROUP BY 1,2 HAVING count(*)>1) dup'), 0);
  assert.equal(await count(`claims c WHERE status='WON' AND NOT EXISTS
    (SELECT 1 FROM ownership o WHERE (o.league_id,o.player,o.user_id)=(c.league_id,c.player,c.user_id))`), 0);
  assert.equal(await count(`claims c LEFT JOIN (
    SELECT league,owner,detail::jsonb->>'player' player,detail::jsonb->>'status' status,count(*) n
    FROM notifications WHERE kind='waiver.result' GROUP BY 1,2,3,4
  ) r ON (c.league_id,c.user_id,c.player,c.status)=(r.league,r.owner,r.player,r.status)
    WHERE r.n IS DISTINCT FROM 1`), 0);
}

async function scenario(fault, db, database, redis) {
  await seed(db);
  const workers = [], blocker = new pg.Client({ connectionString: database });
  await blocker.connect();
  try {
    for (const name of ['worker1', 'worker2']) {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, ROLE: 'worker', WORKER_CONCURRENCY: '4', PORT: '0', METRICS_PORT: '', AUTO_STATS: 'false',
          DATABASE_URL: database + '?application_name=' + name, REDIS_URL: 'redis://127.0.0.1:' + redis.port },
      });
      workers.push(child);
      let ready = false;
      child.stdout.on('data', data => { if (String(data).includes('server.started')) ready = true; });
      await until(() => ready);
    }
    await sleep(1100);
    // Hold both workers inside real transactions, before either can write a result.
    await blocker.query('BEGIN; LOCK TABLE claims IN ACCESS EXCLUSIVE MODE');
    const start = Date.now();
    await db.run('INSERT INTO waiver_runs SELECT id,?::bigint FROM leagues', start);
    await until(async () => (await db.one(`SELECT count(DISTINCT application_name) n FROM pg_stat_activity
      WHERE application_name IN ('worker1','worker2') AND wait_event_type='Lock' AND query LIKE '%FROM claims%'`)).n === 2);
    assert(Number(docker('exec', redis.id, 'redis-cli', 'LLEN', 'pb:waiver:active')) >= 2);
    const injected = Date.now() - start;
    if (fault === 'SIGKILL') workers[0].kill('SIGKILL');
    if (fault === 'Redis') docker('kill', redis.id);
    if (fault === 'Postgres') {
      const cut = await db.all(`SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity
        WHERE application_name IN ('worker1','worker2')`);
      assert(cut.length >= 2 && cut.every(r => r.ok));
    }
    await blocker.query('COMMIT');
    const remaining = async () => {
      assert(workers.slice(fault === 'SIGKILL' ? 1 : 0).every(w => w.exitCode === null && !w.signalCode), 'worker exited');
      return (await db.one('SELECT count(*) n FROM waiver_runs')).n;
    };
    if (fault === 'Redis') {
      // More than the six already active jobs must finish while Redis is offline.
      await until(async () => await remaining() < leagues - 6);
      docker('start', redis.id);
    }
    await until(async () => await remaining() === 0, 120000);
    const elapsed = Date.now() - start;
    await sleep(1200);
    await verify(db);
    if (fault === 'Redis') {
      await sleep(2500);
      await db.exec("INSERT INTO leagues VALUES('probe','probe','u1','probe','{}',0); INSERT INTO waiver_runs VALUES('probe',1)");
      await until(async () => await remaining() === 0);
      assert(Number(docker('exec', redis.id, 'redis-cli', 'GET', 'pb:waiver:id')) > 0, 'queue resumed after Redis restart');
    }
    assert(workers.slice(fault === 'SIGKILL' ? 1 : 0).every(w => w.exitCode === null && !w.signalCode));
    console.log(fault, leagues, 'leagues', leagues * 36, 'claims, fault at', injected, 'ms, settled in', elapsed, 'ms, all checks passed');
  } finally {
    await blocker.end();
    await Promise.all(workers.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }));
  }
}

try {
  const postgres = await start('pg', 5432, '-e', 'POSTGRES_PASSWORD=test', 'postgres:18-alpine');
  const redis = await start('redis', 6379, 'redis:8-alpine', 'redis-server', '--save', '', '--appendonly', 'no');
  const database = 'postgres://postgres:test@127.0.0.1:' + postgres.port + '/postgres';
  await until(async () => {
    const client = new pg.Client({ connectionString: database });
    try { await client.connect(); return true; } catch { return false; } finally { await client.end(); }
  });
  const db = await openDatabase(database, { migrations: 'apply' });
  try {
    for (const fault of ['SIGKILL', 'Redis', 'Postgres']) await scenario(fault, db, database, redis);
  } finally { await db.close(); }
} finally {
  for (const id of containers.reverse()) docker('rm', '-fv', id);
}
