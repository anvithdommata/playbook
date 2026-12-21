import {dataPath} from '../backend/data-path.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {buildPredictionInputs,readPredictionCatalog} from '../backend/prediction-inputs.mjs';
// Operator-only CLI: stdout JSON; optional local normalized feed file, no network or writes.
const [season,week,cutoff,feedFile]=process.argv.slice(2);
if(!season||!week||!cutoff)throw Error('Usage: node scripts/export-prediction-inputs.mjs SEASON WEEK CUTOFF_ISO [LOCAL_NORMALIZED_FEED_JSON]');
const db=new DatabaseSync(process.env.DATABASE_PATH||dataPath('playbook.sqlite'),{readOnly:true});
try {
 const feed=feedFile?JSON.parse(await readFile(feedFile,'utf8')):null;
 console.log(JSON.stringify(buildPredictionInputs({catalog:readPredictionCatalog(db),feed,season:Number(season),week:Number(week),cutoff,asOf:new Date().toISOString()}),null,2));
} finally {db.close()}
