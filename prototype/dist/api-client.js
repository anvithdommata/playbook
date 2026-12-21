// Shared JSON client for /api. Errors carry the server's machine-readable `code`
// (AUTH_REQUIRED, FORBIDDEN, NOT_FOUND, VALIDATION, RATE_LIMITED, CONFLICT_*, UNAVAILABLE, ...).
// Older servers sent only {error}; the code is then derived from the HTTP status.
const statusCodes={400:'VALIDATION',401:'AUTH_REQUIRED',403:'FORBIDDEN',404:'NOT_FOUND',409:'CONFLICT',429:'RATE_LIMITED',502:'UNAVAILABLE',503:'UNAVAILABLE'};
export class ApiError extends Error{
 constructor(message,{status=0,code='',body=null}={}){super(message);this.name='ApiError';this.status=status;this.code=code;this.body=body}
}
export const errorCode=error=>error?.code||statusCodes[error?.status]||'';
export const isConflict=error=>errorCode(error).startsWith('CONFLICT');
export async function apiRequest(path,data,{base='/api'}={}){
 const r=await fetch(base+path,{method:data===undefined?'GET':'POST',credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 const body=await r.json().catch(()=>({}));
 if(!r.ok)throw new ApiError(body?.error||'Request failed',{status:r.status,code:body?.code||statusCodes[r.status]||'',body});
 return body;
}
// Signed-out visitors get {user:null}: 200 from current servers, 401 from older ones (tolerated).
let inflightSession=null;
export async function authSession({fresh=false}={}){
 if(!fresh&&inflightSession)return inflightSession;
 const req=(async()=>{
  try{
   const body=await apiRequest('/auth/me');
   return {user:body?.user||null,emailDelivery:Boolean(body?.emailDelivery),devPreviewAuth:Boolean(body?.devPreviewAuth)};
  }catch(error){
   if(errorCode(error)==='AUTH_REQUIRED')return {user:null,emailDelivery:false,devPreviewAuth:false};
   throw error;
  }
 })();
 inflightSession=req;
 try{return await req}
 finally{if(inflightSession===req)inflightSession=null}
}
export async function currentUser(){return (await authSession()).user}
let devSwitchSeq=0,devSwitchBusy=false;
export const isDevSwitchBusy=()=>devSwitchBusy;
export async function switchDevPreviewRole(role,{source=''}={}){
 if(role!=='ADMIN'&&role!=='USER')throw new ApiError('Choose ADMIN or USER',{status:400,code:'VALIDATION'});
 if(devSwitchBusy)return null;
 const seq=++devSwitchSeq;
 devSwitchBusy=true;
 try{
  const switched=await apiRequest('/auth/dev-switch',{role});
  let session;
  try{
   session=await authSession({fresh:true});
  }catch(meErr){
   if(seq!==devSwitchSeq)return null;
   const fallback=switched&&typeof switched==='object'&&'user'in switched
    ?{user:switched.user||null,emailDelivery:Boolean(switched.emailDelivery),devPreviewAuth:Boolean(switched.devPreviewAuth)}
    :null;
   if(typeof document!=='undefined'){
    const adminLink=document.querySelector('#admin-link');
    if(adminLink&&fallback)adminLink.hidden=fallback.user?.role!=='ADMIN';
    document.dispatchEvent(new CustomEvent('playbook:auth-change',{detail:{session:fallback,source}}));
   }
   throw meErr;
  }
  if(seq!==devSwitchSeq)return null;
  if(typeof document!=='undefined'){
   const adminLink=document.querySelector('#admin-link');
   if(adminLink)adminLink.hidden=session.user?.role!=='ADMIN';
   document.dispatchEvent(new CustomEvent('playbook:auth-change',{detail:{session,source}}));
  }
  return session;
 }finally{
  if(seq===devSwitchSeq)devSwitchBusy=false;
 }
}
