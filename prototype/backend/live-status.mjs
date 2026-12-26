import {dataPath} from './data-path.mjs';
import {readFile} from 'node:fs/promises';
import {primaryHealthy} from './live-state.mjs';

export async function readLiveStatus({read=()=>readFile(dataPath('primary-heartbeat.json'),'utf8'),now=Date.now()}={}){
 let h;try{h=JSON.parse(await read())}catch{return {status:'not-started',primaryFresh:false,heartbeatAt:null,collectedAt:null,complete:false}}
 const valid=t=>typeof t==='string'&&Number.isFinite(Date.parse(t))?t:null;
 const result={status:['ready','raw-collected','idle','needs-login','source-error'].includes(h.status)?h.status:'unverified',heartbeatAt:valid(h.heartbeatAt),collectedAt:valid(h.collectedAt),complete:h.complete===true};
 return {...result,primaryFresh:primaryHealthy(result,now)};
}
