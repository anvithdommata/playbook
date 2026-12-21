import assert from 'node:assert/strict';
import {startAssistantTrace} from './backend/assistant-tracing.mjs';
import {createAssistant} from './backend/assistant.mjs';
import {openDatabase} from './backend/db.mjs';
const requests=[];
const client={createRun:async run=>{requests.push(structuredClone(run));},updateRun:async(id,run)=>{requests.push(structuredClone(run));}};
assert.equal(await startAssistantTrace({tracingEnabled:false},{},{client}),null);
const trace=await startAssistantTrace({tracingEnabled:true,model:'gemini-3.8-flash',thinking:'low'}, {task:'compare',promptVersion:'test-v1',questionChars:20,evidenceChars:50,hasLeague:true,tools:['get_player_projections'],question:'private question',evidence:'private roster',apiKey:'private-key',email:'private@example.test'},{client});
assert.ok(trace?.id);await trace.finish({status:'error',statusCode:503,error:'private raw error',answer:'private answer'});
assert.ok(requests.length>=2);const serialized=JSON.stringify(requests);
for(const value of ['private question','private roster','private-key','private@example.test','private raw error','private answer'])assert.ok(!serialized.includes(value));
assert.ok(serialized.includes('metadata-only'));assert.ok(serialized.includes('503'));
const broken={createRun:async()=>{throw Error('private network failure');}};
requests.length=0;
const db=openDatabase(':memory:');
try {
 const assistant=createAssistant(db,{
  getConfig:async()=>({tracingEnabled:true,model:'gemini',thinking:'low',key:'private-key'}),
  readSnapshot:async()=>({season:2026,week:2,players:[],note:'private evidence'}),
  startTrace:(config,details)=>startAssistantTrace(config,details,{client}),
  cliProviders:{
   enabled:true,checkAll:async()=>[{id:'codex',label:'Codex CLI',usable:true}],
   call:async(_,request)=>{
    assert.match(request.user,/private question/);
    assert.match(request.user,/private evidence/);
    return {text:'private answer',usage:{input_tokens:10,output_tokens:3}};
   },
  },
 });
 const user={id:'private user'};
 await assistant.selectProvider(user,{mode:'cli',provider:'codex',model:'gpt-6.3-astra',effort:'medium'});
 assert.equal((await assistant.answer(user,{question:'Explain Playbook projections, private question'})).answer,'private answer');
 for (const [mode,provider,status] of [['byom','openrouter',429],['langchain','gemini',429],['cli','codex',504]]) {
  const connected={provider,model:'test',key:'private credential'};
  let system;
  const fail=async request=>{
   assert.match(request.user ?? request.question,/private question/);
   assert.match(request.user ?? request.evidence,/private evidence/);
   assert.ok(request.system);
   system=request.system;
   throw Object.assign(new Error('private raw failure with private answer'),{status,safe:true});
  };
  const failing=createAssistant(db,{
   getConfig:async()=>({tracingEnabled:true,model:'gemini',thinking:'low',key:'private key'}),
   readSnapshot:async()=>({season:2026,week:2,players:[],note:'private evidence'}),
   startTrace:(config,details)=>startAssistantTrace(config,details,{client}),
   credentials:{status:async()=>({connected}),resolve:async()=>connected},
   invoke:fail,callUserModel:(_,request)=>fail(request),
   cliProviders:{enabled:true,checkAll:async()=>[{id:'codex',label:'Codex CLI',usable:true}],
    call:(_,request)=>fail(request)},
  });
  const account={id:'private user '+mode};
  await failing.selectProvider(account,{mode,provider});
  const offset=requests.length;
  await assert.rejects(failing.answer(account,{question:'Explain Playbook projections, private question'}),{status});
  const runs=requests.slice(offset);
  assert.equal(runs.length,2);
  const [start,end]=runs;
  assert.equal(start.extra.metadata.mode,mode);
  assert.equal(start.extra.metadata.provider,provider);
  assert.equal(start.extra.metadata.privacy,'metadata-only');
  assert.equal(end.outputs.status,'error');
  assert.equal(end.outputs.statusCode,status);
  assert.equal(end.error,'Assistant error ('+status+')');
  assert.doesNotMatch(JSON.stringify(runs),/private|Explain Playbook projections|Evidence JSON/);
  assert.ok(!JSON.stringify(runs).includes(JSON.stringify(system)));
 }
} finally {db.close()}
assert.equal(requests[1].outputs.outputTokens,3);
const metadata=requests[0].extra.metadata;
assert.equal(metadata.mode,'cli');
assert.equal(metadata.provider,'codex');
assert.equal(metadata.model,'gpt-6.3-astra');
assert.equal(metadata.thinking,'medium');
assert.doesNotMatch(JSON.stringify(requests),/private/);
assert.equal(await startAssistantTrace({tracingEnabled:true,model:'test'}, {task:'compare'},{client:broken}),null);
console.log('PASS: explicit LangSmith traces omit question/evidence/credentials/raw errors/answers and fail open on tracing failure. No external requests.');
