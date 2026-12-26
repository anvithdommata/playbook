import {log,summarize,traceRequest} from './backend/log.mjs';
import {createRedis} from './backend/redis.mjs';
import {startMetrics} from './backend/metrics.mjs';
import {monitorConnections} from './backend/http-metrics.mjs';
import {startLeagueJobs} from './backend/league-jobs.mjs';
import {startHeartbeatTransport} from './backend/live-status.mjs';
import {emailDeliveryFromEnv} from './backend/email-delivery.mjs';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {dataPath} from './backend/data-path.mjs';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
async function start(){
try{process.loadEnvFile(fileURLToPath(new URL('./.env.local',import.meta.url)));}catch(error){if(error.code!=='ENOENT')throw error;}
const root=path.resolve(fileURLToPath(new URL('./dist/',import.meta.url))),port=Number(process.env.PORT||4173),host=process.env.HOST||'127.0.0.1';
const origin=process.env.PUBLIC_ORIGIN||`http://127.0.0.1:${port}`;
if(process.env.NODE_ENV==='production'&&(!process.env.PUBLIC_ORIGIN?.startsWith('https://')))throw new Error('Production requires an HTTPS PUBLIC_ORIGIN');
const role=process.env.ROLE||'all';
if(!['all','web','worker'].includes(role))throw Error('Invalid ROLE');
const db=await openDatabase();
const redis=createRedis();
const metricsServer=startMetrics(),monitor=monitorConnections(db,redis);
// First start after the move from SQLite: bring the old local data across. The old file is only read.
const oldFile=dataPath('playbook.sqlite');
if(db.embedded&&!process.env.DATABASE_PATH&&existsSync(oldFile)&&!await db.one('SELECT 1 FROM users LIMIT 1')){
 const {importSqlite}=await import('./scripts/import-sqlite.mjs');
 log('info','database.imported',{count:await importSqlite(db,oldFile)});
}
const isLoopback=['127.0.0.1','localhost','::1'].includes(host);
const devPreviewAuth=process.env.NODE_ENV!=='production'&&isLoopback&&process.env.PLAYBOOK_DEV_PREVIEW_AUTH!=='false';
const allowLoopbackOrigins=process.env.NODE_ENV!=='production'&&!process.env.PUBLIC_ORIGIN;
const api=await createApi(db,{redis,role,draining:()=>serverState!=='running',origin,secure:origin.startsWith('https://'),sendMail:emailDeliveryFromEnv(),devPreviewAuth,allowLoopbackOrigins});
// Deadlines live in the database, so work that came due while the app was down runs at the next start.
const SERVER={running:{stop:'draining'},draining:{close:'closed'},closed:{}};
let serverState='running',working=null;
const transitionServer=event=>{const to=SERVER[serverState]?.[event];if(!to)return false;serverState=to;return true;};
const jobs=role==='web'?null:startLeagueJobs(api.engine,redis,db.poolStats?.().max);
function tick(){if(serverState!=='running')return;working??=api.tick(jobs).catch(error=>summarize('worker.tick_failed',{error})).finally(()=>{working=null});}
if(jobs)tick();
const worker=jobs?setInterval(tick,1000).unref():null;
let refreshing=null;
const refreshNfl=()=>{if(serverState==='running')refreshing??=api.refreshNfl().catch(error=>summarize('worker.refresh_failed',{error})).finally(()=>{refreshing=null});};
const nflWorker=!jobs||process.env.AUTO_STATS==='false'?null:setInterval(refreshNfl,60000).unref();
if(nflWorker)refreshNfl();
const stopHeartbeat=role==='worker'?()=>{}:startHeartbeatTransport({url:process.env.FALLBACK_COORDINATOR_URL,token:process.env.FALLBACK_INGEST_TOKEN});
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.json':'application/json'};
const inFlight=new Set();
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','SAMEORIGIN');res.setHeader('Content-Security-Policy',"frame-ancestors 'self'");
 let url;
 try{url=new URL(req.url,origin)}catch{return traceRequest(req,res,()=>res.writeHead(400).end())}
 if(url.pathname.startsWith('/api/')){
  const pending=api(req,res,url);
  inFlight.add(pending);
  try{await pending}finally{inFlight.delete(pending)}
  return;
 }
 return traceRequest(req,res,async()=>{
 const start=performance.now();
 try{
 if(role==='worker'){res.writeHead(404).end();return}
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'}).end();return}
 try{const pathname=decodeURIComponent(url.pathname),file=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
 if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
 const content=await readFile(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(req.method==='HEAD'?undefined:content);
 }catch{res.writeHead(404).end('Not found')}
 }finally{
  const ms=Math.round(performance.now()-start);
  if(ms>1000)log('warn','http.slow',{route:'static',status:res.statusCode,ms});
 }
 });
});
const stopDrafts=role==='worker'?null:api.attachDrafts(server);
server.requestTimeout=15000;server.headersTimeout=10000;server.on('error',error=>{console.error(error.message);log('error','server.failed',{error});process.exit(1)});
server.listen(port,host,()=>{log('info','server.started',{port:server.address().port});if(role==='all')console.log(`Open http://${host}:${port}`)});

function shutdown(){
 if(!transitionServer('stop'))return;
 log('info','server.stopping');
 clearInterval(worker);clearInterval(nflWorker);
 clearInterval(monitor);metricsServer?.close();
 const closing=jobs?.close();
 stopHeartbeat();stopDrafts?.();
 setTimeout(()=>process.exit(1),13500).unref();
 server.close(async()=>{
  await Promise.allSettled([...inFlight,working,refreshing,closing]);
  redis?.close();
  try{await db.close()}
  catch(error){log('error','database.close_failed',{error});process.exitCode=1}
  finally{transitionServer('close');log('info','server.stopped')}
 });
}
process.on('SIGTERM',shutdown);
process.on('SIGINT',shutdown);
}
// No request is running yet, so the message is safe and tells the owner what to fix.
await start().catch(error=>{console.error(error.cause?`Cannot start: ${error.cause.message||error.cause.code}`:error.message);log('error','server.start_failed',{error});process.exit(1)});
