import {randomBytes,createHash,createHmac,createCipheriv,createDecipheriv,timingSafeEqual} from 'node:crypto';
import {MFA,mfaState,next} from './lifecycles.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
export function totp(secret,step=Math.floor(Date.now()/30000),digits=6){const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));const mac=createHmac('sha1',secret).update(counter).digest(),offset=mac[mac.length-1]&15;return String((mac.readUInt32BE(offset)&0x7fffffff)%10**digits).padStart(digits,'0');}
function base32(bytes){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,value=0,result='';for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5){result+=alphabet[(value>>>(bits-5))&31];bits-=5;}}if(bits)result+=alphabet[(value<<(5-bits))&31];return result;}
export function createIdentity(db,{one,all,run,fail,transaction,audit,hashPassword,checkPassword,sendMail,origin,mfaKey=process.env.MFA_ENCRYPTION_KEY}){
 const key=typeof mfaKey==='string'&&/^[a-f0-9]{64}$/i.test(mfaKey)?Buffer.from(mfaKey,'hex'):null;
 const encrypt=secret=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),encrypted=Buffer.concat([cipher.update(secret),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');};
 const decrypt=value=>{if(!key)fail(503,'MFA encryption key is not configured');const bytes=Buffer.from(value,'base64'),cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));cipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);};
 const password=value=>{if(typeof value!=='string'||value.length<8||value.length>128)fail(400,'Use a password with 8–128 characters');return value;};
 async function checkSecondFactor(user,code,force=false){
  const m=await one('SELECT * FROM mfa WHERE owner=?',user.id);if(!m?.enabled&&!force)return;
  if(!m||typeof code!=='string'||!/^\d{6}$/.test(code))fail(401,'Enter a valid authenticator code');
  const secret=decrypt(m.secret),step=Math.floor(Date.now()/30000);let accepted=-1;
  for(const n of [step-1,step,step+1])if(n>m.last_step&&timingSafeEqual(Buffer.from(totp(secret,n)),Buffer.from(code)))accepted=n;
  if(accepted<0)fail(401,'Authenticator code is incorrect, expired or already used');
  // Only one request can use a code, even if two arrive together.
  if(!await run('UPDATE mfa SET last_step=? WHERE owner=? AND last_step<?',accepted,user.id,accepted))fail(401,'Authenticator code is incorrect, expired or already used');
 }
 async function handle({route,method,user,body,send}){
  const publicRoutes=['request-verification','verify-email','request-reset','reset-password'];
  const action=route.startsWith('/api/auth/')?route.slice(10):'';
  if(![...publicRoutes,'change-password','mfa/status','mfa/start','mfa/enable','mfa/disable'].includes(action))return false;
  if(!publicRoutes.includes(action)&&!user)fail(401,'Sign in to manage account security');
  if(action==='mfa/status'&&method==='GET'){send(200,{configured:!!key,enabled:!!(await one('SELECT enabled FROM mfa WHERE owner=?',user.id))?.enabled,emailDelivery:!!sendMail});return true;}
  if(method!=='POST')fail(405,'Method not allowed');const b=await body();
  if(['request-verification','request-reset'].includes(action)){
   if(!sendMail)fail(503,'Email delivery is not connected. Use the local test-account workflow.');
   const email=typeof b.email==='string'?b.email.trim().toLowerCase():'';if(email.length>254||!email.includes('@'))fail(400,'Enter a valid email');
   const u=await one('SELECT * FROM users WHERE email=?',email),purpose=action==='request-reset'?'reset':'verify';
   if(u&&(purpose==='reset'||!u.verified)){
    const recent=await one('SELECT 1 FROM identity_tokens WHERE owner=? AND purpose=? AND expires>?',u.id,purpose,Date.now()+29*60000);if(!recent){
     const token=randomBytes(32).toString('hex');await transaction(async ()=>{await run('DELETE FROM identity_tokens WHERE owner=? AND purpose=?',u.id,purpose);await run('INSERT INTO identity_tokens VALUES(?,?,?,?)',hash(token),u.id,purpose,Date.now()+30*60000);},'user:'+u.id);
     // Do not make the public response time depend on the mail provider. A process restart may require requesting a new code.
     Promise.resolve().then(()=>sendMail({to:u.email,purpose,url:origin+'/#account',token})).catch(async ()=>{await run('DELETE FROM identity_tokens WHERE hash=?',hash(token));await audit('mail-worker','email.delivery-failed',{purpose});});
    }
   }
   send(202,{message:'If the account is eligible, an email with a single-use code will arrive shortly.'});return true;
  }
  if(action==='verify-email'||action==='reset-password'){
   if(typeof b.token!=='string'||!/^[a-f0-9]{64}$/.test(b.token))fail(400,'Invalid or expired code');const tokenHash=hash(b.token),purpose=action==='verify-email'?'verify':'reset';
   const record=await one('SELECT * FROM identity_tokens WHERE hash=? AND purpose=? AND expires>?',tokenHash,purpose,Date.now());if(!record)fail(400,'Invalid or expired code');
   const encoded=action==='reset-password'?await hashPassword(password(b.password)):null;
   await transaction(async ()=>{if(!await one('SELECT 1 FROM identity_tokens WHERE hash=? AND expires>?',tokenHash,Date.now()))fail(400,'Code already used or expired');if(encoded){const u=await one('SELECT * FROM users WHERE id=?',record.owner);await checkSecondFactor(u,b.code);await run('UPDATE users SET password=? WHERE id=?',encoded,record.owner);await run('DELETE FROM sessions WHERE user_id=?',record.owner);await run('DELETE FROM helper_devices WHERE user_id=?',record.owner);await run('DELETE FROM identity_tokens WHERE owner=?',record.owner);}else{await run('UPDATE users SET verified=1 WHERE id=?',record.owner);await run('DELETE FROM identity_tokens WHERE hash=?',tokenHash);}await audit(record.owner,action,{});},'user:'+record.owner);
   send(200,{ok:true,message:encoded?'Password reset. Sign in again.':'Email verified. You can sign in.'});return true;
  }
  const passwordHash=user.password??(await one('SELECT password FROM users WHERE id=?',user.id))?.password;
  if(typeof b.currentPassword!=='string'||b.currentPassword.length>128||!passwordHash||!await checkPassword(b.currentPassword,passwordHash))fail(401,'Current password is incorrect');
  if(action==='change-password'){
   const encoded=await hashPassword(password(b.password));await transaction(async ()=>{await checkSecondFactor(user,b.code);await run('UPDATE users SET password=? WHERE id=?',encoded,user.id);await run('DELETE FROM sessions WHERE user_id=?',user.id);await run('DELETE FROM helper_devices WHERE user_id=?',user.id);await run('DELETE FROM identity_tokens WHERE owner=?',user.id);await audit(user.id,'password.change',{});},'user:'+user.id);send(200,{ok:true,message:'Password changed. All sessions were signed out.'});return true;
  }
  if(!key)fail(503,'MFA encryption key is not configured');
  if(action==='mfa/start'){
   const secret=randomBytes(20);
   await transaction(async ()=>{
    next(MFA,mfaState(await one('SELECT enabled FROM mfa WHERE owner=?',user.id)),'start','MFA is already enabled');
    await run('INSERT INTO mfa(owner,secret) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET secret=excluded.secret,last_step=-1',user.id,encrypt(secret));
   },'user:'+user.id);
   const encoded=base32(secret);
   send(200,{secret:encoded,uri:`otpauth://totp/Playbook:${encodeURIComponent(user.email)}?secret=${encoded}&issuer=Playbook&algorithm=SHA1&digits=6&period=30`});return true;
  }
  await transaction(async ()=>{
   const current=mfaState(await one('SELECT enabled FROM mfa WHERE owner=?',user.id));
   if(action==='mfa/enable'){
    next(MFA,current,'enable',current==='ENABLED'?'MFA is already enabled':'Start authenticator setup first');
    await checkSecondFactor(user,b.code,true);await run('UPDATE mfa SET enabled=1 WHERE owner=?',user.id);
   }else if(action==='mfa/disable'){
    next(MFA,current,'disable','MFA is not enabled');
    await checkSecondFactor(user,b.code,true);await run('DELETE FROM mfa WHERE owner=?',user.id);
   }
   await run('DELETE FROM sessions WHERE user_id=?',user.id);await audit(user.id,action,{});
  },'user:'+user.id);send(200,{ok:true,message:'Authenticator setting changed. Sign in again.'});return true;
 }
 return {handle,checkSecondFactor,emailDelivery:!!sendMail};
}
