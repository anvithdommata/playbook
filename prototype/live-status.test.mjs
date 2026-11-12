import assert from 'node:assert/strict';
import {readLiveStatus,startHeartbeatTransport} from './backend/live-status.mjs';
const now=Date.now(),date=new Date(now).toISOString();assert.equal((await readLiveStatus({read:async()=>{throw Error('missing')}})).status,'not-started');
const raw=await readLiveStatus({read:async()=>JSON.stringify({status:'raw-collected',heartbeatAt:date,collectedAt:date,complete:true,url:'PRIVATE',cookie:'SECRET'}),now});assert.equal(raw.primaryFresh,false);assert(!JSON.stringify(raw).includes('PRIVATE'));assert(!JSON.stringify(raw).includes('SECRET'));
assert.equal((await readLiveStatus({read:async()=>JSON.stringify({status:'ready',heartbeatAt:date,collectedAt:date,complete:true}),now})).primaryFresh,true);
assert.equal((await readLiveStatus({read:async()=>JSON.stringify({status:'ready',heartbeatAt:date,collectedAt:new Date(now-100000).toISOString(),complete:true}),now})).primaryFresh,false);
let sends=0;const stop=startHeartbeatTransport({send:async()=>sends++});stop();assert.equal(sends,0);console.log('PASS: status redaction, missing/stale/raw states, ready freshness and unconfigured transport idle.');
