import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {createCatalogIndex} from './backend/catalog-index.mjs';
const db=await openDatabase(':memory:');
const api=await createApi(db);
await db.exec("INSERT INTO users VALUES('u','a','x','USER',1,0)");
for(const league of ['bad','empty','good','waiver']){
 await db.run("INSERT INTO leagues VALUES(?,?,'u',?,'{}',0)", league,league,league);
 if(league==='waiver')continue;
 const state={status:'ACTIVE',deadline:1,teams:['u'],rounds:1,picks:[],revision:0};
 await db.run('INSERT INTO drafts(league,state) VALUES(?,?)', league,league==='bad'?'broken':JSON.stringify(state));
}
for(const id of (await createCatalogIndex(db)).ids())await db.run("INSERT INTO ownership VALUES('empty',?,'u')", id);
await db.exec("INSERT INTO waiver_runs VALUES('bad',1),('waiver',1)");
await api.tick();
await api.tick();
const count=async sql=>(await db.one('SELECT count(*) n FROM '+sql)).n;
assert.equal(await count("audit WHERE action='worker.failure'"),2);
assert.equal(await count("notifications WHERE kind='draft.stalled'"),1);
assert.equal(await count("ownership WHERE league_id='good'"),1);
assert.equal(await count("waiver_runs WHERE league='waiver'"),0);
const token='b'.repeat(64),origin='http://127.0.0.1:4173';
await db.run("INSERT INTO sessions(hash,user_id,expires) VALUES(?,'u',?)", createHash('sha256').update(token).digest('hex'),Date.now()+60000);
await db.exec("INSERT INTO members VALUES('bad','u',100)");
async function post(action,body){
 const req={method:'POST',headers:{origin,'content-type':'application/json',cookie:'pb_session='+token},
  socket:{remoteAddress:'127.0.0.1'},async *[Symbol.asyncIterator](){yield JSON.stringify(body)}};
 let status;
 await api(req,{writeHead(code){status=code},end(){}},new URL('/api/leagues/bad/'+action,origin));
 assert.equal(status,200);
}
const repaired={status:'PAUSED',teams:['u'],rounds:1,picks:[],revision:0,remaining:1000};
await db.run("UPDATE drafts SET state=? WHERE league='bad'", JSON.stringify(repaired));
await post('draft-control',{action:'resume',revision:0});
await db.exec("UPDATE drafts SET state=jsonb_set(state::jsonb,'{deadline}','1')::text WHERE league='bad'");
await api.tick();
assert.equal(await count("ownership WHERE league_id='bad'"),1);
assert.equal(await count("waiver_runs WHERE league='bad'"),1);
await post('resolve',{});
await db.exec("INSERT INTO waiver_runs VALUES('bad',1)");
await api.tick();
assert.equal(await count("waiver_runs WHERE league='bad'"),0);
await db.close();
console.log('Worker isolation, backoff and stalled draft passed');
