import {dataPath} from './data-path.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import {createCachedSource} from './cached-source.mjs';
const base='https://api.sleeper.app/v1';
async function json(url){const r=await fetch(url,{signal:AbortSignal.timeout(8000)});if(!r.ok)throw new Error('Sleeper feed unavailable');return r.json()}
async function playerMap(){let stored;try{stored=JSON.parse(await readFile(dataPath('sleeper-player-map.json'),'utf8'));if(Date.now()-stored.time<86400000)return stored.players}catch{}
 const players=await json(base+'/players/nfl');await writeFile(dataPath('sleeper-player-map.json'),JSON.stringify({time:Date.now(),players}));return players;}
async function loadTrending(){
 const [players,adds,drops]=await Promise.all([playerMap(),json(base+'/players/nfl/trending/add?lookback_hours=24&limit=8'),json(base+'/players/nfl/trending/drop?lookback_hours=24&limit=8')]);
 const format=list=>list.map(r=>({id:r.player_id,name:players[r.player_id]?.full_name||'Player '+r.player_id,position:players[r.player_id]?.position||'',count:r.count}));
 return {time:Date.now(),retrievedAt:new Date().toISOString(),provider:'Sleeper',lookbackHours:24,adds:format(adds),drops:format(drops),note:'Add/drop activity across Sleeper leagues. Not performance, injury news, projections, or availability in your league.'};
}
// Five-minute cache. If a refresh fails, the last list is served and marked stale with its original fetch time.
export function createTrending({redis,load=loadTrending,now=()=>Date.now()}={}){
 const source=createCachedSource({redis,name:'trending',load,now,ttl:()=>300000});
 return async function getTrending(){
  const s=await source.get();
  if(s.status==='failed')throw s.error;
  return {...s.data,stale:s.status==='stale'};
 };
}
export const getTrending=createTrending();
