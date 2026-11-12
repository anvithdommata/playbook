import {BASELINES_KEY,freezeBaselines} from './live-estimate.js';
import {TEAM_FIXTURE_VERSION} from './sample-team-fixture.js';
import {sampleLiveSeason} from './sample-live.js';
import {practiceSeason} from './sample-season.js';
import {importedSampleCatalog} from './sample-catalog.js';
import {state,players as demoPlayers,leagues,seasons} from './app.js';
import {SAMPLE_KEY,createSample,mutateSample,samplePage} from './sample-workspace.js';
import {machine} from './state-machine.js';
const players=[...importedSampleCatalog,...demoPlayers.filter(d=>!importedSampleCatalog.some(p=>p.id===d.id))];
let workspaces={};try{workspaces=JSON.parse(localStorage.getItem(SAMPLE_KEY)||'{}');if(!workspaces||typeof workspaces!=='object'||Array.isArray(workspaces))workspaces={}}catch{}
const routes=['overview','matchup','standings','team','transactions','leagues','draft','commish','lab'];
const initial=Object.fromEntries(Object.entries(leagues).map(([key,l])=>[key,{roster:[...l.roster],lineup:[...l.starters]}]));
const current=()=>{const l=leagues[state.league],base=initial[state.league];let s=workspaces[state.league];if(s?.fixtureVersion!==TEAM_FIXTURE_VERSION){s=workspaces[state.league]=createSample(players,base.roster,base.lineup);Object.assign(s,{fixtureVersion:TEAM_FIXTURE_VERSION,team:l.team,teamName:l.team==='CAR'?'Carolina Panthers':'Green Bay Packers',name:'Panthers vs Packers',other:[...l.opponentRoster]});persist();}s.weeks??={};s.weeks[state.week]??=[...s.lineup];s.lineup=s.weeks[state.week];return s;};
function persist(){try{localStorage.setItem(SAMPLE_KEY,JSON.stringify(workspaces))}catch{}}
let baselines={};try{baselines=JSON.parse(localStorage.getItem(BASELINES_KEY)||'{}');if(!baselines||typeof baselines!=='object'||Array.isArray(baselines))baselines={}}catch{}
// Live reference poller: idle ─fetch─▶ fetching ─▶ live | failed, and either ─fetch─▶ fetching again.
// The last good feed is kept through a failure and shown with the failure note.
const LIVE_FAILED='Live source unavailable; last observation retained';
const live=machine('idle',{idle:{fetch:'fetching'},fetching:{ok:'live',fail:'failed'},live:{fetch:'fetching'},failed:{fetch:'fetching'}});
let liveFeed=null,liveRequest=null,liveTimer=null,lastAttempt=0;
const liveError=()=>live.is('failed')?LIVE_FAILED:null;
function seasonForCurrent(){const s=current(),opposite=workspaces[state.league==='syndicate'?'dynasty':'syndicate'];const result=practiceSeason(seasons[state.league],s,players,state.week);if(opposite?.fixtureVersion===TEAM_FIXTURE_VERSION)result.opponentLineup=opposite.weeks?.[state.week]||opposite.lineup;return sampleLiveSeason(result,players,liveFeed,state.week,liveError(),baselines);}
function visibleSample(){return state.dataMode==='sample'&&routes.includes(state.page)&&!document.hidden;}
function renderLive(){const root=document.querySelector('#platform-page');if(!root||!visibleSample()||document.querySelector('dialog[open]')||root.contains(document.activeElement)&&document.activeElement.matches('input,select,textarea'))return;mountSample(root,state.page);}
async function updateLive(force=false){
 if(live.is('fetching'))return liveRequest;
 if(!visibleSample())return;
 if(!force&&Date.now()-lastAttempt<60000)return;
 clearTimeout(liveTimer);lastAttempt=Date.now();live.send('fetch');
 liveRequest=(async()=>{try{const response=await fetch('/api/football/public',{signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('Live source unavailable');const feed=await response.json();if(!Array.isArray(feed.games)||!Array.isArray(feed.identities))throw Error('Live source context unavailable');baselines=freezeBaselines(feed,baselines);try{localStorage.setItem(BASELINES_KEY,JSON.stringify(baselines))}catch{}liveFeed=feed;live.send('ok');}catch{live.send('fail');}finally{liveRequest=null;renderLive();if(visibleSample())liveTimer=setTimeout(()=>updateLive(true),liveFeed?.games.some(g=>g.state==='in')?60000:300000);}})();
 return liveRequest;
}
export function mountSample(root,page){if(state.dataMode!=='sample'||!routes.includes(page))return false;root.innerHTML=samplePage(page,current(),players,state.week,seasonForCurrent());document.querySelector('#source-footer').textContent=liveFeed?'Practice rosters / Sleeper PPR live references / browser-only lineup edits':'Practice rosters / live references loading / browser-only lineup edits';void updateLive();return true;}
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(liveTimer);else if(visibleSample())void updateLive(true)});
document.addEventListener('click',e=>{if(e.target.closest('[data-sample-refresh]'))void updateLive(true)});
function refresh(message='Local sample updated.'){const root=document.querySelector('#platform-page');if(root){mountSample(root,state.page);root.querySelector('#sample-message').textContent=message;}}
const UNDOABLE=['swap','lineup','drop'];
function act(action,b){const s=current();const league=state.league,week=state.week,before=UNDOABLE.includes(action)?JSON.stringify(s):null;if(action==='reset'){workspaces={};current();}else if(action==='drop-review'){s.dropReview=b.player;refresh('Review drop: this removes only a benched sample player.');const button=document.createElement('button');button.className='button';button.dataset.sample='drop';button.dataset.player=b.player;button.textContent='Confirm sample drop';document.querySelector('#sample-message').append(button);return;}else if(action==='draft-search')s.draftQuery=String(b.query||'').slice(0,100);else if(action==='sort-name'||action==='sort-points')s.sort=action==='sort-name'?'name':'points';else mutateSample(s,action,b,players);if(action!=='reset')s.weeks[state.week]=[...s.lineup];persist();refresh();if(before)offerUndo(action,league,week,before,s);}
// Local-only undo for lineup moves: restores the browser copy of the sample workspace.
function offerUndo(action,league,week,before,s){const prior=JSON.parse(before),name=id=>players.find(p=>p.id===id)?.name||'Player';const benched=prior.lineup.filter(id=>!s.lineup.includes(id)),started=s.lineup.filter(id=>!prior.lineup.includes(id));if(action!=='drop'&&!benched.length&&!started.length)return;const message=action==='drop'?`${name(b_id(prior,s))} dropped`:benched.length===1?`${name(benched[0])} moved to bench`:`Lineup updated`;document.dispatchEvent(new CustomEvent('playbook:undoable',{detail:{message,undo:()=>{if(state.league!==league||state.week!==week)return false;workspaces[league]=prior;persist();refresh('Move undone. Local sample restored.');return true}}}))}
function b_id(prior,s){return prior.roster.find(id=>!s.roster.includes(id))}
document.addEventListener('click',e=>{const button=e.target.closest('[data-sample]');if(!button||state.dataMode!=='sample')return;try{act(button.dataset.sample,button.dataset)}catch(error){refresh(error.message)}});
document.addEventListener('submit',e=>{const action=e.target.dataset.sampleForm;if(!action||state.dataMode!=='sample')return;e.preventDefault();try{act(action,Object.fromEntries(new FormData(e.target)))}catch(error){refresh(error.message)}});

document.addEventListener('playbook:player-card-closed',()=>renderLive());
