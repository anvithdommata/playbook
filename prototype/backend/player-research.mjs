import {dataPath} from './data-path.mjs';
import {readFile} from 'node:fs/promises';
import {createCachedSource} from './cached-source.mjs';

const statKeys={passYards:'pass_yd',passTD:'pass_td',interceptions:'pass_int',passAttempts:'pass_att',passCompletions:'pass_cmp',rushYards:'rush_yd',rushTD:'rush_td',rushAttempts:'rush_att',receptions:'rec',receiveYards:'rec_yd',receiveTD:'rec_td',targets:'rec_tgt',fumblesLost:'fum_lost',fumbles:'fum',twoPoint:'pass_2pt',gamesPlayed:'gp',offensiveSnaps:'off_snp'};
const finite=value=>Number.isFinite(value)?value:null;
const text=value=>typeof value==='string'?value.slice(0,500):null;
const numeric=value=>value!==null&&value!==''&&value!==undefined&&Number.isFinite(Number(value))?Number(value):null;
const iso=value=>{const n=typeof value==='number'?value:Date.parse(value);return Number.isFinite(n)?new Date(n).toISOString():null};
const team=value=>({WSH:'WAS',JAC:'JAX',LA:'LAR'}[value]||value);
export function normalizeResearchStats(stats={}){const result=Object.fromEntries(Object.entries(statKeys).map(([key,source])=>[key,finite(stats?.[source])]));const twoPoint=['pass_2pt','rush_2pt','rec_2pt'].map(k=>stats?.[k]).filter(Number.isFinite);result.twoPoint=twoPoint.length?twoPoint.reduce((sum,n)=>sum+n,0):null;return result}
const urlSafe=value=>{try{const u=new URL(value);return u.protocol==='https:'?u.href:null}catch{return null}};
const failure=(status,message)=>Object.assign(Error(message),{status});
const byIdentity=(row,id,season,week=null)=>row&&String(row.player_id)===String(id)&&Number(row.season)===season&&row.season_type==='regular'&&(week===null?row.week===null:Number(row.week)===week);

