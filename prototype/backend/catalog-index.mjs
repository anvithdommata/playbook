// Sample workspaces and new databases share these initial identities only.
const samples = Object.fromEntries(Object.entries({QB:['allen','jackson','darnold'],RB:['bijan','gibbs','cook','bigsby'],WR:['jefferson','chase','wilson','reed','mooney','downs','shakir','dell'],TE:['bowers','mcbride','otton']}).flatMap(([pos,ids])=>ids.map(id=>[id,pos])));

const indexes=new WeakMap();
export async function createCatalogIndex(db){
 if(indexes.has(db))return indexes.get(db);
 const positions=new Map(Object.entries(samples));
 const index={
  has:id=>positions.has(id),
  position:id=>positions.get(id),
  all:()=>Object.fromEntries(positions),
  ids:()=>[...positions.keys()],
  add(players){
   for(const {id,position} of players)positions.set(id,position);
  }
 };
 index.add(await db.all('SELECT id,position FROM player_catalog'));
 indexes.set(db,index);
 return index;
}
