import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {scoreStats,roundRobin,PPR} from './backend/league-engine.mjs';
const zero=Object.fromEntries(Object.keys(PPR).map(k=>[k,0]));
assert.equal(scoreStats({...zero,passYards:250,passTD:2,interceptions:1,rushYards:20}),18);
assert.throws(()=>scoreStats({passYards:1}));
const games=roundRobin(['a','b','c','d'],3);assert.equal(games.length,6);assert.equal(new Set(games.map(g=>[g.home,g.away].sort().join(':'))).size,6);
assert.equal(roundRobin(['a','b','c'],3).length,3);
const db=await openDatabase(':memory:'),server=http.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`,api=await createApi(db,{origin});server.on('request',(q,s)=>api(q,s,new URL(q.url,origin)));
const cookie={};for(const [i,id] of ['a','b','c','d','outsider'].entries()){const token=String(i+1).repeat(64);await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)', id,id+'@example.test','unused','USER',1,Date.now());await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)', createHash('sha256').update(token).digest('hex'),id,Date.now()+3600000);cookie[id]='pb_session='+token;}
async function call(path,data,user='a'){const r=await fetch(origin+'/api'+path,{method:data===undefined?'GET':'POST',headers:{Cookie:cookie[user],Origin:origin,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()};}
async function league(name,users=['a','b']){const l=(await call('/leagues',{name})).body;for(const u of users.slice(1))assert.equal((await call('/leagues/join',{code:l.code},u)).status,200);return {...l,base:'/leagues/'+l.id};}
try{
 const l=await league('Shared draft');let d;
 assert.equal((await call(l.base+'/draft-start',{rounds:1,clock:10},'b')).status,403);
 assert.equal((await call(l.base+'/draft-start',{rounds:10,clock:10})).status,400);
 assert.equal((await call(l.base+'/draft-start',{rounds:2,clock:10})).status,200);
 assert.equal((await call('/leagues/join',{code:l.code},'c')).status,409);
 assert.equal((await call(l.base+'/claims',{player:'allen',bid:1})).status,409);
 assert.equal((await call(l.base+'/draft-state',undefined,'outsider')).status,404);
 assert.equal((await call(l.base+'/draft-queue',{players:['jackson','cook']},'b')).status,200);
 d=(await call(l.base+'/draft-state')).body.draft;
 assert.equal((await call(l.base+'/draft-pick',{revision:d.revision,player:'allen'},'b')).status,403);
 const duplicate=await Promise.all([call(l.base+'/draft-pick',{revision:d.revision,player:'allen'}),call(l.base+'/draft-pick',{revision:d.revision,player:'allen'})]);assert.deepEqual(duplicate.map(r=>r.status).sort(),[200,409]);
 assert.equal(duplicate.find(r=>r.status===409).body.code,'CONFLICT_DRAFT_REVISION');
 assert.equal((await call(l.base+'/draft-pick',{revision:d.revision,player:'gibbs'})).status,409);
 d=(await call(l.base+'/draft-state')).body.draft;
 assert.equal((await call(l.base+'/draft-control',{revision:d.revision,action:'pause'})).status,200);
 d=(await call(l.base+'/draft-state')).body.draft;
 assert.equal((await call(l.base+'/draft-control',{revision:d.revision,action:'undo'})).status,200);
 assert.equal((await db.one('SELECT count(*) n FROM ownership WHERE league_id=?', l.id)).n,0);
 d=(await call(l.base+'/draft-state')).body.draft;
 await call(l.base+'/draft-control',{revision:d.revision,action:'resume'});
 d=(await call(l.base+'/draft-state')).body.draft;
 await call(l.base+'/draft-pick',{revision:d.revision,player:'allen'});
 d=(await call(l.base+'/draft-state')).body.draft;d.deadline=Date.now()-100;await db.run('UPDATE drafts SET state=? WHERE league=?', JSON.stringify(d),l.id);(await createApi(db,{origin})).tick();
 d=(await call(l.base+'/draft-state')).body.draft;assert.equal(d.picks[1].player,'jackson');assert.equal(d.picks[1].automatic,true);
 assert.equal((await call(l.base+'/draft-pick',{revision:d.revision,player:'gibbs'},'b')).status,200,'snake reverses round two');
 d=(await call(l.base+'/draft-state')).body.draft;assert.equal((await call(l.base+'/draft-pick',{revision:d.revision,player:'cook'})).status,200);
 assert.equal((await call(l.base+'/draft-state')).body.draft.status,'COMPLETE');
 const workspace=async league=>(await call(league.base+'/workspace')).body;
 const published=await workspace(l);
 const picks=await db.all("SELECT * FROM audit WHERE league=? AND action='draft.pick'", l.id);
 const rowIds={};
 for(const [player,owner,automatic] of [['jackson','b',true],['allen','a',false]]){
  const row=picks.find(r=>JSON.parse(r.detail).player===player);
  rowIds[player]='audit-'+row.id;
  const movement=published.movements.find(m=>m.id===rowIds[player]);
  assert.equal(movement.owner,owner);
  assert.ok(published.members.some(m=>m.id===movement.owner));
  assert.equal(movement.automatic,automatic);
  assert.equal(row.actor,automatic?'league-worker':owner);
  assert.deepEqual(JSON.parse(row.detail),{league:l.id,player,owner,...(automatic?{automatic:true}:{})});
  await db.run('UPDATE audit SET detail=? WHERE id=?', JSON.stringify({league:l.id,player}),row.id);
 }
 assert.ok(!JSON.stringify(published.movements).includes('detail'));
 const legacy=await workspace(l);
 const legacyAllen=legacy.movements.find(m=>m.id===rowIds.allen);
 assert.equal(legacyAllen.owner,'a');
 assert.equal(legacyAllen.automatic,false);
 const legacyPick=async ()=>(await workspace(l)).movements.find(m=>m.id===rowIds.jackson);
 assert.equal((await legacyPick()).owner,'b');
 const setPicks=async picks=>await db.run('UPDATE drafts SET state=? WHERE league=?', JSON.stringify({status:'COMPLETE',picks}),l.id);
 const untagged={player:'jackson',owner:'a'},manual={player:'jackson',owner:'a',automatic:false},auto={player:'jackson',owner:'b',automatic:true};
 await setPicks([untagged,auto]);
 assert.equal((await legacyPick()).owner,'b');
 await setPicks([untagged]);
 assert.equal((await legacyPick()).owner,'a');
 for(const history of [[manual],[auto,{...auto,owner:'a'}],[{player:'jackson',owner:'league-worker',automatic:true}],[]]){
  await setPicks(history);
  const movement=await legacyPick();
  assert.equal(movement.owner,null);
  assert.equal(movement.ownerLabel,'Automatic pick');
  assert.equal(movement.automatic,true);
 }
 // Corrupted audit detail or draft state must not crash workspace or leak 'league-worker'.
 await db.run('UPDATE drafts SET state=? WHERE league=?', '[]',l.id);
 assert.equal((await legacyPick()).owner,null);
 await db.run('UPDATE drafts SET state=? WHERE league=?', '{broken',l.id);
 assert.equal((await legacyPick()).owner,null);
 await db.run('DELETE FROM drafts WHERE league=?', l.id);
 const jacksonRowId=Number(rowIds.jackson.slice(6));
 await db.run('UPDATE audit SET detail=? WHERE id=?', JSON.stringify({league:l.id,player:'jackson',owner:'league-worker'}),jacksonRowId);
 assert.equal((await legacyPick()).owner,null);
 assert.equal((await legacyPick()).ownerLabel,'Automatic pick');
 for(const bad of ['{broken','[]','"str"']){
  await db.run('UPDATE audit SET detail=? WHERE id=?', bad,jacksonRowId);
  const res=await call(l.base+'/workspace');
  assert.equal(res.status,200);
  const mv=res.body.movements.find(m=>m.id===rowIds.jackson);
  assert.equal(mv.owner,null);
  assert.equal(mv.ownerLabel,'Automatic pick');
  assert.equal(mv.player,null);
 }
 const s=await league('Sourced season');
 assert.equal((await call(s.base+'/season-create',{year:2026,weeks:1})).status,200);
 assert.equal((await call(s.base+'/season-create',{year:2026,weeks:1})).status,409);
 assert.equal((await call('/leagues/join',{code:s.code},'c')).status,409);
 for(const [owner,player] of [['a','allen'],['b','jackson']]){await db.run('INSERT INTO ownership VALUES(?,?,?)', s.id,player,owner);}
 for(const week of [1,2]){await call(s.base+'/week-lock',{week,locksAt:new Date(Date.now()+60000).toISOString()});for(const [owner,player] of [['a','allen'],['b','jackson']])assert.equal((await call(s.base+'/lineup',{week,lineup:[{slot:'QB',player}]},owner)).status,200);await db.run('UPDATE league_weeks SET locks_at=? WHERE league=? AND week=?', Date.now()-1,s.id,week);}
 const batch={week:1,provider:'Synthetic integration-test fixture, not NFL results',version:'v1',asOf:new Date(Date.now()-1000).toISOString(),rows:{allen:{...zero,passYards:100}}};
 assert.equal((await call(s.base+'/stat-import',batch,'b')).status,403);
 assert.equal((await call(s.base+'/stat-import',batch)).status,200);
 let v=(await call(s.base+'/season')).body;assert.deepEqual(v.limits,{maxTeams:12,rosterSize:16});
 assert.deepEqual((await call(s.base+'/season-export')).body.limits,v.limits);
 assert.equal(v.schedule[0].homeScore,null,'missing player stats stay unavailable');
 assert.equal((await call(s.base+'/playoffs',{teams:2})).status,409);
 assert.equal((await call(s.base+'/stat-import',batch)).status,409,'source versions immutable');
 batch.version='v2';batch.rows.jackson={...zero,passYards:200};assert.equal((await call(s.base+'/stat-import',batch)).status,200);
 v=(await call(s.base+'/season')).body;assert.equal(v.standings[0].owner,'b');assert.equal(v.standings[0].wins,1);
 const older=v.history.find(i=>i.version==='v1');await call(s.base+'/stat-activate',{id:older.id});assert.equal((await call(s.base+'/playoffs',{teams:2})).status,409);
 const latest=v.history.find(i=>i.version==='v2');await call(s.base+'/stat-activate',{id:latest.id});assert.equal((await call(s.base+'/playoffs',{teams:2})).status,200);
 assert.equal((await call(s.base+'/stat-import',{...batch,version:'v3'})).status,409,'regular-season corrections freeze after seeding');
 assert.equal((await call(s.base+'/stat-import',{...batch,week:2})).status,200);
 assert.equal((await call(s.base+'/season-archive',{})).status,200);
 assert.equal((await call(s.base+'/stat-import',{...batch,week:2,version:'v3'})).status,409);
 assert.ok(Object.values((await call(s.base+'/season')).body.playerScores).some(rows=>Object.values(rows).some(Number.isFinite)), 'completed sourced player points are available for lineup display');
 assert.equal((await call(s.base+'/season')).body.champion,'b');assert.equal((await call(s.base+'/season-export')).body.statImports.length,3);
 assert.equal((await call(s.base+'/roster-adjust',{player:'allen',owner:'b',reason:'Must not edit an archive'})).status,409);
 assert.equal((await call(s.base+'/season-rollover',{year:2027})).status,200);assert.equal((await call(s.base+'/season-rollover',{year:2027})).status,409);
 const four=await league('Four-team playoff',['a','b','c','d']);await call(four.base+'/season-create',{year:2026,weeks:1});for(const week of [1,2,3]){await call(four.base+'/week-lock',{week,locksAt:new Date(Date.now()+60000).toISOString()});await db.run('UPDATE league_weeks SET locks_at=? WHERE league=? AND week=?', Date.now()-1,four.id,week);}
 await call(four.base+'/stat-import',{...batch,week:1});assert.equal((await call(four.base+'/playoffs',{teams:4})).status,200);assert.equal((await call(four.base+'/playoff-advance',{})).status,409);await call(four.base+'/stat-import',{...batch,week:2});assert.equal((await call(four.base+'/playoff-advance',{})).status,200);assert.equal((await call(four.base+'/season-archive',{})).status,409);await call(four.base+'/stat-import',{...batch,week:3});assert.equal((await call(four.base+'/season')).body.champion,'a');assert.equal((await call(four.base+'/season-archive',{})).status,200);
 const w=await league('Scheduled waivers');await db.run('INSERT INTO ownership VALUES(?,?,?)', w.id,'allen','a');
 await call(w.base+'/claims',{player:'gibbs',bid:10,drop_player:'allen',priority:0});await call(w.base+'/claims',{player:'cook',bid:20,drop_player:'allen',priority:1});
 assert.equal((await call(w.base+'/waiver-deadline',{deadline:new Date(Date.now()+60000).toISOString()})).status,200);
 assert.equal((await call(w.base+'/resolve',{})).status,409);
 await db.run('UPDATE waiver_runs SET deadline=? WHERE league=?', Date.now()-1,w.id);
 assert.equal((await call(w.base+'/claim-cancel',{id:(await call(w.base+'/claims')).body[0].id})).status,409);
 await api.tick();await api.tick();const claims=(await call(w.base+'/claims')).body;assert.equal(claims.find(c=>c.player==='gibbs').status,'WON');assert.equal(claims.find(c=>c.player==='cook').status,'LOST');assert.equal((await db.one('SELECT faab FROM members WHERE league_id=? AND user_id=?', w.id,'a')).faab,90);
 assert.ok((await call('/notifications')).body.items.length>0);await call('/notifications',{seen:true,enabled:false});assert.equal((await call('/notifications')).body.items.filter(n=>!n.seen).length,0);
 await call(w.base+'/messages',{text:'Reportable fixture'},'b');const msg=(await call(w.base+'/messages')).body[0];await call(w.base+'/message-report',{message:msg.id,reason:'Test moderation workflow'});assert.equal((await call(w.base+'/reports',undefined,'b')).status,403);const reports=(await call(w.base+'/reports')).body;assert.equal(reports.length,1);await call(w.base+'/report-resolve',{id:reports[0].id});assert.equal((await call(w.base+'/reports')).body[0].status,'RESOLVED');
 await call(w.base+'/block-member',{member:'b',blocked:true});assert.equal((await call(w.base+'/messages')).body.length,0);await call(w.base+'/block-member',{member:'b',blocked:false});assert.equal((await call(w.base+'/messages')).body.length,1);
 await call('/board-notes',{player:'allen',tier:2,note:'Private test note'});assert.equal((await call('/board-notes')).body.length,1);assert.equal((await call('/board-notes',undefined,'b')).body.length,0);
 assert.equal((await call(w.base+'/roster-adjust',{player:'cook',owner:'b',reason:'Correct mistaken allocation'})).status,200);assert.equal((await call(w.base+'/roster-adjust',{player:'cook',owner:'a',reason:'Not a manager correction'},'b')).status,403);
 assert.equal((await call(w.base+'/roster-adjust',{player:'cook',owner:null,reason:'Remove mistaken allocation'})).status,200);
 await db.run("INSERT INTO audit(actor,action,detail,created,league) VALUES('league-worker','worker.failure',?,?,?)", JSON.stringify({league:w.id,kind:'waiver'}),Date.now(),w.id);
 const corrections=await db.all("SELECT * FROM audit WHERE league=? AND action='roster.correction' ORDER BY id", w.id);
 const activity=(await workspace(w)).movements;
 assert.deepEqual(corrections.map(r=>r.actor),['a','a']);
 assert.deepEqual(corrections.map(r=>activity.find(m=>m.id==='audit-'+r.id).owner),['b','a']);
 assert.ok(activity.some(m=>m.type==='waiver.award' && m.owner==='a'));
 assert.ok(!activity.some(m=>['waiver.resolve','worker.failure'].includes(m.type)));
 assert.ok(!activity.some(m=>['league-worker','mail-worker'].includes(m.owner)));
 const catalogBatch={provider:'Synthetic test catalog, not a live feed',version:'test-catalog-v1',asOf:new Date(Date.now()-1000).toISOString(),players:[{id:'test_player',name:'Synthetic Test Player',position:'WR',team:'TEST'}]};
 assert.equal((await call('/admin/catalog',catalogBatch,'b')).status,403);await db.run("UPDATE users SET role='ADMIN' WHERE id='a'");assert.equal((await call('/admin/catalog',catalogBatch)).status,201);assert.equal((await call('/catalog')).body.players.length,1);assert.equal((await call('/admin/catalog',catalogBatch)).status,409);assert.equal((await call('/admin/catalog',{...catalogBatch,version:'test-catalog-v2',players:[{...catalogBatch.players[0],position:'RB'}]})).status,409);
 assert.equal((await call(w.base+'/claims',{player:'test_player',bid:0},'b')).status,201);
 console.log('PASS: shared snake picks/queues/timeouts/pause/undo/revision and membership freeze; schedules/byes, sourced PPR scoring/missing stats/rollback/playoffs/archive; scheduled contingent priority waivers/idempotency/budget; notifications, reporting/blocking and private tiers/notes. No external services called.');
}finally{await new Promise(r=>server.close(r));await db.close();}
