// User-connected models ("bring your own model").
// A user can save an API key for Gemini, OpenAI, Anthropic or OpenRouter, or sign in with
// OpenRouter (OAuth PKCE, which issues a key tied to the user's own OpenRouter account).
// Keys are encrypted with AES-256-GCM using PLAYBOOK_CREDENTIAL_KEY and are never returned
// to the browser. Requests go only to the fixed provider endpoints below; the browser cannot
// supply a URL, a system prompt or token limits. The shared Playbook system prompt is always used.
import {randomBytes,createCipheriv,createDecipheriv,createHash} from 'node:crypto';
import {ChatGoogle} from '@langchain/google';

export const PROVIDERS={
 gemini:{label:'Google Gemini',defaultModel:'gemini-3.1-flash-lite',keyPattern:/^[A-Za-z0-9_-]{30,64}$/,keyHint:'Starts with "AIza", from Google AI Studio'},
 openai:{label:'OpenAI',defaultModel:null,keyPattern:/^sk-[A-Za-z0-9_-]{20,200}$/,keyHint:'Starts with "sk-", from platform.openai.com'},
 anthropic:{label:'Anthropic',defaultModel:'claude-haiku-5-5',keyPattern:/^sk-ant-[A-Za-z0-9_-]{20,200}$/,keyHint:'Starts with "sk-ant-", from console.anthropic.com'},
 openrouter:{label:'OpenRouter',defaultModel:'openrouter/auto',keyPattern:/^sk-or-[A-Za-z0-9_-]{20,200}$/,keyHint:'Starts with "sk-or-", or use Sign in with OpenRouter'},
};
const MODEL=/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;
const fail=(status,message)=>{throw Object.assign(new Error(message),{status,safe:true})};

export function credentialKey(env=process.env,local={}){
 const raw=env.PLAYBOOK_CREDENTIAL_KEY||local.PLAYBOOK_CREDENTIAL_KEY||'';
 return /^[a-f0-9]{64}$/i.test(raw)?Buffer.from(raw,'hex'):null;
}

export function createModelCredentials(db,{getKey,now=()=>Date.now(),fetcher=fetch,origin='http://127.0.0.1:4173'}={}){
 db.exec('CREATE TABLE IF NOT EXISTS assistant_credentials(user_id TEXT PRIMARY KEY,provider TEXT NOT NULL,model TEXT NOT NULL,secret TEXT NOT NULL,hint TEXT NOT NULL,source TEXT NOT NULL,updated INTEGER NOT NULL)');
 db.exec('CREATE TABLE IF NOT EXISTS assistant_oauth(user_id TEXT PRIMARY KEY,verifier TEXT NOT NULL,created INTEGER NOT NULL)');
 const key=async()=>{const k=await getKey();if(!k)fail(503,'Connecting your own model needs PLAYBOOK_CREDENTIAL_KEY (64 hex characters) in the server’s private .env.local.');return k};
 const encrypt=async text=>{const k=await key(),iv=randomBytes(12),c=createCipheriv('aes-256-gcm',k,iv),body=Buffer.concat([c.update(text,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),body]).toString('base64')};
 const decrypt=async text=>{const k=await key(),b=Buffer.from(text,'base64'),d=createDecipheriv('aes-256-gcm',k,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8')};

 function view(user){const r=db.prepare('SELECT provider,model,hint,source,updated FROM assistant_credentials WHERE user_id=?').get(user.id);return r?{provider:r.provider,label:PROVIDERS[r.provider]?.label||r.provider,model:r.model,hint:r.hint,source:r.source,updated:new Date(r.updated).toISOString()}:null}
 async function status(user){return {connected:view(user),available:!!(await getKey()),providers:Object.fromEntries(Object.entries(PROVIDERS).map(([id,p])=>[id,{label:p.label,defaultModel:p.defaultModel,keyHint:p.keyHint}]))}}
 async function save(user,b){
  const provider=String(b?.provider||'');if(!Object.hasOwn(PROVIDERS,provider))fail(400,'Choose Gemini, OpenAI, Anthropic or OpenRouter.');
  const p=PROVIDERS[provider],apiKey=String(b.apiKey||'').trim(),model=String(b.model||p.defaultModel||'').trim();
  if(!p.keyPattern.test(apiKey))fail(400,`That doesn't look like a ${p.label} API key. ${p.keyHint}.`);
  if(!MODEL.test(model))fail(400,`Enter the ${p.label} model name to use${p.defaultModel?'':' (for example from your provider’s model list)'}.`);
  const secret=await encrypt(apiKey);
  db.prepare('INSERT INTO assistant_credentials VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,secret=excluded.secret,hint=excluded.hint,source=excluded.source,updated=excluded.updated').run(user.id,provider,model,secret,'…'+apiKey.slice(-4),'api_key',now());
  return view(user);
 }
 async function setModel(user,b){const cur=view(user);if(!cur)fail(404,'No model connected.');const model=String(b?.model||'').trim();if(!MODEL.test(model))fail(400,'Enter a valid model name.');db.prepare('UPDATE assistant_credentials SET model=?,updated=? WHERE user_id=?').run(model,now(),user.id);return view(user)}
 function remove(user){db.prepare('DELETE FROM assistant_credentials WHERE user_id=?').run(user.id);db.prepare('DELETE FROM assistant_oauth WHERE user_id=?').run(user.id);return {connected:null}}

 // OpenRouter OAuth PKCE. The session cookie is SameSite=Strict, so the redirect lands on a
 // static page that finishes the exchange with a same-origin POST.
 async function startOpenRouter(user){
  await key();
  const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
  db.prepare('INSERT INTO assistant_oauth VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET verifier=excluded.verifier,created=excluded.created').run(user.id,verifier,now());
  const callback=new URL('/openrouter-callback.html',origin).href;
  return {url:`https://openrouter.ai/auth?callback_url=${encodeURIComponent(callback)}&code_challenge=${challenge}&code_challenge_method=S256`};
 }
 async function finishOpenRouter(user,b){
  const code=String(b?.code||'');if(!/^[A-Za-z0-9_-]{8,200}$/.test(code))fail(400,'OpenRouter did not return a valid sign-in code.');
  const row=db.prepare('SELECT verifier,created FROM assistant_oauth WHERE user_id=?').get(user.id);
  if(!row||now()-row.created>10*60000)fail(409,'This OpenRouter sign-in expired. Start it again from Account.');
  db.prepare('DELETE FROM assistant_oauth WHERE user_id=?').run(user.id);
  let r;try{r=await fetcher('https://openrouter.ai/api/v1/auth/keys',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code,code_verifier:row.verifier,code_challenge_method:'S256'}),signal:AbortSignal.timeout(15000)})}catch{fail(502,'Could not reach OpenRouter. Try again.')}
  const body=await r.json().catch(()=>({}));
  if(!r.ok||typeof body.key!=='string'||!body.key)fail(502,'OpenRouter did not approve the sign-in.');
  const secret=await encrypt(body.key);
  db.prepare('INSERT INTO assistant_credentials VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,secret=excluded.secret,hint=excluded.hint,source=excluded.source,updated=excluded.updated').run(user.id,'openrouter',PROVIDERS.openrouter.defaultModel,secret,'…'+body.key.slice(-4),'oauth',now());
  return view(user);
 }
 /** The user's connection with its decrypted key, for a server-side call only. */
 async function resolve(user){const r=db.prepare('SELECT provider,model,secret FROM assistant_credentials WHERE user_id=?').get(user.id);if(!r)return null;try{return {provider:r.provider,model:r.model,apiKey:await decrypt(r.secret)}}catch{fail(503,'Your saved model key can no longer be read (the server key changed). Remove it and connect again in Account.')}}
 return {status,save,setModel,remove,startOpenRouter,finishOpenRouter,resolve};
}

