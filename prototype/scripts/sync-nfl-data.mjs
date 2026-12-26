// Brings in NFL data shared by every league; the running app also does this by itself.
//   node scripts/sync-nfl-data.mjs forecast FOLDER          newest model forecast in the model project's output folder
//   node scripts/sync-nfl-data.mjs stats SEASON FROM [TO]   finished weeks
import {openDatabase} from '../backend/db.mjs';
import {createNflData} from '../backend/nfl-data.mjs';
const [kind,...args]=process.argv.slice(2),numbers=args.map(Number);
if(!(kind==='forecast'&&args.length===1)&&!(kind==='stats'&&args.length>=2&&numbers.every(Number.isInteger)))throw Error('Use: forecast FOLDER, or stats SEASON FROM [TO]');
const db=await openDatabase();
try{
 const nfl=createNflData(db);
 if(kind==='forecast')console.log(await nfl.importForecast(args[0]));
 else for(let week=numbers[1];week<=(numbers[2]??numbers[1]);week++)console.log(await nfl.syncWeek(numbers[0],week));
}finally{await db.close();}
