import test from 'node:test';
import assert from 'node:assert/strict';
import {validateModelReadiness,readModelReadiness} from './backend/model-readiness.mjs';
const context={season:2026,week:8,cutoff:'2026-10-29T23:00:00Z'};
test('real fixed artifact retains all catalog identities',()=>{
 const p=readModelReadiness(context);
 assert.equal(p.players.length,840);assert.equal(new Set(p.players.map(r=>r.id)).size,840);
 assert.equal(p.summary.outputAvailable,0);
 assert.throws(()=>readModelReadiness({...context,week:7}));
});
test('fixture zero, missing, duplicate, stale and ready claims',()=>{
 const p={schema:'playbook.full-catalog-readiness.v1',...context,summary:{catalogRows:2},players:[{id:'a',modelReady:false,blockers:['FEATURES_UNKNOWN'],inference:{output:{value:0}}},{id:'b',modelReady:false,blockers:['NO_OUTPUT'],inference:{output:null}}]};
 assert.equal(validateModelReadiness(p,context).players[0].inference.output.value,0);
 for(const change of [q=>q.players[1].id='a',q=>q.week=7,q=>q.players[0].modelReady=true,q=>q.players[0].inference.output.value=null]){
 const q=structuredClone(p);change(q);assert.throws(()=>validateModelReadiness(q,context));
 }
});
