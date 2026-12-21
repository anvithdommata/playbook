// One dependency-free integration check for the browser app's data logic.
// A minimal DOM shell lets us exercise the exported functions without a browser.
import assert from 'node:assert/strict';
const element = { addEventListener() {}, setAttribute() {}, classList: { remove() {} }, value: '', textContent: '', innerHTML: '' };
globalThis.document = { documentElement: { dataset:{}, classList: { toggle() {} } }, querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {} };
globalThis.location = { hash: '#overview' };
globalThis.window = { addEventListener() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const { parsePredictions, validLineup, assistantAnswer, seasons, leagues, players } = await import('./dist/app.js');
assert.deepEqual(parsePredictions('\uFEFFplayer_id,projection\r\n"allen","30.5"\r\nreed,0'), { allen: 30.5, reed: 0 });
for (const csv of [
  'player_id,projection\nallen,',
  'player_id,projection\nallen,Infinity',
  'player_id,projection\nunknown,23',
  'player_id,projection\nallen,23\nallen,24',
  'player_id,projection\n"allen,23',
  'player_id,projection\nallen,201',
  'player_id,projection',
  'name,points\nallen,20'
]) assert.throws(() => parsePredictions(csv));
const {importedSampleCatalog}=await import('./dist/sample-catalog.js');
const fixturePlayers=importedSampleCatalog;
const starting = leagues.syndicate.starters;
assert.equal(starting.length, 9);
assert.ok(validLineup(starting, 'syndicate'));
const outside = leagues.syndicate.opponentRoster[0];
assert.equal(validLineup([outside, ...starting.slice(1)], 'syndicate'), false);
assert.equal(validLineup([...starting.slice(0, 6), starting[0], starting[7], starting[8]], 'syndicate'), false, 'QB cannot fill FLEX');
assert.equal(validLineup([...starting.slice(0, 7), starting[8], starting[7]], 'syndicate'), false, 'K cannot fill D/ST');
assert.equal(leagues.syndicate.teams, 12);
assert.equal(leagues.syndicate.roster.length, 9);
assert.ok(leagues.syndicate.opponentRoster.every(id => !leagues.syndicate.roster.includes(id)));
assert.match(assistantAnswer('Give me my roster outlook'), /unavailable/i);
assert.match(assistantAnswer('Compare Justin Jefferson and Garrett Wilson'), /4\.1 points higher/);
assert.match(assistantAnswer('What changed since the last run?'), /No prior published forecast/);
assert.match(assistantAnswer('Convert to standard scoring'), /cannot accurately convert/);
console.log('Passed: CSV validation, eligible lineups, and grounded assistant calculations.');


for (const season of Object.values(seasons)) {
 assert.equal(season.weeks.length,7);assert.equal(season.teams.length,12);
 assert.ok(season.teams.every(t=>t.wins===0&&t.losses===0));
 assert.ok(season.weeks.every(w=>w.games.every(g=>g.home===null&&g.away===null)));
}
console.log('Passed: 12-team PPR fixtures retain missing historical scores rather than invented results.');

const {matchScore}=await import('./dist/search-utils.js');
assert.ok(matchScore('pla','Players')<matchScore('pla','Display players'));
assert.ok(Number.isFinite(matchScore('jjn','Justin Jefferson')));
assert.equal(matchScore('xyz','Josh Allen'),Infinity);
assert.equal(matchScore('','Standings'),0);
console.log('Passed: command search prefix, fuzzy, empty and missing matches.');

const {state,filtered,projection}=await import('./dist/app.js');
state.nflTeam='BUF';assert.ok(filtered().every(p=>p.team==='BUF'));
state.nflTeam='ALL';state.health='questionable';assert.deepEqual(filtered().map(p=>p.id),['reed']);
state.health='all';state.minPoints='20';state.maxPoints='23';assert.ok(filtered().length>0);assert.ok(filtered().every(p=>projection(p)>=20&&projection(p)<=23));
state.minPoints='100';assert.equal(filtered().length,0);
console.log('Passed: team, designation, point-range and empty player filters.');

const {samplePage,createSample}=await import('./dist/sample-workspace.js');
const {practiceSeason}=await import('./dist/sample-season.js');
for(const key of ['syndicate','dynasty']){
 const l=leagues[key],workspace=createSample(fixturePlayers,l.roster,l.starters);
 for(let week=1;week<=8;week++){
  const season=practiceSeason(seasons[key],workspace,fixturePlayers,week);
  for(const route of ['overview','matchup','team','standings']){
   const html=samplePage(route,workspace,fixturePlayers,week,season);
   assert.ok(!/NaN|undefined/.test(html));
  }
  assert.equal(season.home,null);assert.equal(season.away,null);
 }
}
const {matchupBoard}=await import('./dist/matchup-view.js');
const missing={name:'<script>Team</script>',starters:[],bench:[],score:null,projection:null};
const missingHtml=matchupBoard({left:missing,right:missing,slots:['QB']});
assert.ok(missingHtml.includes('&lt;script&gt;Team&lt;/script&gt;'));
assert.ok(missingHtml.includes('Roster not supplied'));
assert.ok(!missingHtml.includes('<script>'));
assert.ok(!missingHtml.includes('0.0'));
console.log('Passed: matchup/roster/standings rendering across both sample leagues, every week and matchup; missing data and escaped labels.');
