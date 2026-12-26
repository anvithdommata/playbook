import {DatabaseSync} from 'node:sqlite';
// The live collector runs on one computer and keeps its own small SQLite file, separate from the app database.
const schema=`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS quota(day TEXT PRIMARY KEY,used INTEGER NOT NULL,remaining INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS ticks(id TEXT PRIMARY KEY,day TEXT,at INTEGER);`;
// One ledger shared by every local caller. Reservation persists before network I/O; failures are never refunded.
export function createQuota(path){const db=new DatabaseSync(path);db.exec(schema);return {reserve({now=Date.now(),tick,remaining=100,final=false,reserveFinal=5}){const day=new Date(now).toISOString().slice(0,10);if(!tick||!Number.isInteger(remaining)||remaining<0)throw Error('Invalid quota input');db.exec('BEGIN IMMEDIATE');try{db.prepare('INSERT OR IGNORE INTO quota VALUES (?,0,?)').run(day,Math.min(100,remaining));db.prepare('UPDATE quota SET remaining=min(remaining,?) WHERE day=?').run(remaining,day);const q=db.prepare('SELECT * FROM quota WHERE day=?').get(day);if(db.prepare('SELECT id FROM ticks WHERE id=?').get(day+':'+tick)||q.used>=100||q.remaining<=(final?0:reserveFinal)){db.exec('COMMIT');return false}db.prepare('INSERT INTO ticks VALUES (?,?,?)').run(day+':'+tick,day,now);db.prepare('UPDATE quota SET used=used+1,remaining=remaining-1 WHERE day=?').run(day);db.exec('COMMIT');return true}catch(e){db.exec('ROLLBACK');throw e}},close(){db.close()}}}
export {fallbackSlot} from './live-state.mjs';
