import assert from 'node:assert/strict';
import http from 'node:http';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {readPredictionCatalog} from './backend/prediction-inputs.mjs';
const db=await openDatabase(':memory:');let fail=false;
let known;
const api=await createApi(db,{trendingFeed:async()=>{if(fail)throw Error('Sleeper feed unavailable');return {time:1,retrievedAt:'2026-11-10T00:00:00Z',provider:'Sleeper',lookbackHours:24,stale:false,note:'n',adds:[{id:known?String(known.sleeperId):'1',name:'A',position:'WR',count:900},{id:'999999',name:'B',position:'RB',count:5}],drops:[]}}});
known=(await readPredictionCatalog(db)).find(p=>p.sleeperId);
const server=http.createServer((req,res)=>api(req,res,new URL(req.url,'http://127.0.0.1')));
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 const root='http://127.0.0.1:'+server.address().port;
 const r=await fetch(root+'/api/trending'),body=await r.json();
 assert.equal(r.status,200);assert.equal(body.provider,'Sleeper');assert.equal(body.time,undefined);
 if(known)assert.equal(body.adds[0].playbookId,known.id);
 assert.equal(body.adds[1].playbookId,null,'unknown Sleeper IDs are not matched to a Playbook player');
 fail=true;const down=await fetch(root+'/api/trending');assert.equal(down.status,503);assert.match((await down.json()).error,/unavailable/);
 console.log('PASS signed-out trending: Sleeper attribution, catalog-only player links, 503 when Sleeper is down.');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close()}
