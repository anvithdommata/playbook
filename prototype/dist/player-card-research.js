import {referenceForecast} from './forecast-identity.js';
import {BASELINES_KEY,baselineKey,freezeBaselines,estimateFromClock,playerOutForGame} from './live-estimate.js';
export function cardResearchView(pack,feed,player,players,year,week){
 if(pack&&(pack.player?.id!==player.id||pack.season!==undefined&&Number(pack.season)!==Number(year)||pack.week!==undefined&&Number(pack.week)!==Number(week)))pack=null;
 const metadata=pack?.player||{},p={...player,...metadata,pos:metadata.pos||player.pos};
 const identities=feed?.identities||[];
 if(!p.sleeperId){const matches=identities.filter(i=>i.id===p.id&&i.position===p.pos&&i.team===p.team);if(matches.length===1)p.sleeperId=matches[0].sleeperId;}
 const cohort=players.map(q=>q.id===p.id?p:q),actual=referenceForecast(p,cohort,feed,year,week,'actuals'),projection=referenceForecast(p,cohort,feed,year,week);
 const game=pack?.current?.game||(Number(feed?.season)===Number(year)&&Number(feed?.week)===Number(week)?feed?.games?.find(g=>g.teams?.some(t=>t.team===p.team)):null);
 let baselines={};try{baselines=JSON.parse(localStorage.getItem(BASELINES_KEY)||'{}')}catch{}
 if(feed)baselines=freezeBaselines(feed,baselines);
 try{localStorage.setItem(BASELINES_KEY,JSON.stringify(baselines))}catch{}
 const baseline=feed&&game&&p.sleeperId?baselines[baselineKey(feed,game,p.sleeperId)]:null;
 const actualPoints=Number.isFinite(pack?.current?.actual)?pack.current.actual:actual.points;
 const pregame=Number.isFinite(baseline?.value)?baseline.value:Number.isFinite(pack?.current?.baseline)?pack.current.baseline:projection.points;
 const out=feed&&game?playerOutForGame(p,feed,game,week):false;
 const estimate=estimateFromClock(actualPoints,pregame,game,{outForGame:out});
 return {player:p,game,actual:actualPoints,baseline:pregame,estimate:estimate.value,fractionRemaining:estimate.fraction,outForGame:out,baselineCapturedPregame:baseline?.capturedPregame??null,injury:metadata.injury||pack?.current?.injury||null,stats:pack?.current?.stats||null,history:Array.isArray(pack?.history)?pack.history:[],schedule:Array.isArray(pack?.schedule)?pack.schedule:[],news:Array.isArray(pack?.news)?pack.news:[],metrics:pack?.metrics||{},providerUpdatedAt:pack?.current?.asOf||actual.issuedAt||projection.issuedAt||null,asOf:pack?.asOf||feed?.retrievedAt||null,stale:!!pack?.stale||!!feed?.stale};
}
export const cardStatGroups={Passing:[['passCompletions','CMP'],['passAttempts','ATT'],['passYards','YDS'],['passTD','TD'],['interceptions','INT']],Rushing:[['rushAttempts','ATT'],['rushYards','YDS'],['rushTD','TD']],Receiving:[['targets','TGT'],['receptions','REC'],['receiveYards','YDS'],['receiveTD','TD']],Misc:[['fumblesLost','FUM lost'],['twoPoint','2PT']]};
export function cardDefaultGroup(pos){return pos==='QB'?'Passing':pos==='RB'?'Rushing':'Receiving';}
