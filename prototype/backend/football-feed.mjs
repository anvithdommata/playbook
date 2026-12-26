import {publicFootballOperation} from './web-operations.mjs';
import {createCachedSource} from './cached-source.mjs';
const publicFetch=async(url,options)=>{if(url.startsWith('https://site.api.espn.com/')){const data=await publicFootballOperation(url.split('/').at(-1));return {ok:true,json:async()=>data}}return fetch(url,options)};
﻿// Public read-only providers, cached app-wide; no passwords or LLM extraction.
export function normalizeFootball(board,news,projections,actuals,now=new Date()){
 const records=rows=>(Array.isArray(rows)?rows:[]).map(r=>({id:r.player_id,name:[r.player?.first_name,r.player?.last_name].filter(Boolean).join(' '),position:r.player?.position,team:r.team,opponent:r.opponent,week:r.week,season:Number(r.season),points:Number.isFinite(r.stats?.pts_ppr)?r.stats.pts_ppr:null,injury:r.player?.injury_status||null,updatedAt:r.updated_at||r.last_modified||null}));
 return {retrievedAt:now.toISOString(),season:board.season?.year,week:board.week?.number,provider:'ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)',games:(board.events||[]).map(e=>({id:e.id,name:e.name,kickoff:e.date,state:e.status?.type?.state,detail:e.status?.type?.shortDetail,period:e.status?.period,clock:e.status?.displayClock,completed:!!e.status?.type?.completed,teams:(e.competitions?.[0]?.competitors||[]).map(t=>({team:t.team?.abbreviation,score:t.score,homeAway:t.homeAway}))})),articles:(news.articles||[]).slice(0,30).map(a=>({headline:a.headline,url:a.links?.web?.href,published:a.published})).filter(a=>a.headline&&/^https:\/\//.test(a.url||'')),projections:records(projections),actuals:records(actuals)};
}
export function createFootballFeed({redis,fetcher=publicFetch,now=()=>Date.now()}={}){
 async function json(url){const r=await fetcher(url,{signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('Public football source returned '+r.status);return r.json()}
 // Live games refresh every minute; otherwise every 15 minutes.
 const source=createCachedSource({redis,name:'football',now,ttl:data=>data.games.some(g=>g.state==='in')?60000:900000,load:async()=>{const [board,news]=await Promise.all([json('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'),json('https://site.api.espn.com/apis/site/v2/sports/football/nfl/news')]);const year=board.season?.year,week=board.week?.number;if(!Number.isInteger(year)||!Number.isInteger(week))throw Error('Schedule season/week unavailable');
   const urls=['projections','stats'].map(kind=>`https://api.sleeper.app/${kind}/nfl/${year}/${week}?season_type=regular`);
   const results=await Promise.allSettled(urls.map(json));const data=normalizeFootball(board,news,results[0].status==='fulfilled'?results[0].value:[],results[1].status==='fulfilled'?results[1].value:[],new Date(now()));data.partial=results.some(r=>r.status==='rejected');return data;
 }});
 async function get(){
  const s=await source.get();
  if(s.status==='failed')throw Object.assign(Error('Football sources unavailable. Retry later.'),{status:503,safe:true});
  return {...s.data,stale:s.status==='stale',error:s.status==='stale'?s.error.message:null};
 }
 return {get};
}
