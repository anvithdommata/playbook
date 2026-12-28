import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile,access} from 'node:fs/promises';
const db=new DatabaseSync(process.env.DATABASE_PATH||fileURLToPath(new URL('../data/playbook-rust.sqlite',import.meta.url)),{readOnly:true});
const rows=db.prepare("SELECT c.id,i.sleeper FROM player_catalog c JOIN player_identity i ON i.player=c.id WHERE c.team IN ('CAR','GB')").all();db.close();
const root=new URL('../dist/portraits/',import.meta.url);await mkdir(root,{recursive:true});
let cached=0,failed=0;const sources=[];
async function worker(){while(rows.length){const p=rows.shift();if(!/^[a-z0-9_-]+$/i.test(p.id)||!/^\d+$/.test(p.sleeper))continue;
 const target=new URL(p.id+'.jpg',root),url='https://sleepercdn.com/content/nfl/players/'+p.sleeper+'.jpg';
 try{await access(target);cached++;continue}catch{}
 try{const r=await fetch(url,{signal:AbortSignal.timeout(10000)});if(!r.ok||!r.headers.get('content-type')?.startsWith('image/jpeg'))throw Error('Image unavailable: '+r.status+' '+r.headers.get('content-type'));const bytes=Buffer.from(await r.arrayBuffer());if(!(bytes[0]===255&&bytes[1]===216)&&bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Invalid portrait image');await writeFile(target,bytes);cached++;sources.push({id:p.id,sleeperId:p.sleeper,source:url,retrievedAt:new Date().toISOString()});}catch(e){if(failed<3)console.error(p.id,e.message);failed++}
}}
await Promise.all(Array.from({length:4},worker));await writeFile(new URL('team-sources.json',root),JSON.stringify(sources,null,2));console.log(JSON.stringify({cached,failed}));
