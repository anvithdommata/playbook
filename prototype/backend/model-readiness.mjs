// Server-owned fixed artifact only. No network, subprocess, or client-selected path.
import {readFileSync} from 'node:fs';
const artifact = new URL('../../../NFL Predictions/communication/full-catalog-readiness-20261029/week8.json', import.meta.url);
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
export function readModelReadiness(context) {
 return validateModelReadiness(JSON.parse(readFileSync(artifact,'utf8').replace(/^\uFEFF/,'')),context);
}
