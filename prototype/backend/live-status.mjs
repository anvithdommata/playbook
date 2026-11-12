import {readFile} from 'node:fs/promises';
import {primaryHealthy} from './live-state.mjs';
import {sendPrimaryHeartbeat} from './primary-heartbeat.mjs';
const source=new URL('../data/primary-heartbeat.json',import.meta.url);
export async function readLiveStatus({read=()=>readFile(source,'utf8'),now=Date.now()}={}){
 let h;try{h=JSON.parse(await read())}catch{return {status:'not-started',primaryFresh:false,heartbeatAt:null,collectedAt:null,complete:false}}
 const valid=t=>typeof t==='string'&&Number.isFinite(Date.parse(t))?t:null;
 const result={status:['ready','raw-collected','idle','needs-login','source-error'].includes(h.status)?h.status:'unverified',heartbeatAt:valid(h.heartbeatAt),collectedAt:valid(h.collectedAt),complete:h.complete===true};
 return {...result,primaryFresh:primaryHealthy(result,now)};
}
export function startHeartbeatTransport({url,token,read=readLiveStatus,send=sendPrimaryHeartbeat,intervalMs=30000}={}){
 if(!url||!token)return ()=>{};
 // idle ⇄ sending; stopped is final. A tick that fires while sending is skipped, not queued.
 let phase='idle';const tick=async()=>{if(phase!=='idle')return;phase='sending';try{await send(await read(),{url,token})}catch{console.error('Primary heartbeat transport unavailable')}finally{if(phase==='sending')phase='idle'}};
 const timer=setInterval(tick,intervalMs);timer.unref?.();void tick();return ()=>{phase='stopped';clearInterval(timer)};
}
