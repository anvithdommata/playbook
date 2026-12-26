import {dataPath} from '../backend/data-path.mjs';
﻿import {readFile} from 'node:fs/promises';
import {openDatabase} from '../backend/db.mjs';
const norm=s=>String(s||'').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g,'');
const cache=JSON.parse(await readFile(dataPath('sleeper-player-map.json'),'utf8'));if(Date.now()-cache.time>86400000)throw Error('Refresh the Sleeper player directory first');
const source=await readFile('dist/app.js','utf8'),aliases=new Map([...source.matchAll(/\['([^']+)','([^']+)','[A-Z]+','(QB|RB|WR|TE)'/g)].map(m=>[norm(m[2])+':'+m[3],m[1]]));
const players=Object.values(cache.players).filter(p=>p.team&&['QB','RB','WR','TE','FB','K','DEF'].includes(p.position)&&(p.position==='DEF'||['Active','Inactive','Practice Squad'].includes(p.status)));if(players.length<400||players.length>2000)throw Error('Unexpected roster size');
const db=await openDatabase(),asOf=new Date(cache.time).toISOString();
try{await db.transaction(async()=>{
 const version='sleeper-rosters-'+cache.time;
 await db.run('INSERT INTO catalog_versions(provider,version,as_of,created) VALUES(?,?,?,?) ON CONFLICT(version) DO NOTHING','Sleeper NFL player directory',version,asOf,Date.now());
 const source=(await db.one('SELECT id FROM catalog_versions WHERE version=?',version)).id;
 for(const p of players){
  const position=p.position==='FB'?'RB':p.position,id=aliases.get(norm(p.full_name)+':'+position)||'sl_'+p.player_id;
  const existing=await db.one('SELECT position FROM player_catalog WHERE id=?',id);
  if(existing&&existing.position!==position)throw Error('Position conflict '+id);
  await db.run('INSERT INTO player_catalog VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,team=excluded.team,source=excluded.source',id,p.full_name||[p.first_name,p.last_name].join(' '),position,p.team,source);
  await db.run('UPDATE player_identity SET sleeper=NULL WHERE sleeper=? AND player<>?',String(p.player_id),id);
  await db.run('INSERT INTO player_identity VALUES(?,?,?,?,?,?,?) ON CONFLICT(player) DO UPDATE SET sleeper=excluded.sleeper,gsis=excluded.gsis,espn=excluded.espn,status=excluded.status,injury=excluded.injury,as_of=excluded.as_of',id,String(p.player_id),p.gsis_id||null,p.espn_id?String(p.espn_id):null,p.status||'Active',p.injury_status||null,asOf);
 }
},'catalog');
console.log(JSON.stringify({imported:players.length,positions:Object.fromEntries(['QB','RB','WR','TE','FB','K','DEF'].map(pos=>[pos,players.filter(p=>p.position===pos).length])),asOf}));
}finally{await db.close()}
