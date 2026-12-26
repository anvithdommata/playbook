import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash,createDecipheriv} from 'node:crypto';
import {openDatabase} from './backend/db.mjs';
import {createApi} from './backend/api.mjs';
import {totp} from './backend/identity.mjs';
// Public RFC 6238 SHA-1 vectors, not real account credentials.
const rfcSecret=Buffer.from('12345678901234567890');
for(const [timestamp,expected] of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037'],[20000000000,'65353130']])assert.equal(totp(rfcSecret,Math.floor(timestamp/30),8),expected);
const db=await openDatabase(':memory:'),mail=[];const mfaKey='ab'.repeat(32);const server=http.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
const api=await createApi(db,{origin,mfaKey,sendMail:async m=>{mail.push(m);}});server.on('request',(q,s)=>api(q,s,new URL(q.url,origin)));
async function call(path,data,cookie=''){const r=await fetch(origin+'/api'+path,{method:data===undefined?'GET':'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
const email='identity@example.test',initial='InitialPassword123!',next='ChangedPassword123!';
try{
 await call('/auth/register',{email,password:initial});
 const eligible=await call('/auth/request-verification',{email});const unknown=await call('/auth/request-verification',{email:'unknown@example.test'});assert.deepEqual(eligible.body,unknown.body);assert.equal(eligible.status,202);assert.equal(mail.length,1);
 const token=mail[0].token;assert.equal((await db.one('SELECT hash FROM identity_tokens')).hash,createHash('sha256').update(token).digest('hex'));
 const expired='cd'.repeat(32);await db.run('INSERT INTO identity_tokens VALUES(?,?,?,?)', createHash('sha256').update(expired).digest('hex'),(await db.one('SELECT id FROM users WHERE email=?', email)).id,'verify',Date.now()-1);assert.equal((await call('/auth/verify-email',{token:expired})).status,400);
 assert.equal((await call('/auth/verify-email',{token})).status,200);assert.equal((await call('/auth/verify-email',{token})).status,400);
 const old=(await call('/auth/login',{email,password:initial})).cookie;assert.ok(old);
 await call('/auth/request-reset',{email});const reset=mail.at(-1).token;
 assert.equal((await call('/auth/reset-password',{token:reset,password:next})).status,200);
 assert.equal((await call('/auth/me',undefined,old)).body.user,null,'reset revokes sessions');
 assert.equal((await call('/auth/login',{email,password:initial})).status,401);const logged=(await call('/auth/login',{email,password:next})).cookie;
 assert.equal((await call('/auth/reset-password',{token:reset,password:next})).status,400);
 const setup=await call('/auth/mfa/start',{currentPassword:next},logged);assert.equal(setup.status,200);assert.match(setup.body.secret,/^[A-Z2-7]{32}$/);
 const u=await db.one('SELECT id FROM users WHERE email=?', email),stored=(await db.one('SELECT secret FROM mfa WHERE owner=?', u.id)).secret;assert.ok(!stored.includes(setup.body.secret));
 const bytes=Buffer.from(stored,'base64'),decipher=createDecipheriv('aes-256-gcm',Buffer.from(mfaKey,'hex'),bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));const secret=Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]);
 assert.equal((await call('/auth/mfa/enable',{currentPassword:next,code:'invalid'},logged)).status,401);
 const code=totp(secret);assert.equal((await call('/auth/mfa/enable',{currentPassword:next,code},logged)).status,200);
 assert.equal((await call('/auth/me',undefined,logged)).body.user,null);
 assert.equal((await call('/auth/login',{email,password:next})).status,401);
 assert.equal((await call('/auth/login',{email,password:next,code})).status,401,'enrollment code cannot be replayed');
 const future=totp(secret,Math.floor(Date.now()/30000)+1),mfaLogin=await call('/auth/login',{email,password:next,code:future});assert.equal(mfaLogin.status,200);
 assert.equal((await call('/auth/login',{email,password:next,code:future})).status,401,'login code cannot be replayed');
 assert.equal((await call('/auth/change-password',{currentPassword:next,password:initial,code:future},mfaLogin.cookie)).status,401);
 await db.run('UPDATE mfa SET last_step=-1 WHERE owner=?', u.id); // Synthetic fixture advances the replay boundary without sleeping.
 assert.equal((await call('/auth/change-password',{currentPassword:next,password:initial,code:totp(secret)},mfaLogin.cookie)).status,200);
 assert.equal((await call('/auth/me',undefined,mfaLogin.cookie)).body.user,null);
 console.log('PASS: RFC TOTP vectors, encrypted enrollment, verification/reset token hashes/expiry/single-use, neutral email response, session revocation, mandatory MFA and replay prevention. Emails captured in memory only.');
}finally{await new Promise(r=>server.close(r));await db.close();}
