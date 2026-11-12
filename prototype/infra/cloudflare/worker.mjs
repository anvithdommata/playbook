import {primaryHealthy} from '../../backend/live-state.mjs';
import {fallbackSlot} from '../../backend/live-state.mjs';
export async function tick(env,now=Date.now(),fetcher=fetch){
 if(env.ENABLED!=='true'||env.PLAN_VERIFIED!=='true')return 'disabled';
 const get=async id=>{const row=await env.DB.prepare('SELECT value FROM control WHERE id=?').bind(id).first();return row?JSON.parse(row.value):null};
 const primary=await get('primary');if(primaryHealthy(primary,now))return 'primary';
 const slate=await get('slate');if(!slate||now-Date.parse(slate.updatedAt)>86400000)return 'missing-slate';
 const final=slate.final===true&&now>=slate.end&&now<slate.end+300000;
 const slot=final?{tick:'final:'+Math.floor((now-slate.end)/60000)}:fallbackSlot({now,start:slate.start,end:slate.end});if(!slot)return 'outside-window';
 const day=new Date(now).toISOString().slice(0,10),id=day+':'+slot.tick;
 // D1 batch is transactional. The conditional INSERT grants exactly one durable lease;
 // a failed/abandoned request still consumes budget and cannot be replayed.
 const results=await env.DB.batch([
 env.DB.prepare('INSERT OR IGNORE INTO daily(day,remaining) VALUES (?,100)').bind(day),
 env.DB.prepare('INSERT OR IGNORE INTO reservations SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM daily WHERE day=? AND used<? AND remaining>?)').bind(id,day,now,day,final?100:95,final?0:5),
 env.DB.prepare('UPDATE daily SET used=used+1, remaining=remaining-1 WHERE day=? AND EXISTS (SELECT 1 FROM reservations WHERE id=? AND created=?) AND changes()=1').bind(day,id,now)
 ]);
 if(results[1].meta.changes!==1)return 'budget-or-duplicate';
 try{
 // Status is quota-free and reconciles other account consumers before each paid call.
 const status=await fetcher('https://v1.american-football.api-sports.io/status',{headers:{'x-apisports-key':env.API_SPORTS_KEY},signal:AbortSignal.timeout(12000)});const s=await status.json();const r=s.response?.requests;
 if(!status.ok||!s.response?.subscription?.active||!Number.isInteger(r?.current)||!Number.isInteger(r?.limit_day))return 'access-unverified';
 const remaining=Math.max(0,Math.min(100,r.limit_day)-r.current);await env.DB.prepare('UPDATE daily SET remaining=min(remaining,?) WHERE day=?').bind(remaining,day).run();if(remaining<=(final?0:5))return 'account-budget';
 if(primaryHealthy(await get('primary'),Date.now()))return 'primary-recovered';
 // One whole-slate NFL games call, never a player/game fan-out. Raw scores are not fantasy points.
 const response=await fetcher('https://v1.american-football.api-sports.io/games?league=1&season='+encodeURIComponent(slate.season)+'&date='+encodeURIComponent(slate.date),{headers:{'x-apisports-key':env.API_SPORTS_KEY},signal:AbortSignal.timeout(12000)});
 const body=await response.json();if(!response.ok||Object.keys(body.errors||{}).length)throw Error('Provider unavailable');
 const observedAt=new Date().toISOString();await env.DB.prepare('INSERT OR REPLACE INTO control VALUES (?,?)').bind('fallback',JSON.stringify({provider:'API-SPORTS NFL games',observedAt,parameters:{date:slate.date,season:slate.season},body,pointsNormalized:false})).run();return 'collected';
 }catch{return 'source-error'}
}
export default {async scheduled(event,env,ctx){ctx.waitUntil(tick(env,event.scheduledTime))},async fetch(request,env){if(!env.INGEST_TOKEN||request.headers.get('authorization')!=='Bearer '+env.INGEST_TOKEN)return new Response('Unauthorized',{status:401});if(request.method!=='POST'||new URL(request.url).pathname!=='/primary')return new Response('Not found',{status:404});const h=await request.json();if(!['ready','idle','source-error','needs-login'].includes(h.status)||!Number.isFinite(Date.parse(h.heartbeatAt))||h.collectedAt!==null&&!Number.isFinite(Date.parse(h.collectedAt)))return new Response('Invalid heartbeat',{status:400});await env.DB.prepare('INSERT OR REPLACE INTO control VALUES (?,?)').bind('primary',JSON.stringify({status:h.status,heartbeatAt:h.heartbeatAt,collectedAt:h.collectedAt,complete:h.complete===true})).run();return new Response(null,{status:204})}};
