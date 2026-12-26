import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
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
 const l=(await call('/leagues',{name:'Persistent league'})).body,base='/leagues/'+l.id;
 await call('/leagues/join',{code:l.code},'b');
 assert.equal((await call(base+'/workspace',undefined,'outsider')).status,404);
 assert.equal((await call(base+'/messages',{text:'attack'},'a','https://evil.invalid')).status,403);
 for(const [id,owner] of [['allen','a'],['gibbs','a'],['jackson','b'],['cook','b']])await db.run('INSERT INTO ownership VALUES(?,?,?)', l.id,id,owner);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[]})).status,409);
 assert.equal((await call(base+'/week-lock',{week:1,locksAt:new Date(Date.now()+3600000).toISOString()},'b')).status,403);
 assert.equal((await call(base+'/week-lock',{week:1,locksAt:new Date(Date.now()+3600000).toISOString()})).status,200);
 assert.equal((await call(base+'/week-lock',{week:1,locksAt:new Date(Date.now()+7200000).toISOString()})).status,409);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[{player:'allen',slot:'RB1'}]})).status,400);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[{player:'jackson',slot:'QB'}]})).status,400);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[{player:'allen',slot:'QB'},{player:'gibbs',slot:'FLEX'}]})).status,200);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[{player:'allen',slot:'QB'},{player:'allen',slot:'FLEX'}]})).status,400);
 assert.equal((await call(base+'/workspace')).body.lineup.length,2,'invalid writes must leave lineup intact');
 assert.equal((await call(base+'/lineup',{week:1,lineup:[],expected:[]})).status,409,'stale client cannot overwrite a lineup');
 assert.equal((await call(base+'/drop',{player:'allen'})).status,409);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[]})).status,200);
 assert.equal((await call(base+'/trades',{recipient:'b',give:['gibbs'],take:['cook']})).status,200);
 let trade=(await call(base+'/workspace')).body.trades[0];
 assert.equal((await call(base+'/trade-action',{id:trade.id,action:'accept'})).status,403);
 const results=await Promise.all([call(base+'/trade-action',{id:trade.id,action:'accept'},'b'),call(base+'/trade-action',{id:trade.id,action:'accept'},'b')]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 assert.ok((await call(base+'/workspace',undefined,'b')).body.roster.includes('gibbs'));
 assert.equal((await call(base+'/trades',{recipient:'b',give:['allen'],take:['jackson']})).status,200);
 trade=(await call(base+'/workspace')).body.trades.find(t=>t.status==='PENDING');
 await call(base+'/drop',{player:'jackson'},'b');
 assert.equal((await call(base+'/trade-action',{id:trade.id,action:'accept'},'b')).status,409);
 assert.ok((await call(base+'/workspace')).body.roster.includes('allen'),'failed trade cannot partially transfer');
 assert.equal((await call(base+'/messages',{text:'<img src=x onerror=alert(1)>'})).status,200);
 assert.equal((await call(base+'/messages',{text:'too soon'})).status,429);
 let messages=(await call(base+'/messages',undefined,'b')).body;assert.equal(messages.length,1);
 assert.equal((await call(base+'/message-delete',{id:messages[0].id},'b')).status,403);
 assert.equal((await call(base+'/message-delete',{id:messages[0].id})).status,200);
 assert.equal((await call(base+'/messages')).body[0].body,'[Message removed]');
 assert.equal((await call(base+'/messages',undefined,'outsider')).status,404);
 assert.equal((await call(base+'/claims',{player:'reed',bid:2})).status,201);
 const claim=(await call(base+'/claims')).body[0];
 assert.equal((await call(base+'/claim-edit',{id:claim.id,bid:3})).status,200);
 assert.equal((await call(base+'/claim-edit',{id:claim.id,bid:3},'b')).status,409);
 assert.equal((await call(base+'/claim-edit',{id:claim.id,bid:1000})).status,400);
 assert.equal((await call(base+'/claim-cancel',{id:claim.id},'b')).status,409);
 assert.equal((await call(base+'/claim-cancel',{id:claim.id})).status,200);
 assert.equal((await call(base+'/resolve',{})).body.won,0);
 assert.equal((await call('/watchlist',{player:'allen',saved:true})).status,200);
 assert.equal((await call('/watchlist',{player:'constructor',saved:true})).status,400);
 assert.equal((await call(base+'/messages',null)).status,400);
 assert.deepEqual((await call('/watchlist')).body,['allen']);assert.deepEqual((await call('/watchlist',undefined,'b')).body,[]);
 for(const player of (await createCatalogIndex(db)).ids()){
  const count=(await db.one('SELECT count(*) n FROM ownership WHERE league_id=? AND user_id=?', l.id,'a')).n;
  if(count<16)await db.run('INSERT INTO ownership VALUES(?,?,?) ON CONFLICT DO NOTHING', l.id,player,'a');
 }
 const taken=new Set((await db.all('SELECT player FROM ownership WHERE league_id=?',l.id)).map(r=>r.player));
 const free=(await createCatalogIndex(db)).ids().find(p=>!taken.has(p));
 assert.equal((await call(base+'/claims',{player:free,bid:2})).status,201);
 assert.equal((await call(base+'/resolve',{})).body.won,0,'full roster cannot receive another award');
 assert.equal((await call(base+'/workspace')).body.roster.length,16);
 const published=(await call(base+'/workspace')).body;
 assert.ok(published.members.every(m=>Number.isFinite(m.faab)));
 assert.ok(published.teamLineups.every(r=>['owner','player','slot'].every(k=>typeof r[k]==='string')));
 assert.ok(published.movements.some(m=>m.type==='trade.accept'));
 assert.ok(published.movements.every(m=>!['waiver.submit','trade.offer'].includes(m.type)), 'private pending activity is not published as roster movement');
 assert.ok(!JSON.stringify(published.movements).includes('detail'), 'raw audit payloads stay private');

 await db.run('UPDATE league_weeks SET locks_at=? WHERE league=?', Date.now()-1,l.id);
 assert.equal((await call(base+'/lineup',{week:1,lineup:[]})).status,409);
 console.log('PASS: roster persistence, eligibility, immutable week locks, atomic trades and races, stale ownership, membership/CSRF, plain-text messages/moderation/rate limits, claim cancellation and private watchlists.');
}finally{await new Promise(r=>server.close(r));await db.close();}
