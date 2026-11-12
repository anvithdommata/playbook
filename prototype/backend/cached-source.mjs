// One cached upstream resource with an explicit lifecycle.
//
//   empty ──get──▶ loading ──ok──▶ fresh ──ttl──▶ refreshing ──ok──▶ fresh
//                     │                               │
//                     └─error─▶ failed                └─error─▶ stale (keeps last data)
//
// `failed` has no data, so the next get() retries at once. `fresh` and `stale` are served
// from memory until the TTL (chosen from the data itself) runs out. Concurrent callers share
// one in-flight request.
export function createCachedSource({load,ttl,now=()=>Date.now()}){
 let state={status:'empty'},inflight=null,attemptedAt=0;
 const hasData=()=>Object.hasOwn(state,'data');
 const snapshot=()=>({status:state.status,data:hasData()?state.data:null,error:state.error??null,attemptedAt});
 function get(){
  if(inflight)return inflight;
  if(hasData()&&now()-attemptedAt<ttl(state.data))return Promise.resolve(snapshot());
  attemptedAt=now();
  state=hasData()?{status:'refreshing',data:state.data,error:state.error}:{status:'loading'};
  inflight=(async()=>{
   try{state={status:'fresh',data:await load()}}
   catch(error){state=hasData()?{status:'stale',data:state.data,error}:{status:'failed',error}}
   finally{inflight=null}
   return snapshot();
  })();
  return inflight;
 }
 return {get,peek:snapshot};
}
