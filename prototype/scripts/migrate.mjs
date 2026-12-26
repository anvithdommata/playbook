// Brings the database at DATABASE_URL up to date. Run once per release, before the app servers start.
import {openDatabase} from '../backend/db.mjs';
if(!process.env.DATABASE_URL)throw Error('Set DATABASE_URL. The embedded local database updates itself.');
const db=await openDatabase(process.env.DATABASE_URL,{max:1,migrations:'apply'});
console.log('Database schema is current');
await db.close();
