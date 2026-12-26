import assert from 'node:assert/strict';
import http from 'node:http';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
const db=await openDatabase(':memory:');let calls=0;
const api=await createApi(db,{footballFeed:{get:async()=>{calls++;return {season:2026,week:8,games:[],actuals:[{id:'6804',points:0}],projections:[],retrievedAt:'2026-10-30T00:00:00Z'}}}});
const server=http.createServer((req,res)=>api(req,res,new URL(req.url,'http://127.0.0.1')));
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 const root='http://127.0.0.1:'+server.address().port;
 const r=await fetch(root+'/api/football/public'),body=await r.json();
 assert.equal(r.status,200);assert.equal(body.actuals[0].points,0);assert.equal(calls,1);
 assert.ok(Array.isArray(body.identities));
 assert.ok(body.identities.every(p=>['CAR','GB'].includes(p.team)&&Object.keys(p).every(k=>['id','sleeperId','position','team'].includes(k))));
 assert.equal((await fetch(root+'/api/admin/model-readiness')).status,401);
 assert.equal((await fetch(root+'/api/leagues')).status,401);
 console.log('PASS public NFL reference feed permits signed-out viewing and preserves account/admin gates.');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close()}
