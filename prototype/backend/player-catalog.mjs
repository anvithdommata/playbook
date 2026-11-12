import {positions} from './league-workspace.mjs';

export function createPlayerCatalog(db,{one,all,run,fail,transaction,audit}){
 db.exec(`CREATE TABLE IF NOT EXISTS catalog_versions(id INTEGER PRIMARY KEY,provider TEXT,version TEXT UNIQUE,as_of TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS player_catalog(id TEXT PRIMARY KEY,name TEXT,position TEXT,team TEXT,source INTEGER REFERENCES catalog_versions(id));`);
 db.exec('CREATE TABLE IF NOT EXISTS player_identity(player TEXT PRIMARY KEY,sleeper TEXT UNIQUE,gsis TEXT,espn TEXT,status TEXT,injury TEXT,as_of TEXT)');
 for(const p of all('SELECT id,position FROM player_catalog'))positions[p.id]=p.position;
 const view=()=>({players:all('SELECT c.id,c.name,c.position,c.team,i.sleeper AS sleeperId,i.gsis AS gsisId,i.espn AS espnId,i.status,i.injury,i.as_of AS rosterAsOf FROM player_catalog c LEFT JOIN player_identity i ON i.player=c.id ORDER BY c.name'),sources:all('SELECT * FROM catalog_versions ORDER BY id DESC LIMIT 30')});
 return {view,handle:async({route,method,user,body,send})=>{
  if(route==='/api/catalog'&&method==='GET'){send(200,view());return true;}
  if(route!=='/api/admin/catalog')return false;if(user.role!=='ADMIN')fail(403,'ADMIN access required');if(method!=='POST')fail(405,'Method not allowed');
  const b=await body();if(!b||typeof b!=='object'||typeof b.provider!=='string'||!b.provider.trim()||b.provider.length>100||typeof b.version!=='string'||!b.version.trim()||b.version.length>100||typeof b.asOf!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(b.asOf)||!Number.isFinite(Date.parse(b.asOf))||Date.parse(b.asOf)>Date.now()+60000||!Array.isArray(b.players)||b.players.length<1||b.players.length>2000)fail(400,'Provide provider, unique version, past asOf timestamp and 1–2000 player records');
  const ids=new Set();for(const p of b.players){if(!p||typeof p.id!=='string'||!/^[a-zA-Z0-9_-]{1,60}$/.test(p.id)||['__proto__','constructor','prototype'].includes(p.id)||typeof p.name!=='string'||!p.name.trim()||p.name.length>100||!['QB','RB','WR','TE','K','DEF'].includes(p.position)||typeof p.team!=='string'||p.team.length>10||ids.has(p.id))fail(400,'Invalid or duplicate player record; supported format uses QB/RB/WR/TE/K/DEF');ids.add(p.id);if(Object.hasOwn(positions,p.id)&&positions[p.id]!==p.position)fail(409,'Existing player positions cannot change while saved lineups depend on them');}
  transaction(()=>{if(one('SELECT 1 FROM catalog_versions WHERE version=?',b.version))fail(409,'Catalog version already imported');const id=Number(run('INSERT INTO catalog_versions(provider,version,as_of,created) VALUES(?,?,?,?)',b.provider,b.version,b.asOf,Date.now()).lastInsertRowid);for(const p of b.players)run('INSERT INTO player_catalog VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,team=excluded.team,source=excluded.source',p.id,p.name,p.position,p.team,id);audit(user.id,'catalog.import',{version:b.version,count:b.players.length});});
  for(const p of b.players)positions[p.id]=p.position;send(201,{count:b.players.length});return true;
 }};
}
