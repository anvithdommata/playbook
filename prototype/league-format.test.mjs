import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {scoreStats} from './backend/league-engine.mjs';
import {specialWeights} from './backend/league-format.mjs';
import {createCatalogIndex} from './backend/catalog-index.mjs';
const db=await openDatabase(':memory:');
const server=http.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`,api=await createApi(db,{origin});
server.on('request',(q,s)=>api(q,s,new URL(q.url,origin)));
for(const [i,id] of ['a','b','outsider'].entries()){
 await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)', id,id+'@example.test','unused','USER',1,Date.now());
 const token=String(i+1).repeat(64);await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)', createHash('sha256').update(token).digest('hex'),id,Date.now()+60000);
}
const cookies={a:'pb_session='+'1'.repeat(64),b:'pb_session='+'2'.repeat(64),outsider:'pb_session='+'3'.repeat(64)};
async function call(path,data,user='a',requestOrigin=origin){const r=await fetch(origin+'/api'+path,{method:data===undefined?'GET':'POST',headers:{Cookie:cookies[user],Origin:requestOrigin,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()};}
try{
 const l=(await call('/leagues',{name:'Format tests'})).body,base='/leagues/'+l.id;
 await call('/leagues/join',{code:l.code},'b');
 let w=(await call(base+'/workspace')).body;assert.equal(Object.keys(w.slots).length,7);assert.deepEqual(w.reserveSlots,{});
 const config={kicker:true,defense:true,irSlots:2};
 assert.equal((await call(base+'/roster-format',config,'b')).status,403);
 assert.equal((await call(base+'/roster-format',{...config,irSlots:'2'})).status,400);
 assert.equal((await call(base+'/roster-format',config)).status,200);
 w=(await call(base+'/workspace')).body;assert.equal(Object.keys(w.startingSlots).length,9);assert.equal(Object.keys(w.slots).length,11);assert.equal(w.rosterLimit,16);assert.deepEqual(w.limits,{maxTeams:12,rosterSize:16});
 (await createCatalogIndex(db)).add([{id:'test_k',position:'K'},{id:'test_def',position:'DEF'}]);
 for(const id of ['allen','gibbs','test_k','test_def'])await db.run('INSERT INTO ownership VALUES(?,?,?)', l.id,id,'a');
 assert.equal((await call(base+'/roster-format',config)).status,409);
 await call(base+'/week-lock',{week:1,locksAt:new Date(Date.now()+600000).toISOString()});
 const reserve=[{player:'allen',slot:'IR1'}];
 assert.equal((await call(base+'/lineup',{week:1,lineup:reserve})).status,400);
 assert.equal((await call(base+'/reserve-authorize',{week:1,player:'allen',reason:'Manager permits reserve placement'},'b')).status,403);
 assert.equal((await call(base+'/reserve-authorize',{week:1,player:'allen',reason:'Manager permits reserve placement'})).status,200);
 assert.equal((await call(base+'/lineup',{week:1,lineup:reserve})).status,200);
 assert.equal((await call(base+'/drop',{player:'allen'})).status,409);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[],expected:[]})).status,409);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[{player:'test_k',slot:'FLEX'}]})).status,400);
 const kz=Object.fromEntries(Object.keys(specialWeights.K).map(k=>[k,0]));
 const dz={...Object.fromEntries(Object.keys(specialWeights.DEF).map(k=>[k,0])),pointsAllowed:0};
 assert.equal(scoreStats(kz,'K'),0);assert.equal(scoreStats({...kz,fg0to39:1,fg40to49:1,fg50plus:1,missedExtraPoints:1},'K'),11);
 for(const bad of [{},{...kz,extraPoints:null},{...kz,extraPoints:'0'},{...kz,extraPoints:-1},{...kz,extraPoints:0.5},{...kz,extraPoints:NaN}])assert.throws(()=>scoreStats(bad,'K'));
 for(const [pa,points] of [[0,10],[1,7],[6,7],[7,4],[13,4],[14,1],[20,1],[21,0],[27,0],[28,-1],[34,-1],[35,-4]])assert.equal(scoreStats({...dz,pointsAllowed:pa},'DEF'),points);
 assert.throws(()=>scoreStats(kz,'DEF'));
 // An IR-only frozen lineup needs no player stat row and contributes zero.
 await db.run('INSERT INTO seasons VALUES(?,?,?,?,?,?)', l.id,2026,1,JSON.stringify(['a','b']),0,0);
 await db.run("INSERT INTO matchups VALUES(?,?,?,?,?)", l.id,1,'a','b','REGULAR');
 await db.run('UPDATE league_weeks SET locks_at=1 WHERE league=?', l.id);
 await db.run('INSERT INTO stat_imports VALUES(?,?,?,?,?,?,?,?)', 's',l.id,1,'isolated test','2026-01-01T00:00:00Z','v',JSON.stringify({test_k:kz}),1);
 await db.run('INSERT INTO active_stats VALUES(?,?,?)', l.id,1,'s');
 const season=(await call(base+'/season')).body;
 assert.equal(season.schedule[0].homeScore,0);assert.equal(season.schedule[0].awayScore,0);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[]})).status,409);
 assert.equal((await call(base+'/reserve-authorize',{week:1,player:'allen',reason:'Another manager authorization'})).status,409);
 assert.equal((await call(base+'/roster-format',config)).status,409);
 assert.equal((await db.one('SELECT slot FROM lineups WHERE league=?', l.id)).slot,'IR1');
 console.log('PASS: optional format authorization/persistence, strict K/DEF stats and bands, explicit reserve authorization, IR zero scoring, stale lineup and frozen records');
}finally{await new Promise(r=>server.close(r));await db.close();}


