import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createApi } from './backend/api.mjs';
import { createCachedSource } from './backend/cached-source.mjs';
import { createCatalogIndex } from './backend/catalog-index.mjs';
import { openDatabase } from './backend/db.mjs';
import { createRateLimit } from './backend/rate-limit.mjs';
import { createRedis } from './backend/redis.mjs';
import { applyDraftEvent, watchDraft } from './dist/live-drafts.js';

const timeout = setTimeout(() => { throw Error('Shared services test timed out'); }, 45000);
const fail = status => { throw Object.assign(Error(), {status}); };
const req = {method:'GET', headers:{}, socket:{remoteAddress:'127.0.0.1'}};
process.env.RATE_LIMIT_API = '2';
process.env.RATE_LIMIT_FLOOD = '4';
const limit = createRateLimit(null, 10, fail);
const hit = token => limit(req, '/api/auth/me', 1, token);
await hit('aa');
await hit('aa');
await assert.rejects(hit('aa'), {status:429});
await hit('bb');
await assert.rejects(hit('cc'), {status:429});
delete process.env.RATE_LIMIT_FLOOD;

// Exercise the browser's actual gap recovery, including the follow-up database read.
const previous = {WebSocket:globalThis.WebSocket, location:globalThis.location};
let fake, reads = 0;
globalThis.WebSocket = class { constructor() { fake = this; } close() {} };
globalThis.location = {href:'http://localhost/'};
const initial = {draft:{revision:1, picks:[]}};
let shown;
const stop = watchDraft({league:'a', initial, mounted:()=>true,
  read:async()=>{reads++; return {draft:{revision:3}};}, render:s=>shown=s, error:fail});
await sleep(10);
fake.onmessage({data:'{"revision":3}'});
await sleep(0);
assert.equal(reads, 1);
assert.equal(shown.draft.revision, 3);
stop();
Object.assign(globalThis, previous);

