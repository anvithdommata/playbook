import {importedSampleCatalog as catalog} from './sample-catalog.js';
export const TEAM_FIXTURE_VERSION='car-gb-2026-10-29-live-v2';
const starterIds={CAR:['sl_9228','sl_7594','sl_12531','sl_12526','sl_11646','sl_2505','sl_8147'],GB:['sl_6804','sl_5850','sl_11581','sl_8167','sl_12501','sl_9484','sl_12482']};
export const teamFixtures=Object.fromEntries(['CAR','GB'].map(team=>[team,{team,name:team==='CAR'?'Carolina Panthers':'Green Bay Packers',roster:catalog.filter(p=>p.team===team&&['QB','RB','WR','TE'].includes(p.pos)).map(p=>p.id),starters:starterIds[team]}]));
// Historical selector keys remain compatible with the shared navigation shell.
export const sampleLeagues=Object.fromEntries(['syndicate','dynasty'].map((key,i)=>{const own=teamFixtures[i?'GB':'CAR'],other=teamFixtures[i?'CAR':'GB'];return [key,{...own,name:`Panthers vs Packers / ${own.name}`,teams:2,opponent:other.name,opponentProjection:null,opponentRoster:other.roster,opponentStarters:other.starters,fixtureVersion:TEAM_FIXTURE_VERSION}]}));
export function teamSeason(league){
 const teams=[league.team==='CAR'?teamFixtures.CAR:teamFixtures.GB,league.team==='CAR'?teamFixtures.GB:teamFixtures.CAR].map((t,id)=>({id,name:t.name,wins:0,losses:0,pf:0,pa:0,results:[],faab:100}));
 return {fixtureVersion:TEAM_FIXTURE_VERSION,teams,weeks:Array.from({length:7},(_,i)=>({week:i+1,lineup:[...league.starters],opponentLineup:[...league.opponentStarters],points:{},games:[{a:0,b:1,home:null,away:null}]})),transactions:[],completedWeek:7};
}
