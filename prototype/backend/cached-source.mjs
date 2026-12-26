import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {metrics} from './metrics.mjs';

// Claim and read together so a completed refresh cannot race a new owner.
const claim=`
 local value=redis.call('get',KEYS[1])
 if value then return value end
 if redis.call('set',KEYS[2],ARGV[1],'NX','PX',30000) then return 1 end
 return 0`;
const finish=`
 if redis.call('get',KEYS[2])==ARGV[1] then
  if ARGV[2] then redis.call('set',KEYS[1],ARGV[2],'PX',ARGV[3]) end
  redis.call('del',KEYS[2])
 end`;

async function shared(client,name,load,ttl,now){
 const key='pb:source:'+name, args=[2,key,key+':lock',randomUUID()];
 const count=result=>metrics.cache.inc({cache:name.split(':')[0],result});
 const until=Date.now()+30000;
 try{
  for(let delay=40;;delay=Math.min(delay*2,500)){
   const value=await client.eval(claim,...args);
   if(value===1)break;
   if(value!==0){count('hit');return JSON.parse(value)}
   if(Date.now()>=until)return load().then(data=>({data,at:now()}));
   await sleep(delay);
  }
 }catch{return {data:await load(),at:now()}}
 count('miss');
 let result;
 try{
  result={data:await load(),at:now()};
  return result;
 }finally{
  try{await client.eval(finish,...args,...(result?[JSON.stringify(result),ttl(result.data)]:[]))}catch{}
 }
}

// One cached upstream resource with an explicit lifecycle.
//
//   empty ──get──▶ loading ──ok──▶ fresh ──ttl──▶ refreshing ──ok──▶ fresh
//                     │                               │
//                     └─error─▶ failed                └─error─▶ stale (keeps last data)
//
// `failed` has no data, so the next get() retries at once. `fresh` and `stale` are served
// from memory until the TTL (chosen from the data itself) runs out. Concurrent callers share
// one in-flight request.
export function createCachedSource({redis,name,load,ttl,now=()=>Date.now()}){
 let state={status:'empty'},inflight=null,attemptedAt=0;
 const hasData=()=>Object.hasOwn(state,'data');
 const snapshot=()=>({status:state.status,data:hasData()?state.data:null,error:state.error??null,attemptedAt});
 function get(){
  if(inflight)return inflight;
  if(hasData()&&now()-attemptedAt<ttl(state.data))return Promise.resolve(snapshot());
  attemptedAt=now();
  state=hasData()?{status:'refreshing',data:state.data,error:state.error}:{status:'loading'};
  inflight=(async()=>{
   try{
    if(redis?.ok()&&name){
     const {data,at}=await shared(redis.client,name,load,ttl,now);
     attemptedAt=at;
     state={status:'fresh',data};
    }else state={status:'fresh',data:await load()};
   }
   catch(error){state=hasData()?{status:'stale',data:state.data,error}:{status:'failed',error}}
   finally{inflight=null}
   return snapshot();
  })();
  return inflight;
 }
 return {get,peek:snapshot};
}
