import assert from 'node:assert/strict';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {createAssistant} from './backend/assistant.mjs';
import {assistantTools,comparisonCard} from './backend/assistant-tools.mjs';
import {decisionCard} from './dist/assistant-cards.js';
const db=await openDatabase(':memory:');await createApi(db);
for(const id of ['member','partner','outsider'])await db.run('INSERT INTO users(id,email,password,verified,created) VALUES(?,?,?,1,0)', id,id+'@private.example','never-send-password');
await db.run('INSERT INTO leagues(id,name,owner_id,code,settings) VALUES(?,?,?,?,?)', 'native','Test league','member','never-send-invite',JSON.stringify({scoring:'PPR'}));
for(const id of ['member','partner'])await db.run('INSERT INTO members VALUES(?,?,?)', 'native',id,id==='member'?75:999);
for(const p of ['allen','darnold','bijan'])await db.run('INSERT INTO ownership VALUES(?,?,?)', 'native',p,'member');
await db.run('INSERT INTO ownership VALUES(?,?,?)', 'native','jackson','partner');
await db.run('INSERT INTO lineups VALUES(?,?,?,?,?)', 'native','member',7,'allen','QB');
await db.run('INSERT INTO league_weeks VALUES(?,?,?)', 'native',7,Date.now()+3600000);
await db.run('INSERT INTO seasons(league,year,weeks,teams) VALUES(?,?,?,?)', 'native',2026,14,JSON.stringify(['member','partner']));
await db.run('INSERT INTO matchups(league,week,home,away) VALUES(?,?,?,?)', 'native',7,'member','partner');
await db.run('INSERT INTO claims(id,league_id,user_id,player,bid,status,created) VALUES(?,?,?,?,?,?,?)', 'private-claim','native','partner','reed',77,'PENDING',0);
const snapshot={season:2026,week:7,issuedAt:'2026-10-20T00:00:00Z',status:'ARCHIVED',players:[{id:'allen',name:'Josh Allen',position:'QB',team:'BUF',playbook:20,sleeper:19},{id:'darnold',name:'Sam Darnold',position:'QB',team:'MIN',playbook:23,sleeper:null},{id:'bijan',name:'Bijan Robinson',position:'RB',team:'ATL',playbook:30,sleeper:29}]};
const user={id:'member'},payload={leagueId:'native',week:7};
const t=await assistantTools(db,user,payload,snapshot);
const context=JSON.parse(await t.contextTool.invoke({}));
assert.equal(context.roster.length,3);assert.equal(context.lineup[0].id,'allen');assert.equal(context.faabRemaining,75);assert.equal(context.emptySlots.length,6);assert.equal(context.lockState,'open');assert.equal(context.scoring.weights.receptions,1);assert.ok(context.matchup);
const text=JSON.stringify(context);for(const secret of ['@private.example','never-send','private-claim','999'])assert.ok(!text.includes(secret));
const swaps=JSON.parse(await t.lineupTool.invoke({}));assert.equal(swaps.swaps.length,1);assert.equal(swaps.swaps[0].delta,3);assert.equal(swaps.swaps[0].in.id,'darnold');
const mismatch=await assistantTools(db,user,{...payload,week:8},snapshot);assert.equal(JSON.parse(await mismatch.lineupTool.invoke({})).available,false);
const wrongYear=await assistantTools(db,user,payload,{...snapshot,season:2025});assert.equal(JSON.parse(await wrongYear.lineupTool.invoke({})).available,false);
const available=JSON.parse(await t.availableTool.invoke({}));assert.ok(!available.players.some(p=>['allen','jackson'].includes(p.id)));assert.ok(!JSON.stringify(available).includes('private-claim'));
await assert.rejects(async ()=>await assistantTools(db,{id:'outsider'},payload,snapshot),e=>e.status===404);
await assert.rejects(async ()=>await assistantTools(db,user,{...payload,week:19},snapshot),e=>e.status===400);
const card=comparisonCard(snapshot,{source:'sleeper',playerIds:['allen','darnold']},'Compare NFL players');assert.equal(card.metrics[1].value,'Unavailable');
assert.ok(!decisionCard({...card,title:'<script>alert(1)</script>'}).includes('<script>'));
assert.throws(()=>comparisonCard(snapshot,{playerIds:['allen','allen']},'Compare'),e=>e.status===400);
let evidence;
const assistant=createAssistant(db,{getConfig:async()=>({}),readSnapshot:async()=>snapshot,cliProviders:{
 enabled:true,checkAll:async()=>[{id:'codex',label:'Codex CLI',usable:true}],
 call:async(_,request)=>{
  evidence=JSON.parse(request.user.split('\n\nQuestion:')[0].slice('Evidence JSON:\n'.length));
  return {text:'Six saved starting slots are empty. No live injury data is connected.'};
 },
}});
const result=await assistant.answer(user,{...payload,question:'Review my fantasy lineup'});assert.equal(result.mode,'own_model');assert.ok(result.decision);assert.deepEqual(result.toolsUsed,['get_league_context','compare_eligible_lineups']);assert.equal(evidence.league.roster.length,3);assert.ok(!JSON.stringify(evidence).includes('never-send'));
assert.equal((await db.one('SELECT player FROM lineups WHERE league=?', 'native')).player,'allen');
assert.equal((await db.one('SELECT COUNT(*) n FROM ownership')).n,4);
console.log('PASS: real LangChain read-only tools, member isolation, private-data exclusion, eligible arithmetic, week/year gates, missing projections, decision escaping, assistant integration and no roster writes. No provider requests.');
await db.close();
