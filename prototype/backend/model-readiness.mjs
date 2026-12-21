import {readFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,relative,isAbsolute,sep} from 'node:path';

export const fallbackContext={season:2026,week:8,cutoff:'2026-10-29T23:00:00Z'};
const defaultDir=fileURLToPath(new URL('../../../NFL Predictions/communication/',import.meta.url));
const json=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function inside(root,name){
 const file=resolve(root,name);
 function check(candidate){
  const path=relative(root,candidate);
  if(!path||path==='..'||path.startsWith('..'+sep)||isAbsolute(path))throw Error('Invalid artifact path');
 }
 check(file);
 const actual=realpathSync(file);
 check(actual);
 return actual;
}
export function selectArtifact(){
 const root=realpathSync(process.env.MODEL_ARTIFACT_DIR||defaultDir);
 let manifest;
 try{manifest=json(inside(root,'latest.json'))}
 catch(error){
  if(error.code!=='ENOENT')throw error;
  return {root,path:'full-catalog-readiness-20261029/week8.json',context:fallbackContext};
 }
 const {schema,path,season,week,cutoff}=manifest;
 if(!schema||typeof path!=='string'||!Number.isInteger(season)||!Number.isInteger(week)||
    week<1||week>18||typeof cutoff!=='string'||!Number.isFinite(Date.parse(cutoff)))throw Error('Invalid readiness manifest');
 return {root,path,context:{season,week,cutoff}};
}
export function validateModelReadiness(pack,{season,week,cutoff}) {
 if(pack?.schema!=='playbook.full-catalog-readiness.v1'||pack.season!==season||pack.week!==week||pack.cutoff!==cutoff||!Number.isFinite(Date.parse(cutoff))) throw Error('Readiness artifact context mismatch');
 if(!Array.isArray(pack.players)||pack.summary?.catalogRows!==pack.players.length) throw Error('Readiness catalog invalid');
 const ids=new Set();
 for(const p of pack.players){
  if(typeof p.id!=='string'||!p.id||ids.has(p.id)||p.modelReady!==false||!Array.isArray(p.blockers)||!p.blockers.length) throw Error('Invalid/duplicate readiness identity or unsupported ready claim');
  ids.add(p.id);
  const value=p.inference?.output?.value;
  if(value!==undefined&&(typeof value!=='number'||!Number.isFinite(value))) throw Error('Invalid forecast value');
 }
 return pack;
}
export function readModelReadiness(context,selection=selectArtifact()){
 return validateModelReadiness(json(inside(selection.root,selection.path)),context??selection.context);
}
