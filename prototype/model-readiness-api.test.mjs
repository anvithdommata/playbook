import {fileURLToPath} from 'node:url';
process.env.MODEL_ARTIFACT_DIR=fileURLToPath(new URL('./test-fixtures/readiness/',import.meta.url));
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {readModelReadiness} from './backend/model-readiness.mjs';
const db=await openDatabase(':memory:');
let calls=0,unavailable=false;
const api=await createApi(db,{modelReadinessReader:context=>{calls++;if(unavailable)throw Error('private path must not leak');return readModelReadiness(context)}});
const server=http.createServer((req,res)=>api(req,res,new URL(req.url,'http://127.0.0.1')));
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const tokens={USER:'3'.repeat(64),ADMIN:'4'.repeat(64)};
for(const role of Object.keys(tokens)){
 await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)', role,role+'@test.invalid','unused',role,1,Date.now());
 await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)', createHash('sha256').update(tokens[role]).digest('hex'),role,Date.now()+60000);
}
const request=(role,suffix='')=>fetch('http://127.0.0.1:'+server.address().port+'/api/admin/model-readiness'+suffix,{headers:role?{Cookie:'pb_session='+tokens[role]}:{}});
try{
 assert.equal((await request()).status,401);
 assert.equal((await request('USER')).status,403);
 assert.equal((await request('ADMIN','?path=private')).status,400);
 assert.equal(calls,0);
 const response=await request('ADMIN'),pack=await response.json();
 assert.equal(response.status,200);assert.equal(pack.diagnosticSnapshot,true);
 assert.equal(pack.week,9);assert.equal(pack.players.length,2);
 assert.equal(pack.summary.outputAvailable,0);assert.equal(calls,1);
 unavailable=true;
 const failure=await request('ADMIN'),body=await failure.json();
 assert.equal(failure.status,503);assert.deepEqual(body,{error:'Model readiness snapshot is unavailable',
  code:'MODEL_READINESS_ARTIFACT_UNAVAILABLE',diagnosticSnapshot:true,
  season:2025,week:9,cutoff:'2025-11-01T23:00:00Z'});
 assert.equal(JSON.stringify(body).includes('private path'),false);
 process.env.MODEL_ARTIFACT_DIR+='/missing';
 const missing=await request('ADMIN');
 assert.equal(missing.status,503);
 assert.deepEqual(await missing.json(),{error:body.error,code:body.code,diagnosticSnapshot:true});
 console.log('PASS ADMIN-only fixed readiness snapshot, 2 identities, no query paths, explicit unavailable and no private error leakage');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close()}
