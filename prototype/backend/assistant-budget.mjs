// Per-user token budget for the owner's shared model key.
// Each user may spend at most 1/share of the owner's budget in any rolling 5-hour window and
// any rolling 7-day window. A call reserves an estimate first (so concurrent calls cannot both
// slip under the cap), then the reservation is replaced by the provider's reported usage.
// Calls made with a user's own key are recorded (byo=1) but never count against the owner's budget.
export const FIVE_HOURS=5*3600000,WEEK=7*86400000;

export function createTokenBudget(db,{now=()=>Date.now()}={}){
 db.exec('CREATE TABLE IF NOT EXISTS assistant_token_events(id INTEGER PRIMARY KEY,user_id TEXT NOT NULL,at INTEGER NOT NULL,tokens INTEGER NOT NULL,byo INTEGER NOT NULL DEFAULT 0,settled INTEGER NOT NULL DEFAULT 0)');
 db.exec('CREATE INDEX IF NOT EXISTS assistant_token_events_user_at ON assistant_token_events(user_id,at)');
 const sum=(user,since)=>db.prepare('SELECT COALESCE(SUM(tokens),0) n FROM assistant_token_events WHERE user_id=? AND byo=0 AND at>?').get(user,since).n;
 const oldest=(user,since)=>db.prepare('SELECT MIN(at) t FROM assistant_token_events WHERE user_id=? AND byo=0 AND at>?').get(user,since).t;
 const caps=c=>({fiveHour:Math.floor(c.ownerTokens5h/c.userShare),week:Math.floor(c.ownerTokensWeek/c.userShare)});

 function usage(user,config){
  const t=now(),cap=caps(config),used5=sum(user,t-FIVE_HOURS),usedW=sum(user,t-WEEK);
  const resets=(win,used,limit)=>used<limit?null:new Date((oldest(user,t-win)||t)+win).toISOString();
  return {share:config.userShare,fiveHour:{limit:cap.fiveHour,used:used5,remaining:Math.max(0,cap.fiveHour-used5),resetsAt:resets(FIVE_HOURS,used5,cap.fiveHour)},
   week:{limit:cap.week,used:usedW,remaining:Math.max(0,cap.week-usedW),resetsAt:resets(WEEK,usedW,cap.week)}};
 }
 /** Reserve `estimate` tokens or throw 429. Returns the reservation id. Call inside a write transaction. */
 function reserve(user,estimate,config,{byo=false}={}){
  if(!byo){
   const u=usage(user,config);
   const when=iso=>iso?new Date(iso).toLocaleString('en-US',{weekday:'short',hour:'numeric',minute:'2-digit',timeZone:'UTC'})+' UTC':'soon';
   if(u.fiveHour.used+estimate>u.fiveHour.limit)throw Object.assign(new Error(`You've used your 5-hour assistant allowance (${u.fiveHour.limit.toLocaleString()} tokens). It frees up gradually; the oldest use expires ${when(u.fiveHour.resetsAt||new Date((oldest(user,now()-FIVE_HOURS)||now())+FIVE_HOURS).toISOString())}. You can also connect your own model in Account.`),{status:429,safe:true});
   if(u.week.used+estimate>u.week.limit)throw Object.assign(new Error(`You've used your weekly assistant allowance (${u.week.limit.toLocaleString()} tokens). The oldest use expires ${when(u.week.resetsAt||new Date((oldest(user,now()-WEEK)||now())+WEEK).toISOString())}. You can also connect your own model in Account.`),{status:429,safe:true});
  }
  return Number(db.prepare('INSERT INTO assistant_token_events(user_id,at,tokens,byo) VALUES(?,?,?,?)').run(user,now(),Math.max(0,Math.ceil(estimate)),byo?1:0).lastInsertRowid);
 }
 /** Replace a reservation with actual usage. Without usage numbers the estimate stays. */
 function settle(id,actual){if(Number.isFinite(actual)&&actual>0)db.prepare('UPDATE assistant_token_events SET tokens=?,settled=1 WHERE id=?').run(Math.ceil(actual),id);else db.prepare('UPDATE assistant_token_events SET settled=1 WHERE id=?').run(id)}
 function prune(){db.prepare('DELETE FROM assistant_token_events WHERE at<?').run(now()-WEEK-86400000)}
 return {usage,reserve,settle,prune,caps};
}

/** Rough prompt size: about four characters per token, plus the output cap. */
export const estimateTokens=(...texts)=>Math.ceil(texts.reduce((n,t)=>n+String(t||'').length,0)/4);
