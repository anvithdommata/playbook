import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from './backend/db.mjs';
import {backupDatabase,restoreToNewDatabase,validateDatabase} from './scripts/database-backup.mjs';
const dir=mkdtempSync(path.join(tmpdir(),'playbook-backup-')),source=path.join(dir,'source.sqlite'),backup=path.join(dir,'snapshot.sqlite'),restored=path.join(dir,'restored.sqlite');
try{const db=openDatabase(source);db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?)').run('fixture','fixture@example.test','synthetic','USER',1,0);backupDatabase(source,backup);db.prepare('DELETE FROM users').run();db.close();restoreToNewDatabase(backup,restored);validateDatabase(restored);const check=openDatabase(restored);assert.equal(check.prepare('SELECT count(*) n FROM users').get().n,1);check.close();assert.throws(()=>restoreToNewDatabase(backup,restored));assert.throws(()=>backupDatabase(source,backup));console.log('PASS: consistent WAL-backed snapshot, integrity verification, isolated restoration and overwrite refusal.');}finally{assert.ok(path.resolve(dir).startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(dir).startsWith('playbook-backup-'));rmSync(dir,{recursive:true,force:true});}
