import {dataPath} from './data-path.mjs';
﻿import {readFile} from 'node:fs/promises';
import {primaryHealthy} from './live-state.mjs';
import {sendPrimaryHeartbeat} from './primary-heartbeat.mjs';

export async function readLiveStatus({read=()=>readFile(dataPath('primary-heartbeat.json'),'utf8'),now=Date.now()}={}){
 let h;try{h=JSON.parse(await read())}catch{return {status:'not-started',primaryFresh:false,heartbeatAt:null,collectedAt:null,complete:false}}
 const valid=t=>typeof t==='string'&&Number.isFinite(Date.parse(t))?t:null;
 const result={status:['ready','raw-collected','idle','needs-login','source-error'].includes(h.status)?h.status:'unverified',heartbeatAt:valid(h.heartbeatAt),collectedAt:valid(h.collectedAt),complete:h.complete===true};
 return {...result,primaryFresh:primaryHealthy(result,now)};
}
const HEARTBEAT={idle:{send:'sending',stop:'stopped'},sending:{done:'idle',stop:'stopped'},stopped:{}};
export function startHeartbeatTransport({url,token,read=readLiveStatus,send=sendPrimaryHeartbeat,intervalMs=30000}={}){
 if(!url||!token)return ()=>{};
 // idle ⇄ sending; stopped is final. A tick that fires while sending is skipped, not queued.
 let phase='idle';
 const transition=event=>{const to=HEARTBEAT[phase]?.[event];if(!to)return false;phase=to;return true;};
 const tick=async()=>{if(!transition('send'))return;try{await send(await read(),{url,token})}catch{console.error('Primary heartbeat transport unavailable')}finally{transition('done')}};
 const timer=setInterval(tick,intervalMs);timer.unref?.();void tick();return ()=>{transition('stop');clearInterval(timer)};
}
