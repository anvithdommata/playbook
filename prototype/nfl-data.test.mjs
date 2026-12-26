import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {createNflData,statLine,buildBatch,readForecast} from './backend/nfl-data.mjs';
import {scoreStats,PPR} from './backend/league-engine.mjs';

// Provider lines become the exact lines this app scores.
assert.equal(scoreStats(statLine({pass_yd:300,pass_td:2,pass_int:1,rush_yd:10,fum_lost:1,rush_2pt:1},'QB'),'QB'),19);
assert.equal(scoreStats(statLine({fgm:4,fgm_40_49:1,fgm_50p:1,xpm:2,fgmiss:1},'K'),'K'),scoreStats({fg0to39:2,fg40to49:1,fg50plus:1,extraPoints:2,missedFieldGoals:1,missedExtraPoints:0},'K'));
assert.equal(statLine({sack:3},'DEF'),null,'a defense without points allowed stays unknown');

const db=await openDatabase(':memory:'),server=http.createServer(),dir=await mkdtemp(path.join(tmpdir(),'nfl-data-'));
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 // 230 players: 0-4 are on rosters, 229 has no provider identity.
 const people=Array.from({length:230},(_,i)=>({id:'p'+i,position:i===3?'K':i===4?'DEF':i%2?'RB':'WR',team:i===4?'KC':'SF',sleeper:i===4?'KC':i===229?null:String(1000+i)}));
 await db.run('INSERT INTO player_catalog SELECT x->>\'id\',x->>\'id\',x->>\'position\',x->>\'team\',NULL FROM json_array_elements(?::json) x',JSON.stringify(people));
 await db.run('INSERT INTO player_identity(player,sleeper) SELECT x->>\'id\',x->>\'sleeper\' FROM json_array_elements(?::json) x',JSON.stringify(people));
 const DAY=86400000,at=n=>new Date(Date.now()+n).toISOString();
 let kickoff=at(DAY),done=false,yards=100,requests=0,seasonYear=2026;
 const lines=week=>people.filter(p=>p.sleeper&&p.id!=='p2').map((p,i)=>({season:'2026',week,player_id:p.sleeper,stats:p.position==='DEF'?{gp:1,sack:2,pts_allow:10}:p.position==='K'?{gp:1,fgm:1,xpm:1}:{gp:1,rec:1,rec_yd:yards+i,pts_ppr:1+(yards+i)/10}}));
 const event=()=>({date:kickoff,status:{type:{completed:done,name:done?'STATUS_FINAL':'STATUS_SCHEDULED'}}});
 const fetcher=async url=>{requests++;const week=Number(/week=(\d+)/.exec(url)?.[1]||/2026\/(\d+)/.exec(url)?.[1]||1);
  return {ok:true,json:async()=>url.includes('espn')?{season:{year:seasonYear,type:2},week:{number:week},events:[event(),event()]}:lines(week)};};
 const nfl=createNflData(db,{fetcher,forecastDir:dir});
 const origin=`http://127.0.0.1:${server.address().port}`,api=await createApi(db,{origin,nflData:nfl,footballFeed:{get:async()=>{throw Error('offline')}}});
 server.on('request',(q,s)=>api(q,s,new URL(q.url,origin)));
 const cookie={};for(const [i,id] of ['a','b','x'].entries()){const token=String(i+1).repeat(64);await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)',id,id+'@example.test','unused','USER',1,Date.now());await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)',createHash('sha256').update(token).digest('hex'),id,Date.now()+DAY);cookie[id]='pb_session='+token;}
 const call=async(url,data,user='a')=>{const r=await fetch(origin+'/api'+url,{method:data===undefined?'GET':'POST',headers:{Cookie:cookie[user]||'',Origin:origin,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,headers:r.headers,body:await r.json()};};
 const ok=async(...a)=>{const r=await call(...a);assert.ok(r.status<300,JSON.stringify(r.body));return r.body;};
 const makeLeague=async name=>{
  const l=await ok('/leagues',{name});await ok('/leagues/join',{code:l.code},'b');
  await db.run('INSERT INTO ownership VALUES(?,?,?),(?,?,?),(?,?,?)',l.id,'p0','a',l.id,'p1','b',l.id,'p2','b');
  return {...l,base:'/leagues/'+l.id};
 };
 const one=await makeLeague('First league'),two=await makeLeague('Second league'),late=await makeLeague('Late league');
 for(const l of [one,two])await ok(l.base+'/season-create',{year:2026,weeks:1});
 await db.run('UPDATE seasons SET created=0');

 // The NFL schedule opens and locks lineups for every league; nobody sets a lock by hand.
 assert.equal((await nfl.syncWeek(2026,1)).status,'NOT_FINISHED');
 const slot=pos=>pos+'1',lineup=(week,rows)=>({week,lineup:rows,expected:[]});
 for(const l of [one,two]){
  const slots=(await ok(l.base+'/workspace?week=1')).slots,find=pos=>Object.keys(slots).find(s=>slots[s].includes(pos));
  await ok(l.base+'/lineup',lineup(1,[{slot:find('WR'),player:'p0'}]));
  await ok(l.base+'/lineup',lineup(1,[{slot:find('RB'),player:'p1'},{slot:find('WR'),player:'p2'}]),'b');
 }
 kickoff=at(-3600000);await nfl.syncWeek(2026,1);
 await ok(late.base+'/season-create',{year:2026,weeks:1});
 assert.equal((await call(one.base+'/lineup',lineup(1,[]))).status,409,'lineups lock at kickoff');
 const moved=await call(one.base+'/week-lock',{week:1,locksAt:at(DAY)});assert.equal(moved.status,409,'a manager cannot reopen a started week: '+JSON.stringify(moved.body));
 kickoff=at(DAY);await nfl.syncWeek(2026,1);
 assert.ok((await db.one('SELECT locks_at FROM nfl_weeks')).locks_at<Date.now(),'a started week never reopens');kickoff=at(-3600000);

 // One import scores every league. A listed player who did not play scores zero.
 done=true;const first=await nfl.syncWeek(2026,1);
 assert.equal(first.status,'IMPORTED');assert.equal(first.differ,0);
 assert.equal((await nfl.syncWeek(2026,1)).status,'UNCHANGED');
 const season=l=>ok(l.base+'/season'),game=async l=>{const g=(await season(l)).schedule[0];return g.home==='a'?[g.homeScore,g.awayScore]:[g.awayScore,g.homeScore];};
 assert.deepEqual(await game(one),[11,11.1]);assert.deepEqual(await game(two),[11,11.1]);
 assert.equal((await db.one('SELECT count(*) AS n FROM stat_imports')).n,1,'stored once for every league');
 assert.deepEqual(await game(late),[null,null],'a week that began before the schedule existed stays with its manager');
 const view=await season(one);
 assert.deepEqual([view.imports[0].id,view.imports[0].league,view.playerScores],[first.id,null,{}]);
 const shared=await call('/stats/'+first.id);
 assert.equal(shared.headers.get('cache-control'),'private, max-age=31536000, immutable');
 assert.equal(shared.body.playerScores.p0,11);assert.equal(shared.body.playerStats.p0.receiveYards,100);
 assert.ok(!('p2' in shared.body.playerScores)&&!('p229' in shared.body.playerScores),'no invented lines');
 assert.equal((await call('/stats/'+first.id,undefined,'nobody')).status,401);
 assert.equal((await call('/stats/nfl-2026-9-0000000000')).status,404);

 // A manager's import wins for that league only, and is never served as shared data.
 const zero=Object.fromEntries(Object.keys(PPR).map(k=>[k,0])),flat=n=>({...zero,rushYards:n});
 await ok(two.base+'/stat-import',{week:1,provider:'Manager',version:'1',asOf:at(-1000),rows:{p0:flat(50),p1:flat(20),p2:flat(0)}});
 assert.deepEqual(await game(two),[5,2]);assert.deepEqual(await game(one),[11,11.1]);
 assert.equal((await call('/stats/'+(await season(two)).imports[0].id)).status,404);

 // A provider correction reaches open leagues, and never changes a result that already seeded or archived.
 await ok(two.base+'/season-archive',{});
 yards=200;const second=await nfl.syncWeek(2026,1);assert.equal(second.status,'IMPORTED');
 assert.deepEqual(await game(one),[21,21.1]);assert.deepEqual(await game(two),[5,2]);
 await ok(one.base+'/playoffs',{teams:2});yards=300;await nfl.syncWeek(2026,1);
 assert.deepEqual(await game(one),[21,21.1],'seeding pinned the exact import');
 await nfl.syncWeek(2026,2);assert.ok((await season(one)).schedule.every(g=>g.homeScore!==null),'the final is scored too');
 await ok(one.base+'/season-archive',{});const kept=await season(one);yards=400;await nfl.syncWeek(2026,2);await nfl.syncWeek(2026,1);
 assert.deepEqual((await season(one)).schedule,kept.schedule);assert.equal((await season(one)).champion,kept.champion);

 // Broken provider data is refused whole.
 const ids=people.filter(p=>p.sleeper),good=lines(3);
 assert.throws(()=>buildBatch(good,ids,{season:2026,week:4}),/another week/);
 assert.throws(()=>buildBatch([...good,good[0]],ids,{season:2026,week:3}),/twice/);
 assert.throws(()=>buildBatch(good.slice(0,50),ids,{season:2026,week:3}),/Too few/);
 assert.throws(()=>buildBatch(good.map(r=>({...r,stats:{...r.stats,pts_ppr:1}})),ids,{season:2026,week:3}),/do not match/);
 seasonYear=2025;await assert.rejects(nfl.syncWeek(2026,3),/another week/);seasonYear=2026;

 // Model forecasts: checked, matched by identity, and shown with their version and time.
 const scoring={passing_yards:.04,passing_tds:4,passing_interceptions:-2,rushing_yards:.1,rushing_tds:6,receptions:1,receiving_yards:.1,receiving_tds:6,rushing_fumbles_lost:-2};
 const make=(points,issued=at(-60000))=>({schema:'nfl-predictions.weekly-forecast',schema_version:'1.0.0',season:2026,season_type:'REG',week:5,issued_utc:issued,replay:false,scoring,notes:[],statistical_cutoff:{last_week_included:4},models:{WR:{version:'wr-1',trained_through:'2026-10-17'},DST:{version:'dst-1',trained_through:'2026-10-17'}},
  players:people.map((p,i)=>({player_id:p.id,sleeper_id:p.position==='DEF'?null:p.sleeper,position:p.position==='DEF'?'DST':p.position,team:p.team,opponent:'LA',home:true,kickoff_utc:at(DAY),expected_points:i===2?null:points,low:i===2?null:points-1,high:i===2?null:points+1,injury_status:null,excluded:i===2,exclusion_reason:i===2?'OFFICIAL_OUT':null}))});
 const publish=async(f,hash)=>{const raw=JSON.stringify(f);await writeFile(path.join(dir,'f.json'),raw);await writeFile(path.join(dir,'latest.json'),JSON.stringify({forecast:'f.json',sha256:hash||createHash('sha256').update(raw).digest('hex')}));};
 assert.equal(await ok('/forecast?season=2026&week=5'),null);
 await publish(make(12),'0'.repeat(64));await assert.rejects(nfl.importForecast(dir),/published hash/);
 await publish({...make(12),replay:true});await assert.rejects(nfl.importForecast(dir),/Only current/);
 await publish(make(12));const imported=await nfl.importForecast(dir);
 assert.deepEqual([imported.status,imported.matched,imported.forecast],['IMPORTED',227,228]);
 assert.equal((await nfl.importForecast(dir)).status,'UNCHANGED');
 const f=await ok('/forecast?season=2026&week=5');
 assert.equal(f.provider,'Playbook model');assert.equal(f.models.WR.version,'wr-1');assert.equal(f.models.DEF.version,'dst-1');
 assert.equal(f.players.p0.points,12);assert.equal(f.players.p4.points,12);assert.equal(f.players.p0.opponent,'LAR');
 assert.deepEqual([f.players.p2.points,f.players.p2.reason],[null,'OFFICIAL_OUT']);
 await publish(make(14,at(-1000)));await nfl.importForecast(dir);
 assert.equal((await ok('/forecast?season=2026&week=5')).players.p0.points,14,'the newest issue is shown');
 assert.equal((await db.one('SELECT count(*) AS n FROM forecasts')).n,2,'the older issue is kept');
 const snapshot=await nfl.snapshot();assert.equal(snapshot.archived,false);assert.ok(snapshot.players.every(p=>p.sleeper===null)&&!snapshot.players.some(p=>p.id==='p2'));
 const bad=(change,why)=>{const x=make(10);change(x);assert.throws(()=>readForecast(x,people),why);};
 bad(x=>x.scoring={...scoring,receptions:.5},/scoring differs/);bad(x=>x.players[0].low=50,/range/);bad(x=>x.players[0].expected_points=null,/missing value/);bad(x=>x.issued_utc=at(DAY),/past issue time/);

 // The minute worker asks the providers at most every 15 minutes and reports failures without stopping.
 const worker=createNflData(db,{fetcher,forecastDir:dir});requests=0;await worker.refresh();const used=requests;assert.ok(used>0);await worker.refresh();assert.equal(requests,used);
 await assert.rejects(createNflData(db,{fetcher:async()=>({ok:false,status:500}),forecastDir:path.join(dir,'missing')}).refresh(),/forecast: .*stats: NFL data source returned 500/s);
 console.log('PASS shared NFL stats: one import scores every league, manager override, pinned results, schedule locks, corrections; model forecast import, versions and refusals.');
}finally{server.close();await db.close();await rm(dir,{recursive:true,force:true});}
