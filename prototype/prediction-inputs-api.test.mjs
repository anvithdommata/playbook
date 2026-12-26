import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
const tokens={USER:'1'.repeat(64),ADMIN:'2'.repeat(64)};
const db=await openDatabase(':memory:');let calls=0;
const api=await createApi(db,{footballFeed:{get:async()=>{calls++;return null}}});
const server=http.createServer((req,res)=>api(req,res,new URL(req.url,'http://127.0.0.1')));await new Promise(r=>server.listen(0,'127.0.0.1',r));const root='http://127.0.0.1:'+server.address().port;
for(const role of ['USER','ADMIN']){await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)', role,role+'@test.invalid','unused',role,1,Date.now());await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)', createHash('sha256').update(tokens[role]).digest('hex'),role,Date.now()+60000)}
const request=(suffix,role)=>fetch(root+'/api/admin/prediction-inputs'+suffix,{headers:role?{Cookie:'pb_session='+tokens[role]}:{}});
try{assert.equal((await request('')).status,401);assert.equal((await request('','USER')).status,403);assert.equal(calls,0);assert.equal((await request('?week=19','ADMIN')).status,400);assert.equal(calls,0);const response=await request('?season=2026&week=8','ADMIN');assert.equal(response.status,200);const pack=await response.json();assert.equal(pack.schema,'playbook.prediction-inputs.v1');assert.equal(pack.summary.modelReady,0);assert.equal(calls,1);assert.equal((await request('','ADMIN')).status,503);console.log('PASS: prediction-input API requires ADMIN, validates slate before provider access, and exports an honest incomplete pack.');}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close()}
