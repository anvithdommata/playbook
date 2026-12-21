import assert from 'node:assert/strict';
import {createSample,mutateSample,samplePage} from './dist/sample-workspace.js';
const ps=[['q','QB'],['r','RB'],['r2','RB'],['w','WR'],['w2','WR'],['t','TE'],['f','WR'],['b','WR'],['x','QB'],['y','RB'],['z','TE'],['n','WR'],['free','WR']].map(([id,pos])=>({id,pos,name:id,projection:1}));
const ids=ps.slice(0,7).map(p=>p.id),s=createSample(ps,[...ids,'b'],ids);s.weeks={1:[...ids]};
mutateSample(s,'swap',{slot:3},ps);assert.equal(s.lineup[3],'b');assert.equal(s.weeks[1][3],'w');
assert.throws(()=>mutateSample(s,'lineup',Object.fromEntries(ids.map((_,i)=>['slot'+i,'q'])),ps));
assert.throws(()=>mutateSample(s,'drop',{player:'w'},ps));
mutateSample(s,'claim',{player:'free',bid:'5'},ps);assert.throws(()=>mutateSample(s,'claim',{player:'free',bid:'5'},ps));mutateSample(s,'resolve',{},ps);assert.equal(s.budget,95);assert(s.roster.includes('free'));
mutateSample(s,'chat',{body:'<script>attack</script>'},ps);assert(!samplePage('leagues',s,ps,1).includes('<script>'));
mutateSample(s,'pause',{},ps);assert.throws(()=>mutateSample(s,'pick',{player:'q'},ps));mutateSample(s,'pause',{},ps);mutateSample(s,'queue',{player:'q'},ps);mutateSample(s,'pick',{player:'q'},ps);assert.equal(s.queue.length,0);mutateSample(s,'undo-pick',{},ps);assert.equal(s.picks.length,0);
for(const route of ['team','transactions','leagues','draft','commish','lab'])assert(samplePage(route,s,ps,7).includes('class="sample-workspace'));
console.log('PASS sample eligibility, week protection, claims/budget, chat escaping, draft lifecycle and all route renders');

const {practiceSeason}=await import('./dist/sample-season.js');
const base={teams:[{id:0,name:'Home'},{id:1,name:'Away'}],weeks:[{week:1,lineup:ids,opponentLineup:ids,points:Object.fromEntries(ids.map(id=>[id,1])),games:[{a:0,b:1,home:7,away:8}]}]};
let calculated=practiceSeason(base,s,ps,1);assert.equal(calculated.home,7);assert.equal(calculated.teams[0].losses,1);
s.weeks[1]=[...ids.slice(0,6),'free'];calculated=practiceSeason(base,s,ps,1);assert.equal(calculated.home,null);assert.equal(calculated.incomplete,1);assert.equal(calculated.teams[0].played,0);assert.equal(calculated.teams[1].played,0);
base.weeks[0].points.free=0;assert.equal(practiceSeason(base,s,ps,1).home,6);
assert.throws(()=>mutateSample(s,'draft-review',{},ps));
s.picks=Array.from({length:42},(_,i)=>'opponent'+i);const own=[0,11,12,23,24,35,36];own.forEach((index,i)=>s.picks[index]=ids[i]);
assert.throws(()=>mutateSample(s,'draft-import',{},ps));mutateSample(s,'draft-review',{},ps);mutateSample(s,'draft-import',{},ps);assert.deepEqual(s.roster,ids);assert.deepEqual(s.weeks,{});assert.equal(new Set(s.lineup).size,7);
console.log('PASS recalculation, missing versus zero, symmetric incomplete exclusion, validated snake roster import');

{const fresh=createSample(ps,[...ids,'b'],ids);const season=practiceSeason({teams:[{id:0,name:'Home'},{id:1,name:'Away'}],weeks:[{week:1,lineup:ids,opponentLineup:ids,points:Object.fromEntries(ids.map(id=>[id,1])),games:[{a:0,b:1,home:7,away:8}]}]},fresh,ps,1);
const overview=samplePage('overview',fresh,ps,1,season),matchup=samplePage('matchup',fresh,ps,1,season);
assert.notEqual(overview,matchup);assert(overview.includes('League table'));assert(overview.includes('Recent activity'));assert(overview.includes('href="#matchup"'));assert(!overview.includes('nfl-duel'));assert(matchup.includes('class="sample-workspace'));
console.log('PASS overview is its own summary (league table, activity, matchup link), distinct from matchup');}

{const ps9=[...ps.slice(0,7),{id:'d1',pos:'DEF',name:'Chiefs D/ST'},{id:'k1',pos:'K',name:'Will Reichard'}];
const ids9=ps9.map(p=>p.id),s9=createSample(ps9,ids9,ids9);s9.benchSupplied=false;
mutateSample(s9,'swap',{slot:1},ps9);assert.equal(s9.lineup[1],'r2');assert.equal(s9.lineup[2],'r');
assert.throws(()=>mutateSample(s9,'swap',{slot:7},ps9),/bench not supplied/i);
assert.throws(()=>mutateSample(s9,'lineup',Object.fromEntries(ids9.map((id,i)=>['slot'+i,i===7?'k1':i===8?'d1':id])),ps9));
mutateSample(s9,'lineup',Object.fromEntries(ids9.map((id,i)=>['slot'+i,id])),ps9);
assert.equal(s9.lineup[7],'d1');assert.equal(s9.lineup[8],'k1');
console.log('PASS 9-starter D/ST + K eligibility and empty-bench starter-slot swaps');}

// S1: confirmed practice trade updates opponentLineup in practiceSeason with zero duplicate starters
{const {sampleLeagues,teamSeason}=await import('./dist/sample-team-fixture.js');
const {importedSampleCatalog}=await import('./dist/sample-catalog.js');
const lg=sampleLeagues.syndicate,base=teamSeason(lg);
const ws=createSample(importedSampleCatalog,[...lg.roster],[...lg.starters]);
ws.other=[...lg.opponentRoster];ws.opponentStarters=[...lg.opponentStarters];ws.team=lg.team;ws.benchSupplied=false;
mutateSample(ws,'trade-review',{give:'sl_6804',take:'allen'},importedSampleCatalog);
mutateSample(ws,'trade-confirm',{},importedSampleCatalog);
const post=practiceSeason(base,ws,importedSampleCatalog,8);
assert(post.lineup.includes('allen'),'post-trade user lineup should contain allen');
assert(!post.lineup.includes('sl_6804'),'post-trade user lineup should not contain sl_6804');
assert(post.opponentLineup.includes('sl_6804'),'S1: post-trade opponentLineup must contain sl_6804');
assert(!post.opponentLineup.includes('allen'),'S1: post-trade opponentLineup must not still contain allen');
const both=[...post.lineup,...post.opponentLineup].filter(Boolean);
assert.equal(new Set(both).size,both.length,'S1: post-trade matchup lineups must have zero duplicate players');
console.log('PASS S1 post-trade matchup opponentLineup uniqueness');}
