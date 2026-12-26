// Sample workspaces and new databases share these initial identities only.
const samples = Object.fromEntries(Object.entries({QB:['allen','jackson','darnold'],RB:['bijan','gibbs','cook','bigsby'],WR:['jefferson','chase','wilson','reed','mooney','downs','shakir','dell'],TE:['bowers','mcbride','otton']}).flatMap(([pos,ids])=>ids.map(id=>[id,pos])));

const indexes=new WeakMap();
export async function createCatalogIndex(db){
 if(indexes.has(db))return indexes.get(db);
 const positions=new Map(Object.entries(samples));
 let snapshot=null,snapshotJson=null;
 const rebuild=()=>{
  snapshot=Object.freeze(Object.fromEntries(positions));
  snapshotJson=JSON.stringify(snapshot);
 };
 let version,check,nextCheck=0;
 async function refresh(){
  const row=await db.one('SELECT max(id) AS version FROM catalog_versions');
  if(row.version!==version){
   index.add(await db.all('SELECT id,position FROM player_catalog'));
   version=row.version;
  }
  nextCheck=Date.now()+1000;
 }
 const index={
  refresh(force=false){
   if(!force&&Date.now()<nextCheck)return;
   return check??=refresh().finally(()=>{check=null});
  },
  has:id=>positions.has(id),
  position:id=>positions.get(id),
  all:()=>{if(!snapshot)rebuild();return snapshot;},
  json:()=>{if(!snapshotJson)rebuild();return snapshotJson;},
  ids:()=>[...positions.keys()],
  add(players){
   for(const {id,position} of players)positions.set(id,position);
   snapshot=null;snapshotJson=null;
  }
 };
 await index.refresh();
 indexes.set(db,index);
 return index;
}
