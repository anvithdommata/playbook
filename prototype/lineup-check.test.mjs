import test from 'node:test';
import assert from 'node:assert/strict';
import {lineupAlerts,lineupCheckHtml} from './dist/lineup-check.js';
import {injuryStatus} from './dist/forecast-identity.js';

test('lineup alerts report only facts present in the data', () => {
 const starters=[
  {slot:'QB',player:{name:'Q One'},injury:{status:'Questionable'}},
  {slot:'RB',player:null},
  {slot:'WR',player:{name:'Bye Guy',bye:9}},
  {slot:'TE',player:{name:'Out Live'},outForGame:true},
  {slot:'FLEX',player:{name:'Healthy'}},
  {slot:'WR',player:{name:'IR Guy'},injury:{status:'IR'}},
 ];
 const a=lineupAlerts(starters,9);
 assert.deepEqual(a.map(x=>x.level),['bad','bad','bad','bad','info']);
 assert.ok(a.some(x=>/RB slot is empty/.test(x.text)));
 assert.ok(a.some(x=>/on bye in week 9/.test(x.text)));
 assert.ok(!a.some(x=>/Healthy/.test(x.text)));
 assert.equal(lineupAlerts([{slot:'WR',player:{name:'Bye Guy',bye:9}}],8).length,0,'bye only in its week');
 assert.match(lineupCheckHtml([],{starters:[{slot:'QB',player:{name:'x'}}]}),/All 1 starting slots are filled/);
 assert.match(lineupCheckHtml(a,{starters}),/5 issues/);
 assert.doesNotMatch(lineupCheckHtml([{level:'bad',slot:'QB',text:'<img>'}],{starters}),/<img>/);
});

test('injury status needs an exact identity, week and fresh feed', () => {
 const p={id:'a',sleeperId:'1',pos:'WR',team:'GB'},players=[p];
 const feed={season:2026,week:9,stale:false,projections:[{id:'1',position:'WR',team:'GB',injury:'Questionable'}]};
 assert.equal(injuryStatus(p,players,feed,2026,9).status,'Questionable');
 assert.equal(injuryStatus(p,players,feed,2026,8),null);
 assert.equal(injuryStatus(p,players,{...feed,stale:true},2026,9),null);
 assert.equal(injuryStatus({...p,team:'CAR'},[{...p,team:'CAR'}],feed,2026,9),null);
 assert.equal(injuryStatus(p,[p,{...p,id:'b'}],feed,2026,9),null);
 assert.equal(injuryStatus(p,players,{...feed,projections:[{...feed.projections[0],injury:null}]},2026,9),null);
});
