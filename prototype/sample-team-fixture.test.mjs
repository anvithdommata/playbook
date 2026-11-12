import assert from 'node:assert/strict';
import {sampleLeagues,teamFixtures,teamSeason} from './dist/sample-team-fixture.js';
import {importedSampleCatalog as players} from './dist/sample-catalog.js';
import {practiceSeason} from './dist/sample-season.js';
import {createSample,eligible,mutateSample,SAMPLE_KEY} from './dist/sample-workspace.js';
assert.notEqual(SAMPLE_KEY,'pb-sample-workspace-v1');
for(const l of Object.values(sampleLeagues)){
 const s=createSample(players,l.roster,l.starters);s.team=l.team;
 assert.equal(l.teams,2);assert.equal(new Set(l.starters).size,7);
 l.starters.forEach((id,i)=>assert(eligible(players.find(p=>p.id===id),['QB','RB','RB','WR','WR','TE','FLEX'][i])));
 for(const id of l.roster)assert.equal(players.find(p=>p.id===id).team,l.team);
 assert.deepEqual(l.opponentRoster,teamFixtures[l.team==='CAR'?'GB':'CAR'].roster);
 const season=practiceSeason(teamSeason(l),s,players,8);assert.equal(season.home,null);assert.equal(season.away,null);assert.equal(season.incomplete,7);assert(season.standings.every(t=>t.played===0));assert.equal(season.opponentLineup.length,7);
 assert.throws(()=>mutateSample(s,'claim',{player:'allen',bid:0},players),/separate/);
 assert.throws(()=>mutateSample(s,'draft-import',{},players),/separate/);
}
console.log('PASS team purity, eligible starters, opposite roster, null scores, incomplete standings, fixture mutation boundaries');
