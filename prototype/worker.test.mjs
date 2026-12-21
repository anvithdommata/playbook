import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {createCatalogIndex} from './backend/catalog-index.mjs';
const db=openDatabase(':memory:');
const api=createApi(db);
db.exec("INSERT INTO users VALUES('u','a','x','USER',1,0)");
for(const league of ['bad','empty','good','waiver']){
 db.prepare("INSERT INTO leagues VALUES(?,?,'u',?,'{}',0)").run(league,league,league);
 if(league==='waiver')continue;
 const state={status:'ACTIVE',deadline:1,teams:['u'],rounds:1,picks:[],revision:0};
 db.prepare('INSERT INTO drafts(league,state) VALUES(?,?)').run(league,league==='bad'?'broken':JSON.stringify(state));
}
for(const id of createCatalogIndex(db).ids())db.prepare("INSERT INTO ownership VALUES('empty',?,'u')").run(id);
db.exec("INSERT INTO waiver_runs VALUES('bad',1),('waiver',1)");
api.tick();
api.tick();
const count=sql=>db.prepare('SELECT count(*) n FROM '+sql).get().n;
assert.equal(count("audit WHERE action='worker.failure'"),2);
assert.equal(count("notifications WHERE kind='draft.stalled'"),1);
assert.equal(count("ownership WHERE league_id='good'"),1);
assert.equal(count("waiver_runs WHERE league='waiver'"),0);
const token='b'.repeat(64),origin='http://127.0.0.1:4173';
db.prepare("INSERT INTO sessions(hash,user_id,expires) VALUES(?,'u',?)")
 .run(createHash('sha256').update(token).digest('hex'),Date.now()+60000);
db.exec("INSERT INTO members VALUES('bad','u',100)");
async function post(action,body){
 const req={method:'POST',headers:{origin,'content-type':'application/json',cookie:'pb_session='+token},
  socket:{remoteAddress:'127.0.0.1'},async *[Symbol.asyncIterator](){yield JSON.stringify(body)}};
 let status;
 await api(req,{writeHead(code){status=code},end(){}},new URL('/api/leagues/bad/'+action,origin));
 assert.equal(status,200);
}
const repaired={status:'PAUSED',teams:['u'],rounds:1,picks:[],revision:0,remaining:1000};
db.prepare("UPDATE drafts SET state=? WHERE league='bad'").run(JSON.stringify(repaired));
await post('draft-control',{action:'resume',revision:0});
db.exec("UPDATE drafts SET state=json_set(state,'$.deadline',1) WHERE league='bad'");
api.tick();
assert.equal(count("ownership WHERE league_id='bad'"),1);
assert.equal(count("waiver_runs WHERE league='bad'"),1);
await post('resolve',{});
db.exec("INSERT INTO waiver_runs VALUES('bad',1)");
api.tick();
assert.equal(count("waiver_runs WHERE league='bad'"),0);
db.close();
console.log('Worker isolation, backoff and stalled draft passed');