export function createPlayerResearch({db,redis,footballFeed,fetcher=fetch,readPlayerMap=async()=>JSON.parse(await readFile(dataPath('sleeper-player-map.json'),'utf8')),now=()=>Date.now()}={}){
 const sources=new Map(),maxSources=500;
 const directorySource=createCachedSource({load:()=>readPlayerMap(),ttl:()=>60000,now});
 async function getJson(url,ttl){
  let cached=sources.get(url);
  if(!cached){
   if(sources.size>=maxSources)sources.delete(sources.keys().next().value);
   cached=createCachedSource({redis,name:'research:'+url,
    load:async()=>{
     const response=await fetcher(url,{signal:AbortSignal.timeout(10000)});
     if(!response.ok)throw Error('Provider returned '+response.status);
     return {data:await response.json(),asOf:new Date(now()).toISOString()};
    },
    ttl:()=>ttl,
    now,
   });
   sources.set(url,cached);
  }
  const snap=await cached.get();
  if(snap.data)return {data:snap.data.data,asOf:snap.data.asOf,stale:snap.status==='stale'};
  throw Error('Public research source unavailable');
 }
 async function directory(){
  const snap=await directorySource.get();
  if(snap.data)return snap.data;
  throw snap.error||Error('Player directory unavailable');
 }
 return {async get(id,{season,week}={}){
  if(!Number.isInteger(season)||season<2000||season>2100||!Number.isInteger(week)||week<1||week>18)throw failure(400,'Choose a regular-season year and week');
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,60}$/.test(id))throw failure(404,'Player not found');
  const p=await db.one('SELECT c.id,c.name,c.position,c.team,i.sleeper,i.espn FROM player_catalog c LEFT JOIN player_identity i ON i.player=c.id WHERE c.id=?',id);
  if(!p)throw failure(404,'Player not found');
  const missing=[],sources=[];
  const source=(provider,url,result,kind)=>{if(result)sources.push({provider,url,kind,asOf:result.asOf,retrievedAt:result.asOf,providerUpdatedAt:null,stale:!!result.stale,scoring:provider==='Sleeper'?'sleeper:pts_ppr':null});return result?.data??null};
  let metadata=null,metadataAsOf=null;
  try{const map=await directory(),candidate=p.sleeper?map.players?.[String(p.sleeper)]:null;if(candidate&&String(candidate.player_id)===String(p.sleeper)&&candidate.position===p.position){metadata=candidate;metadataAsOf=iso(map.time);sources.push({provider:'Sleeper player directory',kind:'profile',asOf:metadataAsOf,stale:now()-Number(map.time)>86400000})}}catch{missing.push('Player directory unavailable')}
  const sid=p.sleeper&&/^\d+$/.test(String(p.sleeper))?String(p.sleeper):null;
  const base=sid?`https://api.sleeper.app/stats/nfl/player/${sid}?season_type=regular&season=${season}`:null;
  const scheduleUrl=/^[A-Z]{2,3}$/.test(p.team||'')?`https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${p.team.toLowerCase()}/schedule?season=${season}&seasontype=2`:null;
  const newsUrl='https://site.api.espn.com/apis/site/v2/sports/football/nfl/news?limit=100';
  const projectionUrl=sid?`https://api.sleeper.app/projections/nfl/player/${sid}?season_type=regular&season=${season}&grouping=week`:null;
  const tasks=[base?getJson(base+'&grouping=week',300000):Promise.resolve(null),base?getJson(base,3600000):Promise.resolve(null),scheduleUrl?getJson(scheduleUrl,3600000):Promise.resolve(null),getJson(newsUrl,300000),projectionUrl?getJson(projectionUrl,300000):Promise.resolve(null),footballFeed?.get?footballFeed.get():Promise.resolve(null)];
  const results=await Promise.allSettled(tasks),read=(i,label)=>{if(results[i].status==='rejected'){missing.push(label+' unavailable');return null}return results[i].value};
  const weeklyResult=read(0,'Weekly stats'),aggregateResult=read(1,'Season statistics'),scheduleResult=read(2,'Team schedule'),newsResult=read(3,'NFL news'),projectionsResult=read(4,'Weekly reference projections'),feed=read(5,'Current NFL feed');
  const weekly=source('Sleeper',base?base+'&grouping=week':null,weeklyResult,'weekly statistics');
  const aggregate=source('Sleeper',base,aggregateResult,'season statistics');
  const scheduleData=source('ESPN',scheduleUrl,scheduleResult,'team schedule');
  const newsData=source('ESPN',newsUrl,newsResult,'NFL news');
  const projectionData=source('Sleeper',projectionUrl,projectionsResult,'weekly reference projections');
  const schedule=[];
  if(Number(scheduleData?.season?.year)===season||Number(scheduleData?.requestedSeason?.year)===season||Number(scheduleData?.requestedSeason)===season){
   for(const e of scheduleData.events||[]){
    const eventWeek=Number(e.week?.number),competitors=e.competitions?.[0]?.competitors||[],own=competitors.find(c=>team(c.team?.abbreviation)===team(p.team)),other=competitors.find(c=>team(c.team?.abbreviation)!==team(p.team));
    if(!own||!other||!Number.isInteger(eventWeek)||eventWeek<1||eventWeek>18||(e.season?.year&&Number(e.season.year)!==season))continue;
    const status=e.status||e.competitions?.[0]?.status;
    schedule.push({week:eventWeek,gameId:String(e.id),id:String(e.id),name:text(e.name),kickoff:iso(e.date),opponent:team(other.team.abbreviation),homeAway:own.homeAway||null,completed:status?.type?.completed===true,state:status?.type?.state||null,detail:status?.type?.shortDetail||null,period:finite(status?.period),clock:text(status?.displayClock),teams:competitors.map(c=>({team:team(c.team?.abbreviation),homeAway:c.homeAway||null,score:typeof c.score==='object'?text(c.score.displayValue)??finite(c.score.value):text(c.score)??finite(c.score)}))});
   }
  }
  schedule.sort((a,b)=>a.week-b.week);
  const history=[];
  if(weekly&&typeof weekly==='object'&&!Array.isArray(weekly))for(const [key,row] of Object.entries(weekly)){
   const w=Number(key);if(!Number.isInteger(w)||w<1||w>week||!byIdentity(row,sid,season,w)||row.game_id==='season')continue;
   if(!row.stats||typeof row.stats!=='object'||(!Object.keys(row.stats).length&&!row.game_id))continue;
   const match=schedule.find(g=>g.week===w&&g.opponent===team(row.opponent));
   history.push({week:w,points:finite(row.stats.pts_ppr),stats:normalizeResearchStats(row.stats),opponent:team(row.opponent)||null,team:team(row.team)||null,gameId:row.game_id?String(row.game_id):null,kickoff:match?.kickoff||null,homeAway:typeof row.is_away_team==='boolean'?(row.is_away_team?'away':'home'):match?.homeAway||null,source:'Sleeper pts_ppr reference',asOf:iso(row.updated_at||row.last_modified),completed:match?.completed??null});
  }
  history.sort((a,b)=>a.week-b.week);
  const projections=[];
  if(projectionData&&typeof projectionData==='object'&&!Array.isArray(projectionData))for(const [key,row] of Object.entries(projectionData)){
   const w=Number(key);if(!Number.isInteger(w)||w<1||w>18||!byIdentity(row,sid,season,w))continue;
   projections.push({week:w,points:finite(row.stats?.pts_ppr),stats:normalizeResearchStats(row.stats),opponent:team(row.opponent)||null,asOf:iso(row.updated_at||row.last_modified),source:'Sleeper pts_ppr reference projection'});
  }
  projections.sort((a,b)=>a.week-b.week);
  for(const game of schedule){game.projection=projections.find(r=>r.week===game.week&&r.opponent===game.opponent)?.points??null;game.actual=history.find(r=>r.week===game.week&&r.opponent===game.opponent)?.points??null;}
  for(const row of history)row.projection=projections.find(r=>r.week===row.week&&r.opponent===row.opponent)?.points??null;
  const feedMatches=Number(feed?.season)===season&&Number(feed?.week)===week;
  const lookup=kind=>{const rows=feedMatches?(feed[kind]||[]).filter(r=>String(r.id)===sid&&Number(r.season)===season&&Number(r.week)===week&&r.position===p.position&&team(r.team)===team(p.team)):[];return rows.length===1?rows[0]:null};
  const actual=lookup('actuals'),projection=lookup('projections'),weekRow=history.find(r=>r.week===week),currentGame=feedMatches?(feed.games||[]).filter(g=>g.teams?.some(t=>team(t.team)===team(p.team))):[];
  let game=currentGame.length===1?currentGame[0]:schedule.find(g=>g.week===week)||null;
  const scheduled=game?schedule.find(g=>g.gameId===String(game.id||game.gameId)):null;
  if(game&&scheduled?.teams?.length===2&&(game.teams?.length||0)<2)game={...game,teams:scheduled.teams};
  const current={actual:finite(actual?.points)??weekRow?.points??null,baseline:finite(projection?.points)??projections.find(r=>r.week===week&&r.opponent===weekRow?.opponent)?.points??null,stats:weekRow?.stats||normalizeResearchStats(),game,injury:actual?.injury??projection?.injury??metadata?.injury_status??null,asOf:iso(actual?.updatedAt)||weekRow?.asOf||null};
  if(feedMatches)sources.push({provider:'ESPN schedule/news; Sleeper PPR stats/projections',kind:'current week references',asOf:feed.retrievedAt||null,stale:!!feed.stale,scoring:'sleeper:pts_ppr'});
  const exactNews=(newsData?.articles||[]).filter(a=>(a.categories||[]).some(c=>c.type==='athlete'&&p.espn&&String(c.athleteId||c.athlete?.id)===String(p.espn)));
  const fallback=(newsData?.articles||[]).filter(a=>typeof a.headline==='string'&&a.headline.toLowerCase().includes(p.name.toLowerCase()));
  const news=(exactNews.length?exactNews:fallback).slice(0,12).map(a=>({headline:text(a.headline),url:urlSafe(a.links?.web?.href),published:iso(a.published),summary:text(a.description),match:exactNews.length?'ESPN athlete identity':'Exact full name in headline'})).filter(a=>a.headline&&a.url);
  const scored=history.filter(r=>Number.isFinite(r.points)),seasonPoints=scored.length?scored.reduce((n,r)=>n+r.points,0):null;
  const seasonStats=byIdentity(aggregate,sid,season)?aggregate.stats:null;
  const metrics={seasonPoints,averagePoints:scored.length?seasonPoints/scored.length:null,recordedWeeks:scored.length,positionRank:finite(seasonStats?.pos_rank_ppr),positionRankAsOf:iso(aggregate?.updated_at||aggregate?.last_modified),rosteredPercent:null,startedPercent:null};
  if(!sid)missing.push('Sleeper player identity unavailable');if(!history.length)missing.push('No supplied weekly statistics for this season through the selected week');
  missing.push('Rostered and started percentages are not supplied by these sources');
  const player={id:p.id,name:p.name,pos:p.position,team:p.team,sleeperId:sid,espnId:p.espn?String(p.espn):null,number:numeric(metadata?.number),age:numeric(metadata?.age),height:numeric(metadata?.height),weight:numeric(metadata?.weight),college:text(metadata?.college),experience:numeric(metadata?.years_exp),status:text(metadata?.status),injury:current.injury,bye:numeric(scheduleData?.byeWeek),metadataAsOf};
  return {player,season,week,asOf:new Date(now()).toISOString(),current,history,schedule,projections,news,metrics,sources,missing,stale:sources.some(s=>s.stale),scoring:'sleeper:pts_ppr',modelProjection:null};
 }};
}
