// Run from prototype with Docker. Only the proxy is published.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolve } from 'node:path';

const name = 'pblog-' + process.pid;
const docker = (...args) => execFileSync('docker', args, {
  encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','pipe'],
}).trim();
const ids = [];
function start(service,...args) {
  const id = docker('run','-d','--name',name + '-' + service,'--network',name,'--network-alias',service,...args);
  ids.push(id);
  return id;
}
async function until(check) {
  for (let i=0;i<120;i++) {
    if (await check()) return;
    await sleep(250);
  }
  throw Error('Timed out waiting for ' + check);
}
const dbEnv = 'DATABASE_URL=postgres://postgres:testing@db/postgres';
const url = 'http://127.0.0.1:55452/api/';
docker('network','create',name);
try {
  docker('build','-q','-t',name,'.');
  const db = start('db','--tmpfs','/var/lib/postgresql','-e','POSTGRES_PASSWORD=testing','postgres:18-alpine');
  await until(() => docker('exec',db,'sh','-c','pg_isready -h 127.0.0.1 || true').includes('accepting connections'));
  docker('run','--rm','--name',name+'-migrate','--network',name,'-e',dbEnv,name,'node','scripts/migrate.mjs');
  const app = start('web','-e',dbEnv,'-e','ROLE=web','-e','TRUST_PROXY=1','-e','AUTO_STATS=false',
    '-e','PUBLIC_ORIGIN=https://example.org',name);
  await until(() => docker('logs',app).includes('server.started'));
  const edge = start('edge','-p','127.0.0.1:55452:8080',
    ...['nginx.conf','resolver.conf'].flatMap(file => ['-v',resolve('infra',file)+':/etc/nginx/'+file+':ro']),
    'nginx:stable-alpine');
  await until(() => fetch(url+'live').then(r=>r.ok,()=>false));
  const sql = statement => docker('exec',db,'psql','-U','postgres','-v','ON_ERROR_STOP=1','-c',statement);
  const token = 'f'.repeat(64);
  sql(`INSERT INTO users VALUES('u','u','x','USER',1,0);
    INSERT INTO sessions(hash,user_id,expires) VALUES('${createHash('sha256').update(token).digest('hex')}','u',${Date.now()+60000});
    INSERT INTO leagues VALUES('x','x','u','x','{}',0);
    INSERT INTO members VALUES('x','u',100)`);
  const deadline = await fetch(url+'leagues/x/waiver-deadline',{method:'POST',
    headers:{origin:'https://example.org','content-type':'application/json',cookie:'pb_session='+token},
    body:JSON.stringify({deadline:new Date(Date.now()+60000).toISOString()})});
  assert.equal(deadline.status,200);
  const cause = deadline.headers.get('x-request-id');
  sql('UPDATE waiver_runs SET deadline=1');
  const worker = start('worker','-e',dbEnv,'-e','ROLE=worker','-e','AUTO_STATS=false',
    '-e','PUBLIC_ORIGIN=https://example.org',name);
  await until(() => docker('logs',worker).includes('job.finished'));
  const finish = docker('logs',worker).split('\n').map(line=>JSON.parse(line)).find(x=>x.event==='job.finished');
  assert.equal(finish.requestId,cause);
  assert.equal(finish.attempt,1);
  assert.equal(finish.result,'success');
  console.log('PASS waiver request',cause,'reached worker job',finish.jobId);
  sql('ALTER TABLE users RENAME TO missing_users');
  const spoof = 'a'.repeat(32);
  const response = await fetch(url+'auth/login?token=hidden-query',{method:'POST',
    headers:{origin:'https://example.org','content-type':'application/json','x-request-id':spoof},
    body:JSON.stringify({email:'hidden@example.org',password:'hidden-password'})});
  assert.equal(response.status,500);
  const id = response.headers.get('x-request-id');
  assert.match(id,/^[a-f0-9]{32}$/);
  assert.notEqual(id,spoof);
  assert.equal((await response.json()).requestId,id);
  for (const container of [app,edge]) {
    await until(() => docker('logs',container).includes(id));
    const output = docker('logs',container);
    assert.doesNotMatch(output,/hidden|127\.0\.0\.1|pb_session/);
    const records = output.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
    const line = records.find(row=>row.requestId===id);
    assert.equal(line.status,500);
    if (container === edge) {
      assert(records.every(row=>row.status>=500));
      assert.equal(line.path,'/api/auth/login');
      assert.match(line.upstream_addr,/:4173$/);
      assert(line.upstream_time);
    } else assert.equal(line.event,'http.failed');
    console.log(line);
  }
  console.log('PASS response, app and NGINX agree',id);
} finally {
  for (const id of ids.reverse()) docker('rm','-fv',id);
  docker('network','rm',name);
  docker('image','rm',name);
}
