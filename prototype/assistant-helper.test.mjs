import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import { createApi } from './backend/api.mjs';
import { openDatabase } from './backend/db.mjs';
import { createRedis } from './backend/redis.mjs';
import { connect, endpoint, validRequest } from './helper/playbook-helper.mjs';

const request = { type: 'run', id: '1'.repeat(32), provider: 'agy', model: 'gemini-4-neon',
  effort: 'low', system: 'rules', user: 'question' };
assert.ok(validRequest(request));
for (const patch of [{type:'command'}, {tools:[]}, {command:'node'}, {args:[]}, {env:{}}, {path:'x'},
  {extra:null}, {provider:'other'}, {model:'other'}, {effort:'max'}, {user:'x'.repeat(131072)}])
  assert.equal(validRequest({...request,...patch}), false);
for (const site of ['http://site', 'http://localhost.evil', 'https://user@site', 'ws://site'])
  assert.throws(() => endpoint(site));
assert.equal(endpoint('https://site').href, 'wss://site/helper');

const origin = 'http://127.0.0.1:4173';
const db = await openDatabase(':memory:');
const dir = await mkdtemp(join(tmpdir(), 'playbook-helper-'));
const mode = join(dir, 'mode'), pid = join(dir, 'pid');
const env = { PATH: dir, SystemRoot: process.env.SystemRoot, MODE: mode, PIDFILE: pid };
const servers = [], cookies = {}, logs = [];
const url = process.env.TEST_REDIS_URL;
const timeout = setTimeout(() => { throw Error('Helper test timed out'); }, 60000);
async function until(check) {
  for (let n = 0; n < 120; n++) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail('Timed out waiting for ' + check);
}
async function listen() {
  const redis = createRedis(url || '');
  const api = await createApi(db, { origin, redis, devPreviewAuth:true, assistantOptions: {
    readResearch: null, readSnapshot: async () => ({ week: 2, season: 2026, players: [] }),
    getConfig: async () => ({ key: 'disabled', model: 'gemini', thinking: 'low' }),
    invoke: () => assert.fail('Owner provider called'),
  } });
  const server = http.createServer((req,res) => api(req,res,new URL(req.url,origin)));
  servers.push({ server, stop: api.attachDrafts(server), redis });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  if (redis) await until(() => redis.ok());
  return 'http://127.0.0.1:' + server.address().port;
}

