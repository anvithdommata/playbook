import {startHeartbeatTransport} from './backend/live-status.mjs';
import {emailDeliveryFromEnv} from './backend/email-delivery.mjs';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
try{process.loadEnvFile(fileURLToPath(new URL('./.env.local',import.meta.url)));}catch(error){if(error.code!=='ENOENT')throw error;}
const root=path.resolve(fileURLToPath(new URL('./dist/',import.meta.url))),port=Number(process.env.PORT||4173),host=process.env.HOST||'127.0.0.1';
const origin=process.env.PUBLIC_ORIGIN||`http://127.0.0.1:${port}`;
if(process.env.NODE_ENV==='production'&&(!process.env.PUBLIC_ORIGIN?.startsWith('https://')))throw new Error('Production requires an HTTPS PUBLIC_ORIGIN');
const db=openDatabase();
const isLoopback=['127.0.0.1','localhost','::1'].includes(host);
const devPreviewAuth=process.env.NODE_ENV!=='production'&&isLoopback&&process.env.PLAYBOOK_DEV_PREVIEW_AUTH!=='false';
const allowLoopbackOrigins=process.env.NODE_ENV!=='production'&&!process.env.PUBLIC_ORIGIN;
const api=createApi(db,{origin,secure:origin.startsWith('https://'),sendMail:emailDeliveryFromEnv(),devPreviewAuth,allowLoopbackOrigins});
// Single-instance durable deadlines are replayed after restart from SQLite.
function tick(){try{api.tick();}catch(e){console.error('League worker failed:',e.code||e.name);}}
tick();
const worker=setInterval(tick,1000);worker.unref();
const stopHeartbeat=startHeartbeatTransport({url:process.env.FALLBACK_COORDINATOR_URL,token:process.env.FALLBACK_INGEST_TOKEN});
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.json':'application/json'};
const inFlight=new Set();
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','SAMEORIGIN');res.setHeader('Content-Security-Policy',"frame-ancestors 'self'");
 const url=new URL(req.url,origin);
 if(url.pathname.startsWith('/api/')){
  const pending=api(req,res,url);
  inFlight.add(pending);
  try{await pending}finally{inFlight.delete(pending)}
  return;
 }
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'}).end();return}
 try{const pathname=decodeURIComponent(url.pathname),file=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
 if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
 const content=await readFile(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(req.method==='HEAD'?undefined:content);
 }catch{res.writeHead(404).end('Not found')}
});
server.requestTimeout=15000;server.headersTimeout=10000;server.listen(port,host,()=>console.log(`Local: http://${host}:${port}`));

let stopping=false;
function shutdown(){
 if(stopping)return;
 stopping=true;
 setTimeout(()=>process.exit(1),14000).unref();
 server.close(async()=>{
  await Promise.allSettled(inFlight);
  try{db.exec('PRAGMA wal_checkpoint(TRUNCATE)')}
  catch(error){console.error('Checkpoint failed',error.code);process.exitCode=1}
  finally{db.close()}
 });
 clearInterval(worker);
 stopHeartbeat();
}
process.on('SIGTERM',shutdown);
process.on('SIGINT',shutdown);
