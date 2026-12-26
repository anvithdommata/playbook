// Explicit opt-in: one real provider call via the authenticated API in a disposable database.
import http from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {openDatabase} from '../backend/db.mjs';
import {createApi} from '../backend/api.mjs';
if(!process.argv.includes('--live'))throw Error('Pass --live to authorize one real, potentially billable Gemini request. Run from prototype/.');
const db=await openDatabase(':memory:');let api;
const server=http.createServer((req,res)=>api(req,res,new URL(req.url,origin)));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
api=await createApi(db,{origin});
const token=randomBytes(32).toString('hex');
await db.run('INSERT INTO users(id,email,password,verified,created) VALUES(?,?,?,1,?)', 'live-smoke','smoke@example.invalid','not-a-password',Date.now());
await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)', createHash('sha256').update(token).digest('hex'),'live-smoke',Date.now()+120000);
try{
 const start=Date.now();
 const response=await fetch(origin+'/api/assistant',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'pb_session='+token},body:JSON.stringify({question:'Explain the saved Playbook fantasy projections. State that they are archived.',task:'projections'}),signal:AbortSignal.timeout(55000)});
 const result=await response.json();
 console.log(JSON.stringify({status:response.status,elapsedMs:Date.now()-start,model:result.model,thinking:result.thinking,answer:result.answer,error:result.error,usage:result.usage}));
 if(!response.ok)process.exitCode=1;
}finally{
 server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();
}
