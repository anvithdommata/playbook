import assert from 'node:assert/strict';
import http from 'node:http';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
const db=await openDatabase(':memory:');let calls=0;
const api=await createApi(db,{footballFeed:{get:async()=>({season:2025,week:9})},playerResearch:{get:async(id,context)=>{calls++;if(id==='unknown')throw Object.assign(Error('Player not found'),{status:404});return {player:{id},...context,current:{actual:0},history:[]}}}});
const server=http.createServer((req,res)=>api(req,res,new URL(req.url,'http://127.0.0.1')));await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 const root='http://127.0.0.1:'+server.address().port;
 for(const q of ['?week=19','?season=2030','?path=private'])assert.equal((await fetch(root+'/api/players/sl_6804/research'+q)).status,400);
 assert.equal(calls,0);
 const r=await fetch(root+'/api/players/sl_6804/research?season=2026&week=8');assert.equal(r.status,200);assert.equal((await r.json()).current.actual,0);
 assert.equal((await fetch(root+'/api/players/unknown/research')).status,404);
 const current=await (await fetch(root+'/api/players/sl_6804/research')).json();
 assert.equal(current.season,2025);
 assert.equal(current.week,9);
 assert.equal((await fetch(root+'/api/leagues')).status,401);
 assert.equal((await fetch(root+'/api/admin/overview')).status,401);
 console.log('PASS public player research validation, exact identity, zero preserved, private routes still protected');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close()}
