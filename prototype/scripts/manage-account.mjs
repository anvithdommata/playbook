import {dataPath} from '../backend/data-path.mjs';
import {readFileSync} from 'node:fs';
import {openDatabase} from '../backend/db.mjs';
const [action,emailArg]=process.argv.slice(2),email=String(emailArg||'').toLowerCase();
if(!['verify-local','promote-admin'].includes(action)||!email.includes('@'))throw new Error('Usage: node scripts/manage-account.mjs verify-local|promote-admin email');
const db=openDatabase();const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);if(!user)throw new Error('Register this account first');
if(action==='verify-local'){if(process.env.NODE_ENV==='production')throw new Error('Local verification is disabled in production');db.prepare('UPDATE users SET verified=1 WHERE id=?').run(user.id)}
else {const owner=process.env.ADMIN_EMAIL||JSON.parse(readFileSync(dataPath('owner.json'),'utf8')).email;if(email!==owner?.toLowerCase())throw new Error('ADMIN_EMAIL must match the intended owner');if(!user.verified)throw new Error('Verify account first');db.prepare("UPDATE users SET role='ADMIN' WHERE id=?").run(user.id)}
db.prepare('INSERT INTO audit(actor,action,detail,created) VALUES(?,?,?,?)').run('local-operator',action,JSON.stringify({user:user.id}),Date.now());console.log('Account updated:',action);db.close();
