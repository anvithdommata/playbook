import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,rename,open,readFile,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
export async function atomicJson(path,value){await mkdir(dirname(path),{recursive:true});const tmp=path+'.'+randomUUID()+'.tmp';try{await writeFile(tmp,JSON.stringify(value),{mode:0o600});await rename(tmp,path)}finally{await unlink(tmp).catch(()=>{})}}
// Recovery is explicit, never based on lock age: a slow sweep must keep ownership.
export async function collectorLock(path,{recover=false}={}){await mkdir(dirname(path),{recursive:true});if(recover){const old=JSON.parse(await readFile(path,'utf8'));if(!Number.isInteger(old.pid))throw Error('Invalid lock; inspect manually');try{process.kill(old.pid,0);throw Error('Collector PID is still running')}catch(e){if(e.code!=='ESRCH')throw e}await unlink(path)}const token=randomUUID();const fd=await open(path,'wx');await fd.writeFile(JSON.stringify({pid:process.pid,token,startedAt:new Date().toISOString()}));await fd.close();return async()=>{const old=JSON.parse(await readFile(path,'utf8'));if(old.token===token)await unlink(path)}}
export {primaryHealthy,estimateLive} from './live-state.mjs';
export function validateYahooUrl(value){const u=new URL(value);if(u.protocol!=='https:'||u.hostname!=='football.fantasysports.yahoo.com'||!/^\/f1\/\d+\/players$/.test(u.pathname))throw Error('Expected Yahoo league players URL');return u}
// Pure DOM reader, also used in the authenticated schema audit. Never retain action links.
export function yahooTableRows(tables){return tables.flatMap(table=>{
 const headerRows=[...table.querySelectorAll('thead tr')].map(r=>[...r.children].map(c=>({text:c.textContent.trim().replace(/[\uE000-\uF8FF]/g,''),colspan:c.colSpan,rowspan:c.rowSpan})));
 const headers=headerRows.at(-1)?.map(c=>c.text)||[];
 return [...table.querySelectorAll('tbody tr')].flatMap(row=>{
 const a=[...row.querySelectorAll('a[href]')].find(a=>/\/nfl\/players\/\d+/.test(a.getAttribute('href')));if(!a)return [];
 const yahooPlayerId=a.getAttribute('href').match(/\/nfl\/players\/(\d+)/)[1],cells=[...row.querySelectorAll('td')].map(c=>c.textContent.trim());
 // Remove league ownership and action glyphs; retain public player identity only.
 if(headers[2]==='Offense'){cells[0]='';cells[1]='';cells[2]=a.textContent.trim();cells[4]=''}
 return [{yahooPlayerId,name:a.textContent.trim(),headers,headerRows,cells,identityEvidence:{provider:'yahoo',providerId:yahooPlayerId,href:'https://sports.yahoo.com/nfl/players/'+yahooPlayerId}}];
 })})}
export async function collectYahooPages(page,start,{maxPages=100}={}){
 const root=validateYahooUrl(start),seen=new Set(),ids=new Set(),rows=[],pageEvidence=[];
 if(root.searchParams.get('status')!=='T'||root.searchParams.get('pos')!=='O'||!/^S_W_([1-9]|1[0-8])$/.test(root.searchParams.get('stat1')))throw Error('Unsupported Yahoo scope: weekly actuals, taken offense only');
 let url=root.href;
 for(let n=0;n<maxPages;n++){
 if(seen.has(url))throw Error('Repeated pagination');seen.add(url);
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
 if(new URL(page.url()).origin!==root.origin||await page.locator('input[name="username"],input[name="passwd"]').count())throw Error('NEED_LOGIN');
 const selected=await page.locator('select[name="status"],select[name="stat1"]').evaluateAll(ss=>Object.fromEntries(ss.map(s=>[s.name,s.value])));
 if(selected.status!==root.searchParams.get('status')||selected.stat1!==root.searchParams.get('stat1'))throw Error('Rendered scope mismatch');
 const batch=await page.locator('table').evaluateAll(yahooTableRows);
 if(!batch.length)throw Error('Source selectors not ready: no rows');
 const observedAt=new Date().toISOString();pageEvidence.push({offset:Number(new URL(url).searchParams.get('count')),rows:batch.length,selected,observedAt});
 for(const row of batch){if(ids.has(row.yahooPlayerId))throw Error('Duplicate player');ids.add(row.yahooPlayerId);rows.push(row)}
 const next=page.locator('a').filter({hasText:/^Next(?:\s*25)?\s*[›»>]?$/i});const count=await next.count();
 if(count>1)throw Error('Ambiguous next link');
 if(count===0)return {rows,pages:seen.size,pageEvidence,complete:true,observedAt,context:{kind:'actuals',horizon:'week',week:Number(selected.stat1.slice(4)),scope:'Yahoo league taken offense',issuedAt:null,scoring:null}};
 const href=await next.first().getAttribute('href');if(!href)throw Error('Next link missing href');
 const candidate=validateYahooUrl(new URL(href,url));
 if(candidate.pathname!==root.pathname||['status','pos','stat1','eteam','fteam','myteam'].some(k=>(candidate.searchParams.get(k)??({eteam:'ALL',fteam:'NONE',myteam:'0'}[k]??null))!==(root.searchParams.get(k)??({eteam:'ALL',fteam:'NONE',myteam:'0'}[k]??null))))throw Error('Pagination changed scope');
 const offset=Number(candidate.searchParams.get('count')),prior=Number(new URL(url).searchParams.get('count'));
 if(!Number.isInteger(offset)||offset!==prior+25)throw Error('Pagination did not advance Next25');url=candidate.href;
 }throw Error('Pagination limit reached');
}
