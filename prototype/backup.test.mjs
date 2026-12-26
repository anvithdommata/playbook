import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from './backend/db.mjs';
import {backupDatabase,restoreToNewDatabase} from './scripts/database-backup.mjs';
const dir=mkdtempSync(path.join(tmpdir(),'playbook-backup-'));
const [source,backup,restored]=['source','snapshot.tar.gz','restored'].map(name=>path.join(dir,name));
let db;
try{
 db=await openDatabase(source);
 await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)','fixture','fixture@example.test','synthetic','USER',1,0);
 await assert.rejects(openDatabase(source),/in use/,'a second process cannot open the same folder');
 await assert.rejects(backupDatabase(source,backup),/in use/);
 await db.close();
 assert.equal((await backupDatabase(source,backup)).users,1);
 db=await openDatabase(source);await db.run('DELETE FROM users');await db.close();
 assert.equal((await restoreToNewDatabase(backup,restored)).users,1);
 db=await openDatabase(restored);
 assert.equal((await db.one('SELECT count(*) n FROM users')).n,1);
 await db.close();
 await assert.rejects(restoreToNewDatabase(backup,restored),/never overwritten/);
 await assert.rejects(backupDatabase(source,backup),/never overwritten/);
 console.log('PASS: checked snapshot, isolated restoration, single-process lock and overwrite refusal.');
}finally{
 if(db?.isOpen)await db.close();
 rmSync(dir,{recursive:true,force:true});
}
