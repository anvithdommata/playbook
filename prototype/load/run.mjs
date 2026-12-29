// Runs one load test against a fresh copy of the seeded data, on a Docker network with no internet.
// Usage: node load/run.mjs <test> [label]   Env: IMAGE CPUS MEM OUT ONLINE STEPS LOGINS
// WEB=3 WORKERS=2 REDIS=1 NGINX=<nginx.conf> puts several app servers behind the load balancer (needs DB=postgres).
// KILL=worker|web|redis stops that part hard, KILL_AT seconds after the waiver deadline or the test start; RESTART=1 brings it back 15 s later, HANG=1 freezes it instead.
// The soak test runs PARTS x PART_MIN minutes of normal traffic and writes <label>-timeline.json.
// Without DB=postgres it measures the old single-file SQLite version, which needs a pre-Rust Node image.
// DB=postgres runs Postgres in its own container (DBCPUS, POOL) from the SEED volumes made by seed-postgres.mjs.
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const [test, label = test] = process.argv.slice(2), here = path.dirname(fileURLToPath(import.meta.url));
const { IMAGE = 'playbook:baseline', CPUS = '1', MEM = '1g' } = process.env, out = path.resolve(process.env.OUT || path.join(here, 'results'));
mkdirSync(out, { recursive: true });
const docker = (args, quiet) => { const r = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 1e8 }); if (r.status && !quiet) throw Error(r.stderr.slice(-2000)); return r.stdout.trim(); };
const { DB, DBCPUS = '2', POOL = '10', SEED = 'pbseed-pg' } = process.env, PG = DB === 'postgres', DBURL = 'postgres://postgres:load@db:5432/postgres';
const WEB = Number(process.env.WEB || 0), WORKERS = Number(process.env.WORKERS || 0), { NGINX, KILL } = process.env, KILL_AT = Number(process.env.KILL_AT || 3);
const nodes = WEB ? [...Array.from({ length: WEB }, (_, i) => 'pbload-web' + (i + 1)), ...Array.from({ length: WORKERS }, (_, i) => 'pbload-worker' + (i + 1))] : ['pbload-app'];
const parts = [...nodes, ...PG ? ['pbload-db'] : [], ...process.env.REDIS ? ['pbload-redis'] : [], ...WEB ? ['pbload-lb'] : []];
if (WEB && !(PG && NGINX)) throw Error('Several servers need DB=postgres and NGINX=<config file>');
const clean = () => { docker(['rm', '-f', ...docker(['ps', '-aq', '--filter', 'name=^pbload-']).split('\n').filter(Boolean)], true); docker(['volume', 'rm', '-f', 'pbload-run'], true); };
const seed = test === 'waivers' ? 'waivers' : ['draft', 'sockets'].includes(test) ? 'draft' : 'season';
clean();
docker(['volume', 'create', 'pbload-run']);
if (PG) docker(['run', '--rm', '--network', 'none', '-v', `${SEED}-${seed}:/seed:ro`, '-v', 'pbload-run:/data', 'postgres:18-alpine', 'sh', '-c', 'cp -a /seed/. /data/']);
else docker(['run', '--rm', '--network', 'none', '-u', 'root', '-v', 'pbseed:/seed:ro', '-v', 'pbload-run:/app/data', IMAGE, 'sh', '-c', `cp /seed/${seed}.sqlite /app/data/playbook.sqlite && chown -R node:node /app/data`]);
const sql = code => docker(['run', '--rm', '--network', 'none', '-v', 'pbload-run:/app/data', IMAGE, 'node', '--no-warnings', '-e', `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/app/data/playbook.sqlite');${code}`]);
if (PG) {
  docker(['run', '-d', '--name', 'pbload-db', '--network', 'pbload', '--network-alias', 'db', '--cpus', DBCPUS, '--memory', '1g', '-e', 'POSTGRES_PASSWORD=load', '-v', 'pbload-run:/var/lib/postgresql', 'postgres:18-alpine']);
  for (let i = 0; !docker(['exec', 'pbload-db', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], true).includes('accepting'); i++) { if (i > 60) throw Error('Postgres did not start'); await new Promise(r => setTimeout(r, 500)); }
}
const pg = code => docker(['exec', 'pbload-db', 'psql', '-U', 'postgres', '-At', '-c', code]);
const LEAD = 30000;
// The Rust image has curl; the older Node images and the stub have only node.
const HEALTH = `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4173/api/health || node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>console.log(r.status))"`;
// STUB=1 swaps the app for a do-nothing server, to prove the load tester itself can produce the traffic.
const stub = process.env.STUB ? ['node', '-e', "const b='x'.repeat(20000);require('http').createServer((q,r)=>{q.resume();r.end(b)}).listen(4173)"] : [];
// Sign-ins expire when idle, so an old seed would only measure refusals.
const fresh = `UPDATE sessions SET last_seen=${Date.now() - 300000}`;
if (PG) { pg(fresh); pg('VACUUM ANALYZE sessions'); } else sql(`db.exec('${fresh}')`);
const deadline = Date.now() + LEAD;
if (test === 'waivers' && PG) pg(`UPDATE waiver_runs SET deadline=${deadline}`);
else if (test === 'waivers') sql(`db.prepare('UPDATE waiver_runs SET deadline=?').run(${deadline})`);
const samples = {}, timeline = [];
try {
  if (process.env.REDIS) docker(['run', '-d', '--name', 'pbload-redis', '--network', 'pbload', '--network-alias', 'redis', '--cpus', '1', '--memory', '256m', 'redis:8-alpine', 'redis-server', '--save', '', '--maxmemory', '200mb', '--maxmemory-policy', 'noeviction']);
  const extra = (process.env.LIMITS || '').split(' ').filter(Boolean).flatMap(e => ['-e', e]);
  for (const name of nodes) docker(['run', '-d', '--name', name, '--network', 'pbload', '--network-alias', WEB ? (name.includes('worker') ? 'worker' : 'web') : 'app', '--cpus', CPUS, '--memory', MEM, '-e', 'PUBLIC_ORIGIN=https://playbook.test', '-e', 'TRUST_PROXY=1', '-e', 'AUTO_STATS=false', ...extra,
    ...WEB ? ['-e', 'ROLE=' + (name.includes('worker') ? 'worker' : 'web')] : [], ...process.env.REDIS ? ['-e', 'REDIS_URL=redis://redis:6379'] : [], ...PG ? ['-e', 'DATABASE_URL=' + DBURL, '-e', 'PG_POOL_MAX=' + POOL] : ['-v', 'pbload-run:/app/data'], ...stub.length ? ['node:24-alpine', ...stub] : [IMAGE]]);
  for (const name of nodes) for (let i = 0; ; i++) {
    if (docker(['exec', name, 'sh', '-c', HEALTH], true) === '200') break;
    if (i > 40) throw Error('Server did not start: ' + docker(['logs', name], true));
  }
  // k6 plays the tunnel: it passes each simulated person's address in CF-Connecting-IP, so per-address limits stay real.
  const resolver = path.join(out, 'resolver.conf');
  if (WEB) writeFileSync(resolver, readFileSync(path.join(path.dirname(path.resolve(NGINX)), 'resolver.conf'), 'utf8').replace(/set_real_ip_from .*;/, 'set_real_ip_from 0.0.0.0/0;'));
  if (WEB) docker(['run', '-d', '--name', 'pbload-lb', '--network', 'pbload', '--network-alias', 'lb', '--cpus', '2', '-v', `${path.resolve(NGINX)}:/etc/nginx/nginx.conf:ro`, '-v', `${resolver}:/etc/nginx/resolver.conf:ro`, 'nginx:stable-alpine']);
  const pass = ['ONLINE', 'STEPS', 'LOGINS', 'SHARED', 'SOCKETS', 'PARTS', 'PART_MIN'].filter(k => process.env[k]).flatMap(k => ['-e', `${k}=${process.env[k]}`]);
  const k6 = spawn('docker', ['run', '--rm', '-u', 'root', '--network', 'pbload', '-v', `${here}:/load:ro`, '-v', `${out}:/out`, '-e', 'TEST=' + test, '-e', 'LABEL=' + label, ...WEB ? ['-e', 'BASE=http://lb:' + (process.env.LB_PORT || 8080)] : [], ...pass, 'grafana/k6:latest', 'run', '-q', '--no-usage-report', '/load/test.js']);
  let log = '', err = ''; k6.stdout.on('data', d => log += d); k6.stderr.on('data', d => err = (err + d).slice(-3000));
  const stats = spawn('docker', ['stats', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}', ...parts]);
  stats.stdout.on('data', d => { for (const m of String(d).matchAll(/pbload-(\w+) ([\d.]+)% ([\d.]+)([MG])iB/g)) (samples[m[1]] ??= []).push([+m[2], +m[3] * (m[4] === 'G' ? 1024 : 1)]); });
  // SOAK: once a minute, what a leak would show up in. A backup runs halfway, as it does every night.
  const minute = test === 'soak' && setInterval(() => {
    const row = { min: timeline.length + 1, mem: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, Math.round(v.slice(-20).reduce((n, s) => n + s[1], 0) / Math.min(20, v.length))])) };
    try {
      const [connections, waiting, mb] = pg("SELECT (SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()),(SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock'),pg_database_size(current_database())/1048576").split('|').map(Number);
      Object.assign(row, { connections, waiting, databaseMb: mb, redisKeys: Number(docker(['exec', 'pbload-redis', 'redis-cli', 'dbsize']).match(/\d+/)) });
    } catch (e) { row.error = e.message.slice(0, 200); }
    timeline.push(row); writeFileSync(path.join(out, label + '-timeline.json'), JSON.stringify(timeline));
  }, 60000);
  const backup = test === 'soak' && setTimeout(() => {
    const start = Date.now(), b = spawn('docker', ['run', '--rm', '--network', 'pbload', '-e', 'PGHOST=db', '-e', 'PGUSER=postgres', '-e', 'PGDATABASE=postgres', '-e', 'PGPASSWORD=load', '--tmpfs', '/backups', '-v', path.join(here, '../infra/k8s/local/backup.sh') + ':/backup.sh:ro', 'postgres:18-alpine', 'sh', '/backup.sh']);
    b.on('close', code => console.log('backup during the test: exit', code, 'in', Date.now() - start, 'ms, minute', timeline.length));
  }, Number(process.env.PARTS || 8) * Number(process.env.PART_MIN || 15) * 30000);
  const victim = { worker: 'pbload-worker1', web: 'pbload-web1', redis: 'pbload-redis' }[KILL];
  if (victim) setTimeout(() => { docker(process.env.HANG ? ['pause', victim] : ['kill', '-s', 'KILL', victim], true); console.log('killed', victim, test === 'waivers' ? pg("SELECT count(*) FROM audit WHERE action='waiver.resolve'") + ' leagues settled at that moment' : ''); if (process.env.RESTART) setTimeout(() => docker([process.env.HANG ? 'unpause' : 'start', victim], true), 15000); },
    (test === 'waivers' ? Math.max(0, deadline - Date.now()) : 0) + KILL_AT * 1000);
  const code = await new Promise(r => k6.on('close', r)); stats.kill(); clearInterval(minute); clearTimeout(backup);
  if (/"401":/.test(log)) { console.log('INVALID RUN: test users were signed out'); process.exitCode = 1; }
  console.log(log.trim() || err); if (code) console.log('k6 exit', code, err);
  console.log(JSON.stringify({ label, cpus: CPUS, mem: MEM, web: WEB || 1, workers: WORKERS, pool: PG && POOL,
    peak: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, { cpu: Math.max(...v.map(s => s[0])), mem: Math.round(Math.max(...v.map(s => s[1]))) }])),
    alive: Object.fromEntries(parts.map(p => [p, docker(['inspect', '-f', '{{.State.Status}} oom={{.State.OOMKilled}}', p])])), log: nodes.flatMap(n => docker(['logs', n], true).split('\n').slice(-3)) }));
  docker(['stop', '-t', '20', ...nodes]);
  if (test === 'waivers' && PG) console.log(pg(`SELECT json_build_object('status',(SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM claims GROUP BY status) x),
    'leaguesSettled',(SELECT count(*) FROM audit WHERE action='waiver.resolve'),'settleMs',(SELECT max(created)-min(created) FROM audit WHERE action='waiver.resolve'),'lastAfterDeadlineMs',(SELECT max(created)-${deadline} FROM audit WHERE action='waiver.resolve'),
    'failures',(SELECT count(*) FROM audit WHERE action='worker.failure'),'negativeBudgets',(SELECT count(*) FROM members WHERE faab<0),
    'doubleAwards',(SELECT count(*) FROM (SELECT 1 FROM claims WHERE status='WON' GROUP BY league_id,player HAVING count(*)>1) x),
    'wonNotOwned',(SELECT count(*) FROM claims c WHERE status='WON' AND NOT EXISTS(SELECT 1 FROM ownership o WHERE o.league_id=c.league_id AND o.player=c.player AND o.user_id=c.user_id)))`));
  else if (test === 'waivers') console.log(sql(`const g=(q,...a)=>db.prepare(q).get(...a);const f=g("SELECT min(created) a,max(created) b,count(*) n FROM audit WHERE action='waiver.resolve'");console.log(JSON.stringify({status:db.prepare('SELECT status,count(*) n FROM claims GROUP BY status').all(),leaguesSettled:f.n,settleMs:f.b-f.a,failures:g("SELECT count(*) n FROM audit WHERE action='worker.failure'").n,negativeBudgets:g('SELECT count(*) n FROM members WHERE faab<0').n,doubleAwards:g("SELECT count(*) n FROM (SELECT 1 FROM claims WHERE status='WON' GROUP BY league_id,player HAVING count(*)>1)").n,wonNotOwned:g("SELECT count(*) n FROM claims c WHERE status='WON' AND NOT EXISTS(SELECT 1 FROM ownership o WHERE o.league_id=c.league_id AND o.player=c.player AND o.user_id=c.user_id)").n}))`));
} finally { clean(); }
