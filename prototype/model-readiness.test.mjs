import {fileURLToPath} from 'node:url';
process.env.MODEL_ARTIFACT_DIR=fileURLToPath(new URL('./test-fixtures/readiness/',import.meta.url));
﻿import test from 'node:test';
import assert from 'node:assert/strict';
import {validateModelReadiness,readModelReadiness} from './backend/model-readiness.mjs';
const context={season:2025,week:9,cutoff:'2025-11-01T23:00:00Z'};
test('manifest fixture artifact retains all catalog identities',()=>{
 const p=readModelReadiness(context);
 assert.equal(p.players.length,2);assert.equal(new Set(p.players.map(r=>r.id)).size,2);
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

test('rejects paths outside the manifest directory and missing artifacts',async()=>{
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const root=mkdtempSync(join(tmpdir(),'playbook-manifest-'));
 const previous=process.env.MODEL_ARTIFACT_DIR;
 try{
  process.env.MODEL_ARTIFACT_DIR=root;
  assert.throws(()=>readModelReadiness(),{code:'ENOENT'});
  for(const path of ['../private.json',join(tmpdir(),'private.json')]){
   writeFileSync(join(root,'latest.json'),JSON.stringify({schema:'v1',path,...context}));
   assert.throws(()=>readModelReadiness(),/Invalid artifact path/);
  }
 }finally{
  process.env.MODEL_ARTIFACT_DIR=previous;
  rmSync(root,{recursive:true,force:true});
 }
});
