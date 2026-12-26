// Per-user token budget for the owner's shared model key.
// Each user may spend at most 1/share of the owner's budget in any rolling 5-hour window and
// any rolling 7-day window. A call reserves an estimate first (so concurrent calls cannot both
// slip under the cap), then the reservation is replaced by the provider's reported usage.
// Calls made with a user's own key are recorded (byo=1) but never count against the owner's budget.
export const FIVE_HOURS=5*3600000,WEEK=7*86400000;

export function createTokenBudget(db,{now=()=>Date.now()}={}){
 const sum=async (user,since)=>(await db.one('SELECT COALESCE(SUM(tokens),0) n FROM assistant_token_events WHERE user_id=? AND byo=0 AND at>?', user,since)).n;
 const oldest=async (user,since)=>(await db.one('SELECT MIN(at) t FROM assistant_token_events WHERE user_id=? AND byo=0 AND at>?', user,since)).t;
 const caps=c=>({fiveHour:Math.floor(c.ownerTokens5h/c.userShare),week:Math.floor(c.ownerTokensWeek/c.userShare)});

 async function usage(user,config){
  const t=now(),cap=caps(config),used5=await sum(user,t-FIVE_HOURS),usedW=await sum(user,t-WEEK);
  const resets=async (win,used,limit)=>used<limit?null:new Date((await oldest(user,t-win)||t)+win).toISOString();
  return {share:config.userShare,fiveHour:{limit:cap.fiveHour,used:used5,remaining:Math.max(0,cap.fiveHour-used5),resetsAt:await resets(FIVE_HOURS,used5,cap.fiveHour)},
   week:{limit:cap.week,used:usedW,remaining:Math.max(0,cap.week-usedW),resetsAt:await resets(WEEK,usedW,cap.week)}};
 }
 /** Reserve `estimate` tokens or throw 429. Returns the reservation id. Call inside a transaction that locks the budget. */
 async function reserve(user,estimate,config,{byo=false}={}){
  if(!byo){
   const u=await usage(user,config);
   const when=iso=>iso?new Date(iso).toLocaleString('en-US',{weekday:'short',hour:'numeric',minute:'2-digit',timeZone:'UTC'})+' UTC':'soon';
   if(u.fiveHour.used+estimate>u.fiveHour.limit)throw Object.assign(new Error(`You've used your 5-hour assistant allowance (${u.fiveHour.limit.toLocaleString()} tokens). It frees up gradually; the oldest use expires ${when(u.fiveHour.resetsAt||new Date((await oldest(user,now()-FIVE_HOURS)||now())+FIVE_HOURS).toISOString())}. You can also connect your AI in Account.`),{status:429,safe:true});
   if(u.week.used+estimate>u.week.limit)throw Object.assign(new Error(`You've used your weekly assistant allowance (${u.week.limit.toLocaleString()} tokens). The oldest use expires ${when(u.week.resetsAt||new Date((await oldest(user,now()-WEEK)||now())+WEEK).toISOString())}. You can also connect your AI in Account.`),{status:429,safe:true});
  }
  return (await db.one('INSERT INTO assistant_token_events(user_id,at,tokens,byo) VALUES(?,?,?,?) RETURNING id', user,now(),Math.max(0,Math.ceil(estimate)),byo?1:0)).id;
 }
 /** Replace a reservation with actual usage. Without usage numbers the estimate stays. */
 async function settle(id,actual){if(Number.isFinite(actual)&&actual>0)await db.run('UPDATE assistant_token_events SET tokens=?,settled=1 WHERE id=?', Math.ceil(actual),id);else await db.run('UPDATE assistant_token_events SET settled=1 WHERE id=?', id)}
 async function prune(){await db.run('DELETE FROM assistant_token_events WHERE at<?', now()-WEEK-86400000)}
 return {usage,reserve,settle,prune,caps};
}

/** Rough prompt size: about four characters per token, plus the output cap. */
export const estimateTokens=(...texts)=>Math.ceil(texts.reduce((n,t)=>n+String(t||'').length,0)/4);
