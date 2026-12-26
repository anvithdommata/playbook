import http from 'node:http';
import {randomUUID,randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {openDatabase} from '../backend/db.mjs';
import {createApi,hashPassword} from '../backend/api.mjs';
const count=Number(process.argv[2]||12);if(!Number.isInteger(count)||count<2||count>12)throw new Error('Use 2–12 simulated users');
const db=await openDatabase(':memory:'),origin='http://127.0.0.1:4318',handler=await createApi(db,{origin}),server=http.createServer((q,s)=>handler(q,s,new URL(q.url,origin)));
await new Promise(r=>server.listen(4318,'127.0.0.1',r));const durations=[];let requests=0;
async function request(route,data,cookie=''){const start=performance.now(),r=await fetch(origin+'/api'+route,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie},body:data===undefined?undefined:JSON.stringify(data)});durations.push(performance.now()-start);requests++;const result=await r.json();if(!r.ok)throw new Error(route+': '+JSON.stringify(result));return {result,cookie:r.headers.get('set-cookie')?.split(';')[0]}}
try{
 const identities=await Promise.all(Array.from({length:count},async(_,i)=>{const email=`sim-${i}@playbook.test`,password=randomBytes(20).toString('hex'),hash=await hashPassword(password);await db.run('INSERT INTO users(id,email,password,verified,created) VALUES(?,?,?,1,?)', randomUUID(),email,hash,Date.now());return {email,password}}));
 const sessions=await Promise.all(identities.map(async i=>await request('/auth/login',i))),owner=sessions[0].cookie;
 const {result:league}=await request('/leagues',{name:'Disposable simulation',faab:100},owner);
 await Promise.all(sessions.slice(1).map(async s=>await request('/leagues/join',{code:league.code},s.cookie)));
 await Promise.all(sessions.map(async (s,i)=>await request('/leagues/'+league.id+'/claims',{player:'allen',bid:i+1},s.cookie)));
 const resolved=await request('/leagues/'+league.id+'/resolve',{},owner);assert.equal(resolved.result.won,1);
 await Promise.all(sessions.map(async (s,i)=>await request('/sheets',{name:'My cheat sheet',players:['allen',`player-${i}`]},s.cookie)));
 const balances=await Promise.all(sessions.map(async s=>await request('/leagues',undefined,s.cookie)));assert.equal(balances.at(-1).result[0].faab,100-count);assert.equal(balances[0].result[0].faab,100);
 durations.sort((a,b)=>a-b);console.log(JSON.stringify({users:count,requests,errors:0,p95Milliseconds:Math.round(durations[Math.ceil(durations.length*.95)-1]),awards:resolved.result.won,database:'isolated in-memory, disposed',scope:'Local correctness/concurrency smoke test; not production capacity benchmark'},null,2));
}finally{await new Promise(r=>server.close(r));await db.close()}
