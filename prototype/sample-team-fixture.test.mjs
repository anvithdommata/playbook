import assert from 'node:assert/strict';
import {TEAM_FIXTURE_VERSION,LEAGUE_SLOTS,USER_STARTERS,SCREENSHOT_PLAYERS,leagueTeams,sampleLeagues,teamSeason} from './dist/sample-team-fixture.js';
import {importedSampleCatalog as players} from './dist/sample-catalog.js';
import {practiceSeason} from './dist/sample-season.js';
import {sampleLiveSeason} from './dist/sample-live.js';
import {createSample,eligible,mutateSample,samplePage,SAMPLE_KEY} from './dist/sample-workspace.js';

assert.equal(TEAM_FIXTURE_VERSION,'user-12ppr-screenshot-v1');
assert.notEqual(SAMPLE_KEY,'pb-sample-workspace-v1');
assert.notEqual(SAMPLE_KEY,'pb-sample-workspace-car-gb-v2');

// 12 teams, zero duplicate players across all 12 teams, no fabricated Sleeper IDs.
assert.equal(leagueTeams.length,12);
assert.equal(leagueTeams.filter(t=>t.fictional).length,11);
const seen=new Set();
for(const t of leagueTeams){
 for(const id of t.roster){
  assert.ok(!seen.has(id),`Duplicate player across 12 teams: ${id}`);
  seen.add(id);
  assert.ok(players.find(p=>p.id===id),`Catalog player missing: ${id}`);
 }
}

// Fixture-local K and D/ST entries appended with honest provider.
const kc=players.find(p=>p.id==='fx_def_kc');
const wr=players.find(p=>p.id==='fx_k_reichard');
assert.equal(kc?.name,'Chiefs D/ST');assert.equal(kc?.pos,'DEF');assert.equal(kc?.team,'KC');assert.equal(kc?.provider,'User screenshot');
assert.equal(wr?.name,'Will Reichard');assert.equal(wr?.pos,'K');assert.equal(wr?.team,'MIN');assert.equal(wr?.provider,'User screenshot');

// User's 9 starters, empty bench, canonical slot eligibility including D/ST and K.
assert.deepEqual(LEAGUE_SLOTS,['QB','RB','RB','WR','WR','TE','FLEX','D/ST','K']);
assert.deepEqual(USER_STARTERS,['sl_6804','bijan','sl_9506','sl_8167','sl_11632','bowers','sl_13279','fx_def_kc','fx_k_reichard']);
assert.equal(eligible(kc,'D/ST'),true);assert.equal(eligible(kc,'DEF'),true);assert.equal(eligible(kc,'K'),false);
assert.equal(eligible(wr,'K'),true);assert.equal(eligible(wr,'D/ST'),false);assert.equal(eligible(wr,'FLEX'),false);

// Screenshot ground truth: real zero preserved, Chiefs D/ST unplayed null, total = 124.2 (8/9 played).
assert.equal(SCREENSHOT_PLAYERS.fx_k_reichard.actual,0);
assert.equal(SCREENSHOT_PLAYERS.fx_def_kc.actual,null);

for(const l of Object.values(sampleLeagues)){
 assert.equal(l.teams,12);
 assert.equal(l.scoring,'PPR');
 assert.equal(l.weekNotStated,true);
 assert.equal(l.benchSupplied,false);
 assert.equal(l.roster.length,9,'Empty bench: roster contains only the 9 starters');
 assert.equal(new Set(l.starters).size,9);
 l.starters.forEach((id,i)=>assert.ok(eligible(players.find(p=>p.id===id),LEAGUE_SLOTS[i]),`Slot ${LEAGUE_SLOTS[i]} eligible for ${id}`));
 assert.ok(l.opponentRoster.every(id=>!l.roster.includes(id)),'Opponent roster has no overlap with user starters');

 const s=createSample(players,l.roster,l.starters);
 Object.assign(s,{team:l.team,teamName:l.teamName,name:l.leagueName,teams:12,weekNotStated:true,benchSupplied:false,slots:[...LEAGUE_SLOTS],other:[...l.opponentRoster],opponentName:l.opponent,opponentCode:l.opponentCode,opponentFictional:true});

 const base=practiceSeason(teamSeason(l),s,players,8);
 assert.equal(base.teams.length,12);
 assert.equal(base.home,null);assert.equal(base.away,null);
 assert.equal(base.standings.every(t=>t.played===0),true);
 assert.equal(base.opponentLineup.length,9);

 const live=sampleLiveSeason(base,players,null,8);
 assert.equal(live.live.homeCoverage.covered,8);
 assert.equal(live.live.homeCoverage.required,9);
 assert.equal(live.live.homeCoverage.missing,1);
 assert.equal(live.live.homeCoverage.subtotal,124.2);
 assert.equal(live.live.homeHostProjection.total,132.03);
 assert.equal(live.live.awayCoverage.covered,0);
 assert.equal(live.away,null);

 const teamHtml=samplePage('team',s,players,8,live);
 const matchupHtml=samplePage('matchup',s,players,8,live);
 const standingsHtml=samplePage('standings',s,players,8,live);
 for(const html of [teamHtml,matchupHtml,standingsHtml]){
  assert.ok(!/NaN|undefined/.test(html));
  assert.ok(!/Panthers|Packers|Week 8/.test(html),'No stale Panthers/Packers/Week 8 labels');
  assert.ok(html.includes('Week not stated'));
 }
 assert.ok(teamHtml.includes('From your screenshot'));
 assert.ok(teamHtml.includes('Host proj. (screenshot)'));
 assert.ok(teamHtml.includes('Playbook model'));
 assert.ok(teamHtml.includes('124.2'));
 assert.ok(teamHtml.includes('0.0'),'Real zero for Will Reichard preserved');
 assert.ok(teamHtml.includes('Not played'),'Chiefs D/ST scheduled/not played state');
 assert.ok(teamHtml.includes('DET 6-3, 3:27 1st'));
 assert.ok(teamHtml.includes('vs NE Mon 8:15 PM'));
 assert.ok(teamHtml.includes('Bench not supplied'));
 assert.ok(matchupHtml.includes('Fictional opponent'));
 assert.ok(standingsHtml.includes('Fictional team'));

 // Starter-to-starter swap works when bench is empty (RB1 <-> RB2), while QB swap rejects cleanly.
 const rbBefore=s.lineup[1];
 mutateSample(s,'swap',{slot:1},players);
 assert.notEqual(s.lineup[1],rbBefore);
 assert.throws(()=>mutateSample(s,'swap',{slot:0},players),/bench not supplied/i);
 assert.throws(()=>mutateSample(s,'claim',{player:'allen',bid:0},players),/separate/);
 assert.throws(()=>mutateSample(s,'draft-import',{},players),/separate/);
}
console.log('PASS 12-team PPR fixture: 9 starters, empty bench, 0 duplicates, K/D/ST eligibility, screenshot labels, real zero 0.0, Week not stated, fictional opponents, mutation boundaries');
