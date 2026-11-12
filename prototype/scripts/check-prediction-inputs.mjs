import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildPredictionInputs as build} from '../backend/prediction-inputs.mjs';
const cutoff='2026-10-29T18:00:00Z';
const player={id:'alias',name:'Same Name',position:'WR',team:'ARI',sleeperId:'123',gsisId:'00-1',espnId:'1',rosterAsOf:'2026-10-29T15:00:00Z',status:'Inactive'};
const projection={id:'123',position:'WR',team:'ARI',opponent:'SEA',season:2026,week:8,updatedAt:'2026-10-29T16:00:00Z',points:12};
const feed={season:2026,week:8,retrievedAt:'2026-10-29T17:00:00Z',games:[{id:'game',kickoff:'2026-11-01T18:00:00Z',state:'pre',completed:false,teams:[{team:'ARI'},{team:'SEA'}]}],projections:[projection],actuals:[{id:'123',points:999}]};
const run=(changes={})=>build({catalog:[player],feed,season:2026,week:8,cutoff,asOf:cutoff,...changes});
test('retains aliases, inactive and missing identities; reference remains distinct',()=>{
 const pack=run({catalog:[player,{id:'sl_unknown',name:'Same Name',position:'RB',team:'ARI'}]});
 assert.equal(pack.players.length,2);assert.equal(pack.players[0].referenceProjection.value,12);assert.equal(pack.players[0].roster.status,'Inactive');assert.equal(pack.players[0].playbookProjection.value,null);assert.equal(pack.summary.modelReady,0);assert.equal(pack.players[1].referenceProjection.value,null);
});
test('IDs only, duplicate identities rejected for matching, no name fallback',()=>{
 assert.equal(run({catalog:[{...player,sleeperId:'other'}]}).players[0].referenceProjection.value,null);
 assert.equal(run({catalog:[player,{...player,id:'other'}]}).summary.referenceReady,0);
 assert.throws(()=>run({catalog:[player,player]}),/Duplicate/);
 assert.equal(run({feed:{...feed,projections:[projection,projection]}}).summary.referenceReady,0);
});
test('season week scoring and context gates',()=>{
 for(const patch of [{season:2025},{week:7},{position:'TE'},{opponent:'LAR'},{team:'LAR'}])assert.equal(run({feed:{...feed,projections:[{...projection,...patch}]}}).summary.referenceReady,0);
 for(const patch of [{season:2025},{week:7},{stale:true}])assert.equal(run({feed:{...feed,...patch}}).summary.referenceReady,0);
 assert.throws(()=>run({scoring:'half-ppr'}),/scoring/);assert.throws(()=>run({week:0}));
});
test('unknown timestamps, future data and live/results never admitted',()=>{
 for(const updatedAt of [null,'2026-10-30T00:00:00Z'])assert.equal(run({feed:{...feed,projections:[{...projection,updatedAt}]}}).summary.referenceReady,0);
 for(const patch of [{retrievedAt:'2026-10-30T00:00:00Z'},{games:[{...feed.games[0],state:'in'}]},{games:[{...feed.games[0],completed:true}]},{games:[{...feed.games[0],kickoff:cutoff}]}])assert.equal(run({feed:{...feed,...patch}}).summary.referenceReady,0);
 assert.equal(run({catalog:[{...player,rosterAsOf:'2026-10-30T00:00:00Z'}]}).players[0].roster.status,null);
 assert.equal(run({feed:null}).players.length,1);assert.equal(run({feed:null}).players[0].referenceProjection.value,null);
 assert.equal(run({feed:{...feed,projections:[{...projection,points:0}]}}).players[0].referenceProjection.value,0);
 assert.equal(run({feed:{...feed,projections:[{...projection,points:null}]}}).players[0].referenceProjection.value,null);
});