try {
  process.env.ASSISTANT_HELPER = 'true';
  process.env.ASSISTANT_HELPER_PROVIDERS = 'agy';
  const fake = process.platform === 'win32' ? 'fake.cjs' : 'agy';
  await writeFile(join(dir, fake), '#!' + process.execPath + '\n' +
    "const fs = require('node:fs');\n" +
    "if(process.argv[2]==='--version') console.log('1.2.3');\n" +
    "else if(process.argv[2]==='models') console.log('gemini-4-neon');\n" +
    "else { process.stdin.resume(); process.stdin.on('end',()=>{\n" +
    "const mode = fs.readFileSync(process.env.MODE,'utf8');\n" +
    "if(mode==='wait'){fs.writeFileSync(process.env.PIDFILE,String(process.pid));setTimeout(()=>{},50000)}\n" +
    "else if(mode==='overflow')process.stdout.write('x'.repeat(2100000));\n" +
    "else console.log(JSON.stringify({result:mode})); }); }", {mode:0o700});
  if (process.platform === 'win32') await writeFile(join(dir,'agy.cmd'), '"%dp0%\\fake.cjs"');
  for (const id of ['a','b']) {
    const token = randomBytes(32).toString('hex');
    cookies[id] = 'pb_session=' + token;
    await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)',id,id+'@example.test','x','USER',1,Date.now());
    await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)',
      createHash('sha256').update(token).digest('hex'),id,Date.now()+3600000);
  }
  const first = await listen(), second = url ? await listen() : first;
  async function call(path, data, user='a', host=first, signal) {
    const res = await fetch(host + '/api/assistant' + path, { method:data?'POST':'GET', signal,
      headers:{cookie:cookies[user],origin,'content-type':'application/json'},body:JSON.stringify(data) });
    return { status:res.status, ...await res.json() };
  }
  assert.equal((await call('/helper/code',{},'anonymous')).status,401);
  for (const [path,headers] of [['/helper',{cookie:cookies.a}],['/helper',{origin}],['/unknown',{}]]) {
    const socket = new WebSocket(first.replace('http:','ws:')+path,{headers});
    await assert.rejects(once(socket,'open'));
  }
  const issue = async () => (await call('/helper/code',{})).code;
  const providers = () => call('/providers');
  const ask = (signal, host, user) => call('',{question:'Explain Playbook projections'},user,host,signal);
  let token;
  const start = credentials => connect(endpoint(second), credentials, { env, save: t => {token=t;}, log:s=>logs.push(s) });
  const invalid = async credentials => assert.equal((await once(start(credentials),'close'))[0],4001);
  const code = await issue();
  const wrong = code.slice(0,-1) + (code.endsWith('0')?'1':'0');
  for (let i=0;i<5;i++) await invalid({code:wrong});
  await invalid({code});
  const expired = await issue();
  await db.run('UPDATE helper_codes SET expires=0');
  await invalid({code:expired});
  const fresh = await issue();
  let ws = start({code:fresh});
  const online = () => until(async () => (await providers()).cliProviders[0]?.usable);
  await online();
  await invalid({code:fresh});
  const info = await providers();
  assert.equal(info.langchain.available,false);
  assert.deepEqual(info.cliProviders.map(p=>p.id),['agy']);
  assert.equal(info.cliProviders[0].version,'1.2.3');
  const id = info.devices[0].id;
  assert.equal((await db.one('SELECT digest FROM helper_devices')).digest, createHash('sha256').update(token).digest('hex'));
  assert.deepEqual((await call('/providers',undefined,'b')).devices,[]);
  await call('/helper/remove',{id},'b');
  assert.equal((await ask(undefined,first,'b')).status,409);
  assert.equal((await call('/providers/select',{mode:'cli',provider:'agy'})).status,200);
  await writeFile(mode,'Personal response');
  assert.equal((await ask()).answer,'Personal response');
  await writeFile(mode,JSON.stringify({offTopic:true,answer:'secret',actions:[{type:'trade'}],chart:{evil:true}}));
  const blocked = await ask();
  assert.equal(blocked.mode,'scope_refusal');
  assert.deepEqual(blocked.actions,[]);
  assert.equal(blocked.chart,null);
  assert.ok(!blocked.answer.includes('secret'));
  assert.equal((await db.one('SELECT count(*) n FROM assistant_usage')).n,0);
  await writeFile(mode,'overflow');
  assert.equal((await ask()).status,503);
  assert.ok(!JSON.stringify(logs).match(/Personal|secret|projections/));

  async function running(controller) {
    await rm(pid,{force:true});
    await writeFile(mode,'wait');
    const result = ask(controller?.signal).catch(e=>e);
    await until(() => readFile(pid,'utf8').catch(()=>false));
    return {result, child:Number(await readFile(pid,'utf8'))};
  }
  const controller = new AbortController();
  const cancelled = await running(controller);
  assert.equal((await ask(undefined,second)).status,429);
  controller.abort();
  assert.equal((await cancelled.result).name,'AbortError');
  await until(() => { try {process.kill(cancelled.child,0); return false;} catch {return true;} });
  await until(async () => !await db.one('SELECT 1 FROM helper_requests'));
  const disconnected = await running();
  ws.terminate();
  assert.equal((await disconnected.result).status,503);
  await until(async () => !(await providers()).devices[0].connected);
  ws = start({token});
  await online();
  const closed = once(ws,'close');
  await call('/helper/remove',{id});
  assert.equal((await closed)[0],4001);
  await invalid({token});
  assert.equal((await ask()).status,503);
  // Run the documented command with an isolated home and only the fake CLI on PATH.
  const child = spawn(process.execPath,['helper/playbook-helper.mjs',second], {
    env:{...env, HOME:dir, USERPROFILE:dir}, windowsHide:true,
  });
  let output = '';
  child.stdout.on('data', chunk=>{output+=chunk;});
  child.stdin.end((await issue())+'\n');
  try {
    await online();
    const device = (await providers()).devices[0];
    const file = join(dir,'.playbook',createHash('sha256').update(endpoint(second).origin).digest('hex')+'.token');
    const saved = await readFile(file,'utf8');
    assert.match(saved,/^[a-f0-9]{64}$/);
    assert.ok(!output.includes(saved));
    const exit = once(child,'exit');
    await call('/helper/remove',{id:device.id});
    await exit;
    await assert.rejects(readFile(file),{code:'ENOENT'});
  } finally { child.kill(); }
  if (url) {
    ws = start({code:await issue()});
    await online();
    const pending = await running();
    if (process.env.TEST_HELPER_EXTERNAL_STOP === '1') console.log('READY TO STOP TEST REDIS');
    else servers[0].redis.client.disconnect();
    const error = await pending.result;
    assert.equal(error.status,503);
    assert.match(error.error,/connection interrupted/i);
  }
  // Signing out everywhere also forgets every paired computer.
  await db.run("INSERT INTO helper_devices(id,user_id,digest,created) VALUES('old','a','old',1)");
  await fetch(first+'/api/auth/logout-all',{method:'POST',headers:{cookie:cookies.a,origin,'content-type':'application/json'},body:'{}'});
  assert.equal((await db.one("SELECT count(*) n FROM helper_devices WHERE user_id='a'")).n,0);
  console.log('PASS helper pairing, isolation, cancellation, guardrails, fake CLI limits and removal',
    url ? 'across two APIs with Redis and outage' : 'in process');
} finally {
  for (const {server,stop,redis} of servers) { stop(); server.close(); redis?.close(); }
  await db.close();
  await rm(dir,{recursive:true,force:true,maxRetries:5});
  clearTimeout(timeout);
}