const db = await openDatabase(':memory:');
const url = process.env.TEST_REDIS_URL;
const clients = [createRedis(url || ''), createRedis(url || '')];
const servers = [];
const cookies = {};
const origin = 'http://127.0.0.1:4173';
async function listen(api, live = false) {
  const server = http.createServer((q,s)=>api(q,s,new URL(q.url, origin)));
  const close = live ? api.attachDrafts(server) : () => {};
  servers.push({server, close});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function call(host, path, data, id='a') {
  const res = await fetch(host + '/api' + path, {
    headers:{cookie:cookies[id], origin, 'content-type':'application/json'},
    method:data ? 'POST' : 'GET', body:JSON.stringify(data)
  });
  const body = await res.json();
  assert.ok(res.ok, JSON.stringify(body));
  return body;
}
const message = async ws => JSON.parse((await once(ws,'message'))[0]);
try {
  for (const id of ['a','b','outside']) {
    const token = randomBytes(32).toString('hex');
    cookies[id] = 'pb_session=' + token;
    await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)',id,id+'@example.test','x','USER',1,Date.now());
    await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)',
      createHash('sha256').update(token).digest('hex'),id,Date.now()+3600000);
  }
  const peer = url ? {...db} : db;
  const index = await createCatalogIndex({...db});
  await db.exec("INSERT INTO catalog_versions(provider,version) VALUES('test','v'); INSERT INTO player_catalog VALUES('remote','Remote','RB','NYG',1)");
  await index.refresh(true);
  assert.equal(index.position('remote'),'RB');
  let notified = false;
  await assert.rejects(db.transaction(()=>{ db.afterCommit(()=>notified=true); throw Error('rollback'); }));
  assert.equal(notified,false);

  if (url) {
    for (const client of clients) if (!client.ok()) await once(client.client,'ready');
    let loads = 0;
    const name = 'test:' + randomUUID();
    const sources = clients.map(redis=>createCachedSource({redis,name,ttl:()=>30000,
      load:async()=>{ loads++; await sleep(100); return 'one'; }}));
    const results = await Promise.all(sources.map(s=>s.get()));
    assert.deepEqual(results.map(r=>r.data),['one','one']);
    assert.equal(loads,1);
    const hosts = [];
    for (const redis of clients) hosts.push(await listen(await createApi(db,{redis})));
    const status = async host => {
      const res = await fetch(host+'/api/auth/me',{headers:{cookie:cookies.outside}});
      await res.text();
      return res.status;
    };
    assert.equal(await status(hosts[0]),200);
    assert.equal(await status(hosts[1]),200);
    assert.equal(await status(hosts[0]),429);
    console.log('PASS shared session limit and single upstream fetch');
  }
  delete process.env.RATE_LIMIT_API;
  const a = await createApi(db,{redis:clients[0]});
  const b = await createApi(peer,{redis:clients[1]});
  const first = await listen(a), second = await listen(b,true);
  const league = await call(first,'/leagues',{name:'Draft'});
  await call(first,'/leagues/join',{code:league.code},'b');
  const path = '/leagues/'+league.id;
  const connect = (cookie=cookies.b, site=origin) => new WebSocket(
    second.replace('http:', 'ws:') + '/ws?league=' + league.id, {origin:site,headers:{cookie}});
  const denied = async (cookie, site, status) => {
    const ws = connect(cookie,site);
    const [,res] = await once(ws,'unexpected-response');
    res.resume();
    assert.equal(res.statusCode,status);
  };
  if (url) while (!Number(await clients[0].client.pubsub('numpat'))) await sleep(25);
  await denied('',origin,401);
  await denied(cookies.b,'https://bad.example',403);
  await denied(cookies.outside,origin,403);
  let ws = connect();
  assert.deepEqual(await message(ws),{sync:0});
  async function action(route, body) {
    const event = message(ws);
    await call(first,path+route,body);
    return event;
  }
  const start = await action('/draft-start',{rounds:1,clock:10});
  const state = applyDraftEvent({draft:null},start);
  assert.equal(state.draft.revision,1);
  await call(first,path+'/draft-queue',{players:['jackson']},'b');
  const pick = await action('/draft-pick',{revision:1,player:'allen'});
  assert.equal(applyDraftEvent(state,pick).draft.picks[0].player,'allen');
  assert.equal(pick.revision,2);
  assert.doesNotMatch(JSON.stringify(pick),/queue|jackson|bid/);
  const pause = await action('/draft-control',{revision:2,action:'pause'});
  assert.equal(pause.status,'PAUSED');
  assert.equal((await action('/draft-control',{revision:3,action:'resume'})).revision,4);
  if (url) {
    const closed = once(ws,'close');
    if (process.env.TEST_REDIS_MANUAL) {
      console.log('Ready for Redis stop');
      await once(clients[1].client,'close');
    } else {
      for (const r of clients) r.client.disconnect();
    }
    assert.equal((await closed)[0],1012);
    assert.equal((await call(second,path+'/draft-state')).draft.revision,4);
    console.log('PASS API during outage, ready for Redis restart');
    for (const r of clients) {
      if (!process.env.TEST_REDIS_MANUAL) await r.client.connect();
      if (!r.ok()) await once(r.client,'ready');
    }
    await sleep(250);
    ws = connect();
    assert.deepEqual(await message(ws),{sync:4});
  }
  assert.equal((await action('/draft-control',{revision:4,action:'pause'})).revision,5);
  const undo = await action('/draft-control',{revision:5,action:'undo'});
  assert.equal(undo.count,0);
  assert.equal(applyDraftEvent({draft:{revision:5,picks:[pick.pick]}},undo).draft.picks.length,0);
  await action('/draft-control',{revision:6,action:'resume'});
  await action('/draft-pick',{revision:7,player:'allen'});
  const draft = (await call(first,path+'/draft-state')).draft;
  draft.deadline = 1;
  await db.run('UPDATE drafts SET state=? WHERE league=?',JSON.stringify(draft),league.id);
  const auto = message(ws);
  await a.tick();
  const last = await auto;
  assert.equal(last.revision,9);
  assert.equal(last.pick.automatic,true);
  assert.equal(last.status,'COMPLETE');

  const closed = once(ws,'close');
  servers.at(-1).close();
  assert.equal((await closed)[0],1012);
  console.log('PASS draft access, board updates, worker autopick, shutdown, gap reload and catalog refresh',url?'with Redis':'offline');
} finally {
  for (const {server,close} of servers) { close(); server.close(); }
  for (const r of clients) r?.close();
  await db.close();
  clearTimeout(timeout);
}