/** One completion through a user's own provider. Returns {text, usage:{input_tokens, output_tokens}}. */
export async function callProvider({provider,model,apiKey},{system,user,maxOutputTokens,thinking='low',fetcher=fetch,timeoutMs=45000}){
 const signal=AbortSignal.timeout(timeoutMs);
 const json=async(url,headers,body)=>{const r=await fetcher(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),signal});const data=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error('Provider error'),{status:r.status,provider});return data};
 if(provider==='gemini'){
  const llm=new ChatGoogle({model,apiKey,platformType:'gai',reasoningEffort:thinking,maxOutputTokens,maxRetries:0});
  const m=await llm.invoke([['system',system],['human',user]],{signal,callbacks:[],tracingEnabled:false});
  const text=typeof m.content==='string'?m.content:(m.content||[]).filter(p=>p?.type==='text'&&p.thought!==true).map(p=>p.text||'').join('');
  return {text,usage:m.usage_metadata};
 }
 if(provider==='anthropic'){
  const d=await json('https://api.anthropic.com/v1/messages',{'x-api-key':apiKey,'anthropic-version':'2023-06-01'},{model,max_tokens:maxOutputTokens,system,messages:[{role:'user',content:user}]});
  return {text:(d.content||[]).filter(b=>b.type==='text').map(b=>b.text).join(''),usage:{input_tokens:d.usage?.input_tokens,output_tokens:d.usage?.output_tokens}};
 }
 if(provider==='openai'||provider==='openrouter'){
  const url=provider==='openai'?'https://api.openai.com/v1/chat/completions':'https://openrouter.ai/api/v1/chat/completions';
  const body={model,messages:[{role:'system',content:system},{role:'user',content:user}],...(provider==='openai'?{max_completion_tokens:maxOutputTokens}:{max_tokens:maxOutputTokens})};
  const d=await json(url,{authorization:'Bearer '+apiKey,...(provider==='openrouter'?{'x-title':'Playbook Fantasy Assistant'}:{})},body);
  return {text:d.choices?.[0]?.message?.content||'',usage:{input_tokens:d.usage?.prompt_tokens,output_tokens:d.usage?.completion_tokens}};
 }
 throw Object.assign(new Error('Unsupported provider'),{status:400,safe:true});
}
