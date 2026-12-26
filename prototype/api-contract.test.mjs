import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {createCliProviders} from './backend/assistant-cli-providers.mjs';

const db=await openDatabase(':memory:');
const origin='http://127.0.0.1:4173';
async function request(api,path='/api/auth/me',headers={},method='GET',chunks=[]){
 const req={headers:{origin,'content-type':'application/json',...headers},method,url:path,
  socket:{remoteAddress:'127.0.0.1'},async *[Symbol.asyncIterator](){yield* chunks}};
 const result={headers:{}};
 const res={
  setHeader(k,v){result.headers[k]=v},
  writeHead(status,h){result.status=status;Object.assign(result.headers,h)},
  end(data){result.body=JSON.parse(data)}
 };
 await api(req,res,new URL(path,origin));
 return result;
}
const postLogout=async (handler,headers={})=>await request(handler,'/api/auth/logout',headers,'POST');
for(const trusted of ['1','true','0']){
 process.env.TRUST_PROXY=trusted;
 const api=await createApi(db);
 const first={'x-real-ip':'192.0.2.1'};
 for(let i=0;i<30;i++)assert.equal((await postLogout(api,first)).status,200);
 const limited=await request(api,'/api/auth/login',first,'POST',['{}']);
 assert.equal(limited.status,429);
 assert.equal(limited.body.code,'RATE_LIMITED');
 assert.equal((await postLogout(api,{'x-real-ip':'192.0.2.2'})).status,trusted==='0'?429:200);
}
process.env.TRUST_PROXY='1';
const capped=await createApi(db);
const proxy=async headers=>await postLogout(capped,headers);
for(let i=0;i<30;i++){
 assert.equal((await proxy({'x-forwarded-for':'192.0.2.'+i+', 198.51.100.1'})).status,200);
 assert.equal((await proxy({})).status,200);
 assert.equal((await proxy({'x-real-ip':'2001:db8::'+i})).status,200);
}
assert.equal((await proxy({'x-forwarded-for':'192.0.2.99, 198.51.100.1'})).status,429);
assert.equal((await proxy({'x-real-ip':'invalid','x-forwarded-for':'192.0.2.99'})).status,429);
assert.equal((await proxy({'x-real-ip':'2001:0db8:0:0:ffff::1'})).status,429);
// IPv4-mapped IPv6 addresses are separate IPv4 clients and share a bucket with their plain IPv4 form.
const mapped=await createApi(db);
for(let i=0;i<30;i++)assert.equal((await postLogout(mapped,{'x-real-ip':'::ffff:203.0.113.1'})).status,200);
assert.equal((await postLogout(mapped,{'x-real-ip':'203.0.113.1'})).status,429);
assert.equal((await postLogout(mapped,{'x-real-ip':'::ffff:203.0.113.2'})).status,200);
const small=await createApi(db,{bucketCap:1});
assert.equal((await request(small)).status,200);
assert.equal((await request(small,undefined,{'x-real-ip':'192.0.2.9'})).body.code,'RATE_LIMITED');
assert.equal((await request(small)).status,200);
process.env.TRUST_PROXY='0';
const api=await createApi(db);
const post=async chunks=>await request(api,'/api/auth/register',{},'POST',chunks);
const email='jos\u00e9@example.test';
const input=Buffer.from(JSON.stringify({email,password:'12345678'}));
const split=input.indexOf(0xc3)+1;
assert.equal((await post([input.subarray(0,split),input.subarray(split)])).status,202);
assert.equal((await db.one('SELECT email FROM users')).email,email);
assert.equal((await post(['[]'])).body.code,'VALIDATION');
assert.equal((await post(['{'])).body.code,'INVALID_JSON');
assert.equal((await post([Buffer.alloc(65537)])).status,413);
console.log('Body parsing passed');
assert.deepEqual((await request(api)).body,{user:null,emailDelivery:false});
// Signed-out visitors need emailDelivery to request verification or password-reset codes.
assert.deepEqual((await request(await createApi(db,{sendMail:async()=>{}}))).body,{user:null,emailDelivery:true});
const wrong=await request(api,'/api/auth/login');
assert.equal(wrong.status,405);
assert.equal(wrong.headers.Allow,'POST');
assert.equal(wrong.body.code,'METHOD_NOT_ALLOWED');
const wrongHead=await request(api,'/api/auth/login',{},'HEAD');
assert.equal(wrongHead.status,405);
assert.equal(wrongHead.headers.Allow,'POST');
for(const path of ['/api/auth/mfa/start','/api/leagues/a/draft-start','/api/leagues/a/lineup']){
 const result=await request(api,path,{},'DELETE');
 assert.equal(result.status,405);
 assert.equal(result.headers.Allow,'POST');
}
assert.equal((await request(api,'/api/leagues/a/b/workspace')).status,404);
assert.equal((await request(api,'/api/leagues')).body.code,'AUTH_REQUIRED');
assert.equal((await request(api,'/api/auth/login',{origin:'bad'},'POST')).body.code,'ORIGIN_REJECTED');
assert.equal((await request(api,'/api/auth/login',{'content-type':'text/plain'},'POST')).body.code,'UNSUPPORTED_MEDIA_TYPE');
console.log('Error contract passed');
const health=async()=> (await request(api,'/api/health')).body;
assert.equal((await request(api,'/api/health')).status,503);
assert.equal((await health()).ok,false);
assert.equal((await health()).worker.ok,false);
await api.tick();
assert.equal((await health()).worker.ok,true);
assert.ok((await health()).worker.lastTickAt>0);
const {createHash}=await import('node:crypto');
const token='a'.repeat(64),headers={cookie:'pb_session='+token};
async function seed(database){
 await database.exec("INSERT INTO users VALUES('admin','admin@test.invalid','unused','ADMIN',1,0)");
 await database.run("INSERT INTO sessions(hash,user_id,expires) VALUES(?,'admin',?)", createHash('sha256').update(token).digest('hex'),Date.now()+60000);
}
await seed(db);
{
 const {NODE_ENV,PUBLIC_ORIGIN}=process.env;
 const aliases=['http://localhost:4173','http://[::1]:4173'];
 async function rejected(handler,values){
  for(const value of values){
   const result=await postLogout(handler,{origin:value});
   assert.equal(result.status,403,String(value));
   assert.equal(result.body.code,'ORIGIN_REJECTED');
  }
 }
 async function strict(handler){
  assert.equal((await postLogout(handler)).status,200);
  await rejected(handler,aliases);
 }
 try{
  process.env.NODE_ENV='development';
  delete process.env.PUBLIC_ORIGIN;
  const dev=await createApi(db,{origin});
  for(const value of [origin,...aliases]){
   assert.equal((await postLogout(dev,{origin:value})).status,200);
  }
  await rejected(dev,['http://evil.example:4173','http://localhost.evil.test:4173',
   'https://localhost:4173','http://localhost:4174','',undefined]);
  await strict(await createApi(db,{origin,allowLoopbackOrigins:false}));
  await rejected(await createApi(db,{origin:'https://localhost:4173'}),aliases);
  await rejected(await createApi(db,{origin:'http://example.test:4173'}),aliases);
  process.env.NODE_ENV='production';
  await strict(dev);
  process.env.NODE_ENV='development';
  process.env.PUBLIC_ORIGIN=origin;
  await strict(await createApi(db,{origin}));
  await strict(dev);
  console.log('Loopback origin checks passed');
 }finally{
  for(const [key,value] of Object.entries({NODE_ENV,PUBLIC_ORIGIN})){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
}
{
 const previous=process.env.NODE_ENV;
 const server=http.createServer();
 const local=await openDatabase(':memory:');
 try{
  await seed(local);
  process.env.NODE_ENV='development';
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const handler=await createApi(local,{origin:base,devPreviewAuth:true});
  server.on('request',(req,res)=>handler(req,res,new URL(req.url,base)));
  const path='/api/auth/dev-switch';
  const payload=Buffer.from(JSON.stringify({data:'x'.repeat(5*1024*1024)}));
  const common={origin:base,'content-type':'application/json'};
  const sized={...common,'content-length':String(payload.length)};
  function upload(route,chunked){
   return new Promise((resolve,reject)=>{
    let response;
    const req=http.request(base+route,{method:'POST',headers:{...headers,...(chunked?common:sized)},
     signal:AbortSignal.timeout(2000)},res=>{
     let data='';
     res.on('error',reject);
     res.on('data',chunk=>data+=chunk);
     res.on('end',()=>{response=[res.statusCode,res.headers,data]});
    });
    req.on('error',reject);
    req.on('close',()=>response?resolve(response):reject(Error('Closed before full response')));
    if(!chunked)return req.end(payload);
    for(let i=0;i<payload.length;i+=16384)req.write(payload.subarray(i,i+16384));
    req.end();
   });
  }
  async function checkUpload(label,send){
   const start=performance.now();
   const [status,h,data]=await send();
   const elapsed=Math.round(performance.now()-start);
   assert.equal(status,413,data);
   assert.equal(h.connection,'close');
   assert.equal(h['content-type'],'application/json');
   assert.equal(h['cache-control'],'no-store');
   assert.deepEqual(JSON.parse(data),{error:'Request too large',code:'PAYLOAD_TOO_LARGE'});
   assert.ok(elapsed<2000,label+' took '+elapsed+'ms');
   console.log(label+' returned 413 in '+elapsed+'ms');
  }
  await checkUpload('fetch Content-Length',async()=>{
   const res=await fetch(base+path,{method:'POST',headers:sized,body:payload,signal:AbortSignal.timeout(2000)});
   return [res.status,Object.fromEntries(res.headers),await res.text()];
  });
  await checkUpload('http Content-Length',()=>upload(path,false));
  await checkUpload('http chunked',()=>upload(path,true));
  await checkUpload('catalog chunked',()=>upload('/api/admin/catalog',true));
  // Edge cases: pre-destroyed/aborted stream in body(), error during 413 drain, slow infinite chunked stream, and bad Content-Length.
  const {PassThrough}=await import('node:stream');
  for(const mode of ['pre-aborted','destroyed-mid','already-ended']){
   const stream=new PassThrough();
   stream.headers={...common};stream.method='POST';stream.url=path;stream.socket={remoteAddress:'127.0.0.1'};
   if(mode==='pre-aborted'){stream.aborted=true;stream.destroy();}
   else if(mode==='already-ended'){stream.end();}
   const out={};
   const res={setHeader(){},writeHead(s){out.status=s},end(d){out.body=d?JSON.parse(d):null}};
   const pending=handler(stream,res,new URL(path,base));
   if(mode==='destroyed-mid')queueMicrotask(()=>stream.destroy());
   await Promise.race([pending,new Promise((_,r)=>setTimeout(()=>r(Error('body() hung: '+mode)),1000))]);
   assert.equal(out.status,400);
  }
  {
   // Stream error during 413 drain window must not throw uncaught or hang.
   const stream=new PassThrough();
   stream.headers={...common,'content-length':String(payload.length)};stream.method='POST';stream.url=path;
   stream.complete=false;stream.socket={remoteAddress:'127.0.0.1',destroyed:false,end(){},destroy(){},once(){}};
   let ended=false,wrote='';
   const res={setHeader(){},writeHead(){},write(d){wrote+=d},end(cb){ended=true;if(typeof cb==='function')cb()},once(){},off(){}};
   await handler(stream,res,new URL(path,base));
   assert.equal(JSON.parse(wrote).code,'PAYLOAD_TOO_LARGE');
   stream.emit('error',new Error('reset during drain'));
   assert.equal(ended,true);
  }
  await checkUpload('slow infinite chunked',()=>new Promise((resolve,reject)=>{
   let response,interval;
   const req=http.request(base+path,{method:'POST',headers:common,signal:AbortSignal.timeout(2000)},res=>{
    let data='';
    res.on('error',reject);res.on('data',c=>data+=c);
    res.on('end',()=>{response=[res.statusCode,res.headers,data]});
   });
   req.on('error',err=>{if(!response)reject(err)});
   req.on('close',()=>{clearInterval(interval);response?resolve(response):reject(Error('Closed before 413'))});
   req.write(Buffer.alloc(70000,97));
   interval=setInterval(()=>{if(!req.destroyed)req.write(Buffer.alloc(16384,97))},10);
   interval.unref();
  }));
  for(const bad of ['-1','not-a-number']){
   const stream=new PassThrough();
   stream.headers={...common,'content-length':bad};stream.method='POST';stream.url=path;
   stream.socket={remoteAddress:'127.0.0.1'};
   const out={};
   const res={setHeader(){},writeHead(s){out.status=s},end(d){out.body=JSON.parse(d)}};
   stream.end(Buffer.alloc(70000,97));
   await handler(stream,res,new URL(path,base));
   assert.equal(out.status,413);
   assert.equal(out.body.code,'PAYLOAD_TOO_LARGE');
  }
  const valid=await fetch(base+path,{method:'POST',headers:common,body:'{"role":"USER"}'});
  assert.equal(valid.status,200,await valid.text());
 }finally{
  if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
  await local.close();
 }
}
{
 const reads=await createApi(db);
 for(const path of ['/api/auth/me','/api/auth/mfa/status']){
  for(let i=0;i<35;i++)assert.equal((await request(reads,path,headers)).status,200);
 }
 for(let i=0;i<30;i++)assert.equal((await postLogout(reads)).status,200);
 const limited=await postLogout(reads);
 assert.equal(limited.status,429);
 assert.equal(limited.body.code,'RATE_LIMITED');
 const standard=await createApi(db);
 for(let i=0;i<240;i++)assert.equal((await request(standard)).status,200);
 const cappedRead=await request(standard);
 assert.equal(cappedRead.status,429);
 assert.equal(cappedRead.body.code,'RATE_LIMITED');
 console.log('API rate limits passed');
}
{
 const local=await openDatabase(':memory:');
 const previousEnv=process.env.NODE_ENV;
 const path='/api/auth/dev-switch';
 const change=async (handler,payload,h={})=>await request(handler,path,h,'POST',[JSON.stringify(payload)]);
 const cookieFor=result=>{
  assert.equal(result.status,200);
  assert.match(result.headers['Set-Cookie'],/^pb_session=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800$/);
  return {cookie:result.headers['Set-Cookie'].split(';')[0]};
 };
 async function disabled(handler){
  for(const h of [{},headers]){
   const response=await change(handler,{role:'ADMIN'},h);
   assert.equal(response.status,404);
   assert.equal(response.body.code,'NOT_FOUND');
   assert.equal(response.headers['Set-Cookie'],undefined);
   const get=await request(handler,path,h);
   assert.notEqual(get.status,405);
   assert.equal(get.headers.Allow,undefined);
  }
  assert.deepEqual((await request(handler)).body,{user:null,emailDelivery:false});
  assert.equal((await request(handler,'/api/leagues')).status,401);
 }
 try{
  await seed(local);
  process.env.NODE_ENV='development';
  await disabled(await createApi(local));
  await disabled(await createApi(local,{devPreviewAuth:false}));
  const preview=await createApi(local,{devPreviewAuth:true});
  process.env.NODE_ENV='production';
  await disabled(await createApi(local,{devPreviewAuth:true}));
  await disabled(preview);
  process.env.NODE_ENV='development';
  const wrongMethod=await request(preview,path);
  assert.equal(wrongMethod.status,405);
  assert.equal(wrongMethod.headers.Allow,'POST');
  const missing=await request(preview,'/api/does-not-exist');
  assert.equal(missing.status,404);
  assert.equal(missing.headers['Set-Cookie'],undefined);
  const badResearch=await request(preview,'/api/players/bad!id/research');
  assert.equal(badResearch.status,404);
  assert.equal(badResearch.headers['Set-Cookie'],undefined);
  // Public and unauth routes must not mint a preview user or session cookie.
  const stubbed=await createApi(local,{
   devPreviewAuth:true,
   footballFeed:{get:async()=>({season:2025,week:1,games:[]})},
   trendingFeed:async()=>({lookbackHours:24,retrievedAt:'2025-01-01T00:00:00Z',adds:[],drops:[]}),
   playerResearch:{get:async id=>({player:{id},history:[]})},
  });
  for(const [route,method,body] of [
   ['/api/health','GET'],['/api/trending','GET'],['/api/football/public','GET'],
   ['/api/players/valid_1/research?season=2025&week=1','GET'],
   ['/api/auth/login','POST',['{"email":"nobody@example.test","password":"wrongpassword"}']],
   ['/api/auth/logout','POST',['{}']],
   ['/api/auth/logout-all','POST',['{']],
   ['/api/auth/request-verification','POST',['{"email":"nobody@example.test"}']],
   ['/api/auth/verify-email','POST',['{"token":"bad"}']],
   ['/api/auth/request-reset','POST',['{"email":"nobody@example.test"}']],
   ['/api/auth/reset-password','POST',['{"token":"bad"}']],
  ]){
   const res=await request(stubbed,route,{},method,body||[]);
   if(route==='/api/auth/logout')assert.match(res.headers['Set-Cookie'],/Max-Age=0/);
   else assert.equal(res.headers['Set-Cookie'],undefined,`unexpected cookie on ${route}`);
  }
  for(const payload of [{},{role:'SUPER'},{role:'admin'}]){
   const invalid=await change(preview,payload);
   assert.equal(invalid.status,400);
   assert.equal(invalid.body.error,'Choose ADMIN or USER');
  }
  assert.equal((await change(preview,{role:'ADMIN'},{origin:'bad'})).status,403);
  assert.equal((await change(preview,{role:'ADMIN'},{'content-type':'text/plain'})).status,415);
  assert.equal((await local.one('SELECT count(*) n FROM users')).n,1);
  assert.equal((await local.one('SELECT count(*) n FROM sessions')).n,1);
  // Pre-registered @local.playbook account must have its known password replaced on promotion.
  assert.equal((await request(preview,'/api/auth/register',{},'POST',[JSON.stringify({email:'admin@local.playbook',password:'known-password'})])).status,202);
  const preRegisteredHash=(await local.one("SELECT password FROM users WHERE email='admin@local.playbook'")).password;
  const [me,leagues,mfa]=await Promise.all(
   ['/api/auth/me','/api/leagues','/api/auth/mfa/status'].map(async route=>await request(preview,route)));
  const first=cookieFor(me);
  cookieFor(leagues);
  cookieFor(mfa);
  assert.equal((await local.one('SELECT count(*) n FROM users')).n,3);
  const id=me.body.user.id;
  assert.deepEqual(me.body,{user:{id,email:'user@local.playbook',role:'USER',verified:true},emailDelivery:false,devPreviewAuth:true});
  const admin=await change(preview,{role:'ADMIN'},first);
  const second=cookieFor(admin);
  assert.notEqual((await local.one("SELECT password FROM users WHERE email='admin@local.playbook'")).password,preRegisteredHash);
  assert.equal((await request(await createApi(local),'/api/auth/login',{},'POST',[JSON.stringify({email:'admin@local.playbook',password:'known-password'})])).status,401);
  assert.equal((await request(await createApi(local),undefined,first)).body.user,null);
  assert.equal(admin.body.user.email,'admin@local.playbook');
  assert.equal(admin.body.user.role,'ADMIN');
  assert.equal(admin.body.devPreviewAuth,true);
  const log=await local.one("SELECT actor,detail FROM audit WHERE action='dev_role_switch'");
  assert.equal(log.actor,admin.body.user.id);
  assert.deepEqual(JSON.parse(log.detail),{role:'ADMIN',from:id});
  const current=await request(preview,undefined,second);
  assert.deepEqual(current.body,admin.body);
  assert.equal(current.headers['Set-Cookie'],undefined);
  assert.equal((await request(preview,'/api/admin/overview',second)).status,200);
  // Logout from ADMIN revokes session; next /me re-provisions as USER.
  const signedOut=await request(preview,'/api/auth/logout',second,'POST',['{}']);
  assert.equal(signedOut.status,200);
  assert.match(signedOut.headers['Set-Cookie'],/Max-Age=0/);
  assert.equal((await request(await createApi(local),undefined,second)).body.user,null);
  const afterLogout=await request(preview,undefined,second);
  const reissued=cookieFor(afterLogout);
  assert.equal(afterLogout.body.user.role,'USER');
  assert.equal(afterLogout.body.user.email,'user@local.playbook');
  // Switch back to ADMIN, verify secure:true cookie flag, then repair and switch back to USER.
  const securePreview=await createApi(local,{devPreviewAuth:true,secure:true});
  const secureMe=await request(securePreview);
  assert.match(secureMe.headers['Set-Cookie'],/^pb_session=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800; Secure$/);
  const secureAdmin=await change(securePreview,{role:'ADMIN'},reissued);
  assert.match(secureAdmin.headers['Set-Cookie'],/; Secure$/);
  const secondAdmin={cookie:secureAdmin.headers['Set-Cookie'].split(';')[0]};
  await local.run("UPDATE users SET verified=0,role='ADMIN' WHERE id=?", id);
  const back=await change(preview,{role:'USER'},secondAdmin);
  const third=cookieFor(back);
  assert.deepEqual(back.body,me.body);
  assert.equal((await request(await createApi(local),undefined,secondAdmin)).body.user,null);
  assert.equal((await request(preview,'/api/admin/overview',third)).status,403);
  assert.equal((await request(preview,'/api/auth/logout-all',{},'POST',['{}'])).status,200);
  console.log('Dev preview guards, concurrent sign-in, session rotation and role access passed');
 }finally{
  if(previousEnv===undefined)delete process.env.NODE_ENV;
  else process.env.NODE_ENV=previousEnv;
  await local.close();
 }
}
{
 const base='/api/assistant/providers';
 let key='private';
 const options={
  getConfig:async()=>({key,model:'gemini-3.1-flash-lite',thinking:'low'}),
 };
 let probes=0;
 const cliProviders=createCliProviders({
  env:{}, resolve:command=>({command}),
  run:async(cli,args)=>{
   probes++;
   if(args[0]==='--version')return {code:0,stdout:'1.0.0'};
   return {code:0,stdout:cli.command==='codex'?'Logged in using ChatGPT':cli.command==='agy'?'Please sign in':'{"loggedIn":false}'};
  },
 });
 const enabled=await createApi(db,{origin,assistantOptions:{...options,cliProviders}});
 const disabled=await createApi(db,{origin,assistantOptions:{...options,cliProviders:createCliProviders({env:{NODE_ENV:'production'}})}});
 const select=async (body,handler=enabled)=>await request(handler,base+'/select',headers,'POST',[JSON.stringify(body)]);
 for(const [path,method] of [[base,'GET'],[base+'/select','POST'],[base+'/refresh','POST']]){
  const wrong=await request(enabled,path,headers,'DELETE');
  assert.equal(wrong.status,405);
  assert.equal(wrong.headers.Allow,method);
  assert.equal((await request(enabled,path,{},method)).status,401);
 }
 // Removed BYOM/OpenRouter routes return normal 404.
 for(const [method,path] of [
  ['GET','/api/assistant/model'],['POST','/api/assistant/model'],
  ['POST','/api/assistant/model/settings'],['POST','/api/assistant/model/remove'],
  ['POST','/api/assistant/connect/openrouter'],['POST','/api/assistant/connect/openrouter/complete'],
 ]){
  const gone=await request(enabled,path,headers,method,method==='POST'?['{}']:[]);
  assert.equal(gone.status,404,`${method} ${path} should be 404`);
  assert.equal(gone.body.code,'NOT_FOUND');
 }
 const forbidden=await select({mode:'cli',provider:'claude'},disabled);
 assert.equal(forbidden.status,403);
 assert.equal(forbidden.body.code,'FORBIDDEN');
 assert.deepEqual((await request(disabled,base,headers)).body.cliProviders,[]);
 const initial=await request(enabled,base,headers);
 assert.equal(initial.status,200);
 assert.equal(initial.body.active.mode,'langchain');
 assert.equal(initial.body.langchain.available,true);
 assert.equal(initial.body.langchain.configured,true);
 assert.equal('byom' in initial.body,false);
 assert.equal(initial.body.localCliEnabled,true);
 assert.equal(initial.body.cliProviders.length,3);
 assert.deepEqual(initial.body.cliProviders.find(p=>p.id==='claude').models[0],{id:'claude-opus-5-6',label:'Opus 5.6'});
 assert.doesNotMatch(JSON.stringify(initial.body),/private/);
 const cli={mode:'cli',provider:'claude'};
 for(const body of [{},{mode:'other'},{mode:'byom'},{mode:'byom',effort:'low'},{mode:'cli'},{...cli,provider:'other'},{...cli,model:'--model'},
  {...cli,model:''},{...cli,model:null},{...cli,effort:''},{mode:'langchain',effort:null}]){
  const result=await select(body);
  assert.equal(result.status,400);
  assert.equal(result.body.code,'VALIDATION');
 }
 const chosen={mode:'cli',provider:'codex',model:'',effort:'medium'};
 const selected=await select(chosen);
 assert.equal(selected.status,200);
 assert.deepEqual(selected.body.active,chosen);
 assert.deepEqual((await request(enabled,base,headers)).body.active,chosen);
 assert.equal((await request(disabled,base,headers)).body.active.mode,'langchain');
 const audits=async ()=>(await db.one("SELECT count(*) n FROM audit WHERE action='assistant.provider.select'")).n;
 const preference=async ()=>await db.one("SELECT * FROM assistant_preferences WHERE user_id='admin'");
 const saved=await preference();
 assert.equal(saved.provider,'codex');
 assert.equal(await audits(),1);
 key='';
 for(const body of [{mode:'langchain'},cli,{...cli,provider:'agy'}]){
  const result=await select(body);
  assert.equal(result.status,409);
  assert.equal(result.body.code,'PROVIDER_UNAVAILABLE');
  assert.match(result.body.error,/\S/);
  assert.deepEqual(await preference(),saved);
  assert.deepEqual((await request(enabled,base,headers)).body.active,chosen);
  assert.equal(await audits(),1);
 }
 key='private';
 const status=(await request(enabled,'/api/assistant/status',headers)).body;
 assert.equal(status.mode,'cli');
 assert.equal(status.activeProvider,'codex');
 assert.equal(status.activeEffort,'medium');
 assert.equal(status.activeModel,'');
 assert.equal(status.localCliEnabled,true);
 assert.equal(status.cliProviders[1].usable,true);
 assert.equal('models' in status.cliProviders[1],false);
 assert.equal(probes,6);
 assert.equal((await request(enabled,base+'/refresh',headers,'POST',['{'])).status,400);
 assert.deepEqual((await request(enabled,base+'/refresh',headers,'POST',['{}'])).body.active,chosen);
 assert.equal(probes,12);
 const shared=await select({mode:'langchain'});
 assert.equal(shared.status,200);
 assert.deepEqual(shared.body.active,initial.body.active);
 assert.equal(await audits(),2);
 await db.run("UPDATE assistant_preferences SET mode='cli',provider='claude',model='claude-opus-5-6',effort='high' WHERE user_id='admin'");
 const active=(await request(enabled,base,headers)).body.active;
 assert.deepEqual(active,{...cli,model:'claude-opus-5-6',effort:'high'});
 const migrated=(await request(enabled,'/api/assistant/status',headers)).body;
 assert.equal(migrated.activeProvider,active.provider);
 assert.equal(migrated.activeModel,active.model);
 assert.equal(migrated.activeEffort,active.effort);
 console.log('Assistant provider API passed');
}
{
 // Production mode: shared Gemini is disabled, CLI defaults off, stored rows stay byte-identical, non-assistant routes work.
 const prevEnv=process.env.NODE_ENV;
 const prevCli=process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS;
 const prodDb=await openDatabase(':memory:');
 try{
  await seed(prodDb);
  let invokeCalls=0,cliCalls=0,cliProbes=0;
  const prodCli=createCliProviders({
   resolve:command=>({command}),
   run:async(cli,args)=>{
    cliProbes++;
    if(args[0]==='--version')return {code:0,stdout:'1.0.0'};
    return {code:0,stdout:cli.command==='codex'?'Logged in using ChatGPT':'not logged in'};
   },
  });
  const prodApi=await createApi(prodDb,{origin,assistantOptions:{
   getConfig:async()=>({key:'AIzaFakeProdKey0000000000000000',model:'gemini-3.1-flash-lite',thinking:'low'}),
   invoke:async()=>{invokeCalls++;return {text:'shared local reply'}},
   cliProviders:prodCli,
   readResearch:null,
   readSnapshot:async()=>({week:7,season:2026,issuedAt:'2026-10-25T00:00:00Z',status:'EXPERIMENTAL',note:'Archived',players:[{id:'a',name:'Alpha',position:'WR',team:'CAR',playbook:12,sleeper:10}]}),
  }});
  prodApi.tick();
  const none={mode:'none',provider:null,model:null,effort:null};
  const snapTables=async ()=>({
   creds:(await prodDb.all('SELECT * FROM assistant_credentials ORDER BY user_id')).map(r=>({...r})),
   oauth:(await prodDb.all('SELECT * FROM assistant_oauth ORDER BY user_id')).map(r=>({...r})),
   prefs:(await prodDb.all('SELECT * FROM assistant_preferences ORDER BY user_id')).map(r=>({...r})),
  });
  await prodDb.run("INSERT INTO assistant_credentials VALUES('admin','openrouter','openrouter/auto','encrypted-bytes','…1234','oauth',10)");
  await prodDb.run("INSERT INTO assistant_oauth VALUES('admin','verifier-bytes',11)");

  // In production with default CLI setting (off): Gemini key ignored, CLI off, mode 'none', 409 NO_AI_CONNECTED.
  process.env.NODE_ENV='production';
  delete process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS;
  for(const savedMode of [null,'langchain','byom']){
   if(savedMode===null)await prodDb.run("DELETE FROM assistant_preferences WHERE user_id='admin'");
   else await prodDb.run("INSERT INTO assistant_preferences VALUES('admin',?,NULL,NULL,NULL,12) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode", savedMode);
   const before=await snapTables();
   const prov=await request(prodApi,'/api/assistant/providers',headers);
   assert.equal(prov.status,200);
   assert.equal('byom' in prov.body,false);
   assert.deepEqual(prov.body.active,none);
   assert.equal(prov.body.localCliEnabled,false);
   assert.deepEqual(prov.body.cliProviders,[]);
   assert.equal(prov.body.langchain.available,false);
   assert.equal(prov.body.langchain.configured,false);
   const st=await request(prodApi,'/api/assistant/status',headers);
   assert.equal(st.status,200);
   assert.equal(st.body.mode,'none');assert.equal(st.body.configured,false);assert.equal(st.body.ownModel,false);
   assert.equal(st.body.provider,null);assert.equal(st.body.model,null);assert.equal(st.body.tokens,null);
   for(const k of ['minuteRequestLimit','dailyRequestLimit','globalDailyRequestLimit','maxConcurrent','maxOutputTokens'])
    assert.equal(st.body[k],null);
   assert.equal((await request(prodApi,'/api/assistant/providers/select',headers,'POST',[JSON.stringify({mode:'langchain'})])).status,403);
   assert.equal((await request(prodApi,'/api/assistant/providers/select',headers,'POST',[JSON.stringify({mode:'byom'})])).status,400);
   assert.equal((await request(prodApi,'/api/assistant/providers/select',headers,'POST',[JSON.stringify({mode:'cli',provider:'codex'})])).status,403);
   const ans=await request(prodApi,'/api/assistant',headers,'POST',[JSON.stringify({question:'Explain Playbook projections'})]);
   assert.equal(ans.status,409);
   assert.deepEqual(ans.body,{code:'NO_AI_CONNECTED',error:'Connect your AI to use the assistant.'});
   // Stored rows byte-identical before and after providers/status/select/answer.
   assert.deepEqual(await snapTables(),before);
  }
  assert.equal(invokeCalls,0);
  assert.equal(cliProbes,0);

  // Free local assistant answers + non-assistant routes still work in production with no AI.
  assert.equal((await request(prodApi,'/api/assistant',headers,'POST',[JSON.stringify({question:'What can you do?',task:'help'})])).body.mode,'capabilities');
  assert.equal((await request(prodApi,'/api/assistant',headers,'POST',[JSON.stringify({question:'Write Python code for NFL trades'})])).body.mode,'scope_refusal');
  assert.equal((await request(prodApi,'/api/health')).status,200);
  assert.equal((await request(prodApi,'/api/auth/me',headers)).status,200);
  assert.equal((await request(prodApi,'/api/leagues',headers)).status,200);
  assert.equal((await request(prodApi,'/api/watchlist',headers)).status,200);

  // Production with PLAYBOOK_LOCAL_CLI_PROVIDERS=true: CLI works, langchain still disabled (403).
  process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS='true';
  const prodWithCli=await request(prodApi,'/api/assistant/providers',headers);
  assert.equal(prodWithCli.body.localCliEnabled,true);
  assert.deepEqual(prodWithCli.body.active,{mode:'cli',provider:'codex',model:'',effort:'low'});
  assert.equal(prodWithCli.body.langchain.available,false);
  assert.equal(prodWithCli.body.langchain.configured,false);
  assert.equal((await request(prodApi,'/api/assistant/providers/select',headers,'POST',[JSON.stringify({mode:'langchain'})])).status,403);

  // Locally (non-production): saved byom row or credential-only user picks usable CLI, or 'none' when CLI off — NEVER langchain unless explicitly selected.
  process.env.NODE_ENV='test';
  process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS='false';
  for(const savedMode of [null,'byom']){
   if(savedMode===null)await prodDb.run("DELETE FROM assistant_preferences WHERE user_id='admin'");
   else await prodDb.run("INSERT INTO assistant_preferences VALUES('admin','byom',NULL,NULL,NULL,12) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode");
   const before=await snapTables();
   const prov=await request(prodApi,'/api/assistant/providers',headers);
   assert.deepEqual(prov.body.active,none);
   assert.equal(prov.body.langchain.available,true);
   assert.equal(prov.body.langchain.configured,true);
   const ans=await request(prodApi,'/api/assistant',headers,'POST',[JSON.stringify({question:'Explain Playbook projections'})]);
   assert.equal(ans.status,409);
   assert.equal(ans.body.code,'NO_AI_CONNECTED');
   assert.deepEqual(await snapTables(),before);
  }
  // Enable CLI locally: former BYOM user auto-picks usable CLI instead of langchain.
  delete process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS;
  assert.deepEqual((await request(prodApi,'/api/assistant/providers',headers)).body.active,{mode:'cli',provider:'codex',model:'',effort:'low'});
  // Same user locally CAN explicitly pick langchain, and then shared Gemini works with its limits.
  assert.equal((await request(prodApi,'/api/assistant/providers/select',headers,'POST',[JSON.stringify({mode:'langchain'})])).status,200);
  const localAns=await request(prodApi,'/api/assistant',headers,'POST',[JSON.stringify({question:'Explain Playbook projections'})]);
  assert.equal(localAns.status,200);
  assert.equal(localAns.body.answer,'shared local reply');
  assert.equal(invokeCalls,1);
  assert.equal(cliCalls,0);
  console.log('Production Gemini disablement, BYOM removal and stored-row preservation passed');
 }finally{
  if(prevEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=prevEnv;
  if(prevCli===undefined)delete process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS;else process.env.PLAYBOOK_LOCAL_CLI_PROVIDERS=prevCli;
  await prodDb.close();
 }
}
assert.equal((await request(api,'/api/leagues/a/b/workspace',headers,'POST')).status,404);
const other=await openDatabase(':memory:');
await seed(other);
const second=await createApi(other);
const player={id:'only_a',name:'Test Player',position:'QB',team:'CAR'};
const payload={provider:'test',version:'1',asOf:'2025-01-01T00:00:00Z',players:[player]};
assert.equal((await request(api,'/api/admin/catalog?test=1',headers,'POST',[JSON.stringify(payload)+' '.repeat(70000)])).status,201);
const watch=async handler=>await request(handler,'/api/watchlist',headers,'POST',[JSON.stringify({player:player.id,saved:true})]);
assert.equal((await watch(api)).status,200);
assert.equal((await watch(second)).status,400);
console.log('Database catalog isolation passed');
await other.close();
await db.exec('UPDATE users SET verified=1');
const login=async(auth={})=>{
 const response=await request(api,'/api/auth/login',auth,'POST',[input]);
 assert.equal(response.status,200);
 return {cookie:response.headers['Set-Cookie'].split(';')[0]};
};
const old=await login(),first=await login(old),secondLogin=await login();
assert.equal((await request(api,undefined,old)).body.user,null);
assert.equal((await request(api,undefined,first)).body.user.email,email);
const logoutAll=async auth=>await request(api,'/api/auth/logout-all',auth,'POST',['{}']);
assert.equal((await logoutAll({})).status,401);
const logout=await logoutAll(first);
assert.deepEqual(logout.body,{ok:true});
assert.match(logout.headers['Set-Cookie'],/Max-Age=0/);
const me=async auth=>(await request(api,undefined,auth)).body.user;
assert.equal(await me(secondLogin),null);
assert.equal((await me(headers)).id,'admin');
const realNow=Date.now;
let clock=realNow();
Date.now=()=>clock;
try{
 await api.tick();
 clock+=30000;
 assert.equal((await health()).ok,true);
 clock++;
 assert.equal((await health()).ok,false);
 clock+=30000;
 assert.equal((await request(small,undefined,{'x-real-ip':'192.0.2.9'})).status,200);
 const auth=await login();
 const row=async ()=>await db.one("SELECT * FROM sessions WHERE user_id!='admin'");
 assert.equal((await row()).created,clock);
 clock+=59999;
 await me(auth);
 assert.equal((await row()).last_seen,clock-59999);
 clock++;
 await me(auth);
 assert.equal((await row()).last_seen,clock);
 clock+=7200000;
 assert.equal(await me(auth),null);
 await api.tick();
 assert.equal(await row(),undefined);
 const active=await login();
 for(let i=1;i<=7;i++){
  clock+=3600000;
  assert.equal((await me(active)).email,email);
 }
 clock+=3600000;
 assert.equal(await me(active),null);
 console.log('Logout-all, idle, absolute expiry and worker purge passed');
}finally{Date.now=realNow}
{
 const {gunzipSync}=await import('node:zlib');
 let releaseFeed;
 const gate=new Promise(r=>{releaseFeed=r});
 const bigGames=Array.from({length:40},(_,i)=>({id:'g'+i,name:'Game '+i+' payload padding text for compression'}));
 const rawReq=async(handler,path,hdrs={})=>{
  const req={headers:{origin,'content-type':'application/json',...hdrs},method:'GET',url:path,
   socket:{remoteAddress:'127.0.0.1'},async *[Symbol.asyncIterator](){}};
  const result={headers:{}};
  const res={
   setHeader(k,v){result.headers[k]=v},
   writeHead(status,h){result.status=status;Object.assign(result.headers,h)},
   end(data){result.raw=data}
  };
  await handler(req,res,new URL(path,origin));
  return result;
 };
 const capped=await createApi(db,{origin,maxInFlight:1,footballFeed:{get:async()=>{await gate;return {season:2026,week:1,games:bigGames};}}});
 await capped.tick();
 const first=rawReq(capped,'/api/football/public',{'accept-encoding':'gzip'});
 await new Promise(r=>setImmediate(r));
 const shed=await rawReq(capped,'/api/auth/me');
 assert.equal(shed.status,503);
 assert.equal(shed.headers['Retry-After'],'1');
 assert.equal(JSON.parse(shed.raw).code,'UNAVAILABLE');
 const hp=await rawReq(capped,'/api/health');
 assert.equal(hp.status,200);
 assert.equal(JSON.parse(hp.raw).ok,true);
 releaseFeed();
 const gz=await first;
 assert.equal(gz.status,200);
 assert.equal(gz.headers['Content-Encoding'],'gzip');
 assert.equal(gz.headers.Vary,'Accept-Encoding');
 assert.equal(JSON.parse(gunzipSync(gz.raw)).games.length,40);
 const tiny=await rawReq(capped,'/api/auth/me',{'accept-encoding':'gzip'});
 assert.equal(tiny.status,200);
 assert.equal(tiny.headers['Content-Encoding'],undefined);
 const q0=await rawReq(capped,'/api/football/public',{'accept-encoding':'gzip;q=0'});
 assert.equal(q0.status,200);
 assert.equal(q0.headers['Content-Encoding'],undefined);
 assert.equal(JSON.parse(q0.raw).games.length,40);
 console.log('In-flight cap, health exemption and gzip compression passed');
}
await api.tick();
await db.close();
const failed=await request(api,'/api/health');
assert.equal(failed.status,503);
assert.equal(failed.body.ok,false);
assert.equal(failed.body.worker.ok,true);
