import {watchDraft} from './live-drafts.js';
import {openConfirmDialog,openPromptDialog} from './dialogs.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const contexts=new Map(),draftSelections=new Map(),draftQueueDrafts=new Map();let stopDraft=null,renderGeneration=0;
const ctxKey=c=>c.league.id+':'+c.user.id;
const active=()=>{const d=document.querySelector('#native-engine')?.dataset;return d?contexts.get(d.league+':'+d.user):null;};
async function api(path,data){const r=await fetch('/api'+path,{method:data===undefined?'GET':'POST',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const b=await r.json();if(!r.ok)throw Error(b.error||'Request failed');return b;}
const time=n=>n?new Date(n).toLocaleString():'Not scheduled';
const error=e=>{const node=document.querySelector('#platform-message');if(node)node.textContent=e.message;};
const button=(label,action,data='')=>`<button type="button" class="button" data-engine-action="${action}" ${data}>${label}</button>`;
// The server sends the draft phase (stored status plus clock expiry) and the team on the clock.
// Pick and control buttons are offered only in the phases where the server accepts them.
const DRAFT_LABEL={ACTIVE:'Active',STALLED:'Stalled',PAUSED:'Paused',COMPLETE:'Complete',AWAITING_AUTOPICK:'Clock expired'};
function draftHtml(d,c,phase=d?.status,owner){
 if(!d)return '<p>No shared draft started. Start one in a new league after participants join.</p>';
 if(owner===undefined){const round=Math.floor(d.picks.length/d.teams.length),seat=d.picks.length%d.teams.length;owner=d.teams[round%2?d.teams.length-1-seat:seat]}
 const teamCount=Math.max(1,d.teams.length);
 const pickItems=d.picks.map((p,i)=>{const rd=Math.floor(i/teamCount)+1,slot=(i%teamCount)+1;return `<li class="engine-draft-pick"><span class="pick-n">#${i+1}</span><div class="engine-draft-pick-copy"><strong>${esc(c.player(p.player))}</strong><small>${esc(c.label(p.owner))} · R${rd} P${slot}${p.automatic?' · Timeout auto-pick':''}</small></div></li>`;}).join('');
 const available=c.players.filter(p=>!d.picks.some(x=>x.player===p.id));
 const key=ctxKey(c),saved=draftSelections.get(key);
 let selectedPlayer='';
 if(saved){
  if(saved.pickCount===d.picks.length&&saved.owner===owner&&available.some(p=>p.id===saved.player))selectedPlayer=saved.player;
  else draftSelections.delete(key);
 }
 const pickForm=phase==='ACTIVE'&&owner===c.user.id?`<form data-engine-form="draft-pick" data-pick-count="${d.picks.length}" data-owner="${esc(owner)}"><input type="hidden" name="revision" value="${d.revision}"><label>Your pick<select name="player">${available.map(p=>`<option value="${esc(p.id)}"${p.id===selectedPlayer?' selected':''}>${esc(p.name)}</option>`).join('')}</select></label><button class="button primary">Draft player</button></form>`:'';
 const managerControls=c.league.manager&&d.status!=='COMPLETE'&&['ACTIVE','STALLED','PAUSED'].includes(d.status)?`<div class="engine-draft-actions">${button(d.status==='PAUSED'?'Resume':'Pause','draft-control',`data-response="${d.status==='PAUSED'?'resume':'pause'}" data-revision="${d.revision}"`)}${d.status==='PAUSED'&&d.picks.length?button('Undo last pick','draft-control',`data-response="undo" data-revision="${d.revision}"`):''}</div>`:'';
 return `<div class="engine-draft-layout"><section class="engine-draft-controls" aria-label="Draft status and controls"><div class="engine-draft-meta"><span class="op-badge">${esc(DRAFT_LABEL[phase]||phase)}</span><span>${d.picks.length}/${d.rounds*d.teams.length} picks</span><span>Deadline ${esc(time(d.deadline))}</span></div><p class="engine-draft-clock">${phase==='COMPLETE'?'Draft complete. Picks are saved to each roster.':phase==='STALLED'?'Draft stalled: no available players remain for automatic pick. The league manager can pause and undo or expand the catalog.':phase==='AWAITING_AUTOPICK'?`Time ran out for ${esc(c.label(owner))}. An automatic pick is being made from their queue.`:`On the clock: ${esc(c.label(owner))}`}</p>${pickForm}${managerControls}</section><section class="engine-draft-board" aria-label="Draft board"><div class="engine-draft-board-head"><h3>Draft board</h3><span class="count-badge">${d.picks.length} ${d.picks.length===1?'PICK':'PICKS'}</span></div>${d.picks.length?`<ol class="engine-draft-picks">${pickItems}</ol>`:'<p class="source-note">No picks made yet.</p>'}</section></div>`;
}
export async function enginePanel(league,user,players,members,section='all',formatConfig=null){
 const generation=++renderGeneration;stopDraft?.();
 const [draft,s,deadline,notifications,notes,reports]=await Promise.all([api(`/leagues/${league.id}/draft-state`),api(`/leagues/${league.id}/season`),api(`/leagues/${league.id}/waiver-deadline`),api('/notifications'),api('/board-notes'),league.manager?api(`/leagues/${league.id}/reports`):[]]);if(generation!==renderGeneration)return '';
 const ctx={league,user,players,notes,label:id=>members.find(m=>m.id===id)?.label||'Unknown team',player:id=>players.find(p=>p.id===id)?.name||id};
 contexts.set(league.id+':'+user.id,ctx);
 const rawCfg=formatConfig||league?.config||league?.format?.config||{};
 const parsedIr=Number(rawCfg.irSlots);
 const cfg={kicker:Boolean(rawCfg.kicker),defense:Boolean(rawCfg.defense),irSlots:Number.isInteger(parsedIr)?Math.max(0,Math.min(4,parsedIr)):0};
 const firstNote=players.length?notes.find(n=>n.player===players[0].id):null;
 const queueValue=draftQueueDrafts.has(ctxKey(ctx))?draftQueueDrafts.get(ctxKey(ctx)):draft.queue.join(', ');
 const sPhase=s?(s.phase||(s.archived?'ARCHIVED':s.playoffs===4?'PLAYOFFS_SEMIS':s.playoffs===2?'PLAYOFFS_FINAL':'REGULAR')):'NONE';
 const html=`<section id="native-engine" class="platform-card engine-focus-${section}" data-league="${esc(league.id)}" data-user="${esc(user.id)}"><h2>${section==='draft'?'Shared league draft':'League management'}</h2>${button('Refresh league tools','refresh')}${league.manager&&section==='all'?`<details data-engine-section="roster-format"><summary>Roster format: kicker, defense and reserve</summary><p>Configure only before ownership, claims, drafting, schedules or lineup activity. Existing leagues cannot be migrated through this control. IR counts toward the 16-player limit and requires audited weekly manager authorization.</p><form data-engine-form="roster-format"><label>Kicker starter<select name="kicker"><option value="false"${!cfg.kicker?' selected':''}>Disabled</option><option value="true"${cfg.kicker?' selected':''}>Enabled</option></select></label><label>Team defense starter<select name="defense"><option value="false"${!cfg.defense?' selected':''}>Disabled</option><option value="true"${cfg.defense?' selected':''}>Enabled</option></select></label><label>Reserve slots<input name="irSlots" type="number" min="0" max="4" value="${cfg.irSlots}" required></label><button class="button">Save pristine-league format</button></form><form data-engine-form="reserve-authorize"><h3>Authorize weekly reserve eligibility</h3><label>Week<input name="week" type="number" min="1" max="18" required></label><label>Player<select name="player">${players.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label>Audited reason<textarea name="reason" minlength="10" maxlength="500" required></textarea></label><p>Requires configured IR and a future weekly lock. This records manager permission; it does not verify an official injury.</p><button class="button">Authorize reserve placement</button></form></details>`:''}
 <details data-engine-section="draft" ${section==='draft'?'open':''}><summary>Shared snake draft</summary><p>Each member controls their team. Timeout picks use your queue, then player-ID order; they are not recommendations. Drafting freezes membership. New leagues only.</p><div id="native-draft-state" data-draft-key="${esc(`${draft.phase||''}|${draft.onClock||''}|${draft.draft?.status||''}|${draft.draft?.revision??''}|${draft.draft?.picks?.length??0}`)}">${draftHtml(draft.draft,ctx,draft.phase,draft.onClock)}</div>
 ${!draft.draft&&league.manager?`<form data-engine-form="draft-start"><label>Rounds<input name="rounds" type="number" min="1" max="16" value="1" required></label><label>Seconds per pick<input name="clock" type="number" min="10" max="600" value="90" required></label><button class="button">Start shared draft</button></form>`:''}
 <form data-engine-form="draft-queue"><label>Private queue (ordered player IDs, comma separated)<textarea name="players" maxlength="4000">${esc(queueValue)}</textarea></label><button class="button">Save queue</button></form></details>
 <details data-engine-section="season" ><summary>Schedule, scoring and standings</summary><p>Fixed PPR redraft. Stats must be explicitly imported by the league manager. Missing stat lines stay unavailable; projections never become actual scores.</p>
 ${s?`<p>${s.year} season · ${s.weeks} regular-season weeks · ${sPhase==='ARCHIVED'?'Archived':'Open'}</p>${s.champion?`<p>Champion: ${esc(ctx.label(s.champion))}</p>`:''}${s.recordBook.highestTeamScore?`<p>Record score: ${s.recordBook.highestTeamScore.points} · ${esc(ctx.label(s.recordBook.highestTeamScore.owner))} · Week ${s.recordBook.highestTeamScore.week}</p>`:''} <p>Tiebreak: record, points for, fewer points against, stable team ID. Playoff ties go to the higher regular-season seed.</p><div class="table-scroll"><table><thead><tr><th>Team</th><th>W–L–T</th><th>PF</th><th>PA</th></tr></thead><tbody>${s.standings.map(t=>`<tr><td>${esc(ctx.label(t.owner))}</td><td>${t.wins}–${t.losses}–${t.ties}</td><td>${t.pointsFor.toFixed(2)}</td><td>${t.pointsAgainst.toFixed(2)}</td></tr>`).join('')}</tbody></table></div><div class="table-scroll"><table><thead><tr><th>Week</th><th>Matchup</th><th>Scores</th><th>Stage</th></tr></thead><tbody>${s.schedule.map(g=>`<tr><td>${g.week}</td><td>${esc(ctx.label(g.home))} / ${esc(ctx.label(g.away))}</td><td>${g.homeScore??'Unavailable'} / ${g.awayScore??'Unavailable'}</td><td>${g.stage}</td></tr>`).join('')}</tbody></table></div>${button('Export season and source history','season-export')}<h3>Source history</h3>${s.history.map(i=>`<p>Week ${i.week} · ${esc(i.provider)} · ${esc(i.version)} · as of ${esc(i.as_of)} ${s.imports.some(a=>a.id===i.id)?' · Active':league.manager&&sPhase==='REGULAR'?button('Restore this version','stat-activate',`data-id="${i.id}"`):''}</p>`).join('')||'<p>No actual stat imports. Scores remain unavailable.</p>'}
 ${league.manager&&sPhase==='ARCHIVED'?`<form data-engine-form="season-rollover"><label>Next season year<input name="year" type="number" min="${s.year+1}" max="2100" value="${s.year+1}" required></label><p>Creates a new redraft league for the same members and preserves this archive. Choose the new league in the league selector afterward.</p><button class="button">Create next-season league</button></form>`:''}${league.manager&&sPhase!=='ARCHIVED'?`<form data-engine-form="stat-import"><h3>Import completed player stats</h3><p>Paste a JSON object with week, provider, version, asOf and rows. Every player needs all ten supported stats, including explicit zeroes. Provider attribution is recorded as supplied, not independently verified.</p><label>Stat batch JSON<textarea name="batch" rows="9" required placeholder='{"week":1,"provider":"Your authorized source","version":"v1","asOf":"ISO timestamp","rows":{"allen":{"passYards":0,"passTD":0,"interceptions":0,"rushYards":0,"rushTD":0,"receptions":0,"receiveYards":0,"receiveTD":0,"fumblesLost":0,"twoPoint":0}}}'></textarea></label><button class="button">Import stats and recalculate</button></form>${sPhase==='REGULAR'?`<form data-engine-form="playoffs"><label>Playoff teams<select name="teams"><option>2</option><option>4</option></select></label><button class="button">Seed playoffs from final standings</button></form>`:sPhase==='PLAYOFFS_SEMIS'?button('Create final from completed semifinals','playoff-advance'):''}${button('Archive completed season','season-archive')}`:''}`:league.manager?`<form data-engine-form="season-create"><label>Season year<input name="year" type="number" min="2020" max="2100" value="${new Date().getFullYear()}" required></label><label>Regular-season weeks<input name="weeks" type="number" min="1" max="16" value="14" required></label><p>Generating the schedule freezes membership. Odd team counts receive rotating byes.</p><button class="button">Generate persistent schedule</button></form>`:'<p>The manager has not generated a schedule.</p>'}</details>
 <details data-engine-section="waivers" ><summary>Waiver deadlines and contingent claims</summary><p>Next deadline: ${esc(time(deadline.deadline))}. Bids remain sealed until processing. Same-team priority resolves before alternatives; inter-team ties use bid, submission time, then claim ID.</p>${league.manager&&!deadline.deadline?`<form data-engine-form="waiver-deadline"><label>Deadline in your local timezone<input name="deadline" type="datetime-local" required></label><button class="button">Set immutable processing deadline</button></form>`:''}<form data-engine-form="claims"><label>Add player<select name="player">${players.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label>FAAB bid<input name="bid" type="number" min="0" max="10000" value="0" required></label><label>Priority (lower runs first)<input name="priority" type="number" min="0" max="1000" value="0" required></label><label>Contingent drop (player ID, optional)<input name="drop_player" maxlength="60"></label><p>Alternative claims can share one drop: after one succeeds, later claims requiring that same drop fail without spending budget.</p><button class="button">Submit contingent claim</button></form></details>
 ${league.manager?`<details data-engine-section="correction" ><summary>Commissioner roster correction</summary><form data-engine-form="roster-adjust"><label>Player<select name="player">${players.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label>Assign to<select name="owner"><option value="">Free agent</option>${members.map(m=>`<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select></label><label>Reason (recorded in the audit trail)<textarea name="reason" minlength="10" maxlength="500" required></textarea></label><p>Open lineups must be benched first. Frozen historical lineups remain unchanged.</p><button class="button">Apply audited correction</button></form></details>`:''}<details data-engine-section="notes" ><summary>Ranking tiers and notes</summary><form data-engine-form="board-note"><label>Player<select name="player">${players.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label>Tier<input name="tier" type="number" min="1" max="20" value="${firstNote?.tier??1}" required></label><label>Private note<textarea name="note" maxlength="2000">${esc(firstNote?.note||'')}</textarea></label><button class="button">Save tier and note</button></form>${notes.sort((a,b)=>a.tier-b.tier).map(n=>`<p>Tier ${n.tier} · ${esc(ctx.player(n.player))}<br>${esc(n.note)}</p>`).join('')}${button('Print workspace','print')}</details>
 <details><summary>Notifications (${notifications.items.filter(n=>!n.seen).length} unread)</summary><p>In-app only. Email, SMS and mobile push are not connected.</p>${button(notifications.enabled?'Disable new notifications':'Enable new notifications','notification-toggle',`data-enabled="${!notifications.enabled}"`)}${button('Mark all read','notifications-read')}${notifications.items.map(n=>`<p>${n.seen?'Read':'New'} · ${esc(n.kind)} · ${esc(time(n.created))}</p>`).join('')||'<p>No notifications.</p>'}</details>
 ${league.manager?`<details data-engine-section="reports" ><summary>Message reports</summary>${reports.map(r=>`<p>${esc(r.reason)} · ${r.status}<br>${esc(r.body)}${r.status==='OPEN'?button('Resolve report','report-resolve',`data-id="${r.id}"`):''}</p>`).join('')||'<p>No reports.</p>'}</details>`:''}
 </section>`;
 stopDraft=watchDraft({
  league:league.id,initial:draft,error,
  mounted:()=>active()===ctx&&document.querySelector('#native-draft-state'),
  read:()=>api(`/leagues/${league.id}/draft-state`),
  render(state){
   const root=document.querySelector('#native-draft-state');
   if(!root||active()!==ctx)return;
   if(state.draft)document.querySelector('#native-engine form[data-engine-form="draft-start"]')?.remove();
   const liveForm=root.querySelector('form[data-engine-form="draft-pick"]');const liveSelect=liveForm?.querySelector('select[name="player"]');if(liveForm&&liveSelect&&liveSelect.value)draftSelections.set(ctxKey(ctx),{pickCount:Number(liveForm.dataset.pickCount),owner:liveForm.dataset.owner||'',player:liveSelect.value});const draftKey=`${state.phase||''}|${state.onClock||''}|${state.draft?.status||''}|${state.draft?.revision??''}|${state.draft?.picks?.length??0}`;if(root.dataset.draftKey!==draftKey){root.innerHTML=draftHtml(state.draft,ctx,state.phase,state.onClock);root.dataset.draftKey=draftKey;}
  }
 });
 return html;
}
document.addEventListener('change',e=>{
 const noteForm=e.target.closest?.('form[data-engine-form="board-note"]');
 if(noteForm&&e.target.name==='player'){
  const ctx=active();if(!ctx)return;
  const saved=(ctx.notes||[]).find(n=>n.player===e.target.value);
  const tierEl=noteForm.querySelector('[name="tier"]'),noteEl=noteForm.querySelector('[name="note"]');
  if(tierEl)tierEl.value=String(saved?.tier??1);
  if(noteEl)noteEl.value=saved?.note||'';
  return;
 }
 const form=e.target.closest?.('form[data-engine-form="draft-pick"]');
 if(!form||e.target.name!=='player')return;
 const ctx=active();if(!ctx)return;
 draftSelections.set(ctxKey(ctx),{pickCount:Number(form.dataset.pickCount),owner:form.dataset.owner||'',player:e.target.value});
});
document.addEventListener('input',e=>{
 const form=e.target.closest?.('form[data-engine-form="draft-queue"]');
 if(!form||e.target.name!=='players')return;
 const ctx=active();if(!ctx)return;
 draftQueueDrafts.set(ctxKey(ctx),e.target.value);
});
document.addEventListener('submit',async e=>{
 const context=active(),action=e.target.dataset.engineForm;if(!action||!context)return;e.preventDefault();const form=e.target,submit=form.querySelector('button'),ctx=context;submit.disabled=true;
 try{let data=Object.fromEntries(new FormData(form));if(action==='roster-format')data={kicker:data.kicker==='true',defense:data.defense==='true',irSlots:Number(data.irSlots)};if(action==='reserve-authorize')data.week=Number(data.week);if(action==='stat-import')data=JSON.parse(data.batch);if(action==='draft-queue')data.players=data.players.split(',').map(p=>p.trim()).filter(Boolean);if(action==='draft-pick')data.revision=Number(data.revision);if(action==='waiver-deadline')data.deadline=new Date(data.deadline).toISOString();
  await api(action==='board-note'?'/board-notes':`/leagues/${ctx.league.id}/${action}`,data);
  if(action==='draft-pick')draftSelections.delete(ctxKey(ctx));
  if(action==='draft-queue')draftQueueDrafts.delete(ctxKey(ctx));
  document.dispatchEvent(new Event('gridiron:render'));
 }catch(e){error(e);}finally{if(submit.isConnected)submit.disabled=false;}
});
document.addEventListener('click',async e=>{
 const context=active(),target=e.target.closest('[data-engine-action]');if(!target||!context)return;const ctx=context,action=target.dataset.engineAction;
 try{
  if(action==='refresh'){document.dispatchEvent(new Event('gridiron:render'));return;}
  if(action==='notification-open'){document.dispatchEvent(new CustomEvent('gridiron:select-account-league',{detail:target.dataset.league}));return;}
  if(action==='season-export'){target.disabled=true;const data=await api(`/leagues/${ctx.league.id}/season-export`),url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),link=document.createElement('a');link.href=url;link.download=`playbook-season-${data.year}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;}
  if(action==='print'){window.print();return;}
  const data={id:target.dataset.id,action:target.dataset.response,revision:Number(target.dataset.revision)};
  let path=`/leagues/${ctx.league.id}/${action}`;
  if(['notification-toggle','notifications-read'].includes(action)){path='/notifications';if(action==='notification-toggle')data.enabled=target.dataset.enabled==='true';else data.seen=true;}
  if(action==='message-report'){
   const reason=await openPromptDialog({title:'Report message',message:'Your report is sent to the league manager for review.',label:'Reason for reporting',placeholder:'Describe why this message should be reviewed',confirmLabel:'Submit report',cancelLabel:'Cancel',required:true,maxLength:500});
   if(!reason)return;
   data.message=Number(target.dataset.id);data.reason=reason;
  }
  if(action==='block-member'){data.member=target.dataset.member;data.blocked=target.dataset.blocked==='true';}
  if(action==='season-archive'){
   const ok=await openConfirmDialog({title:'Archive completed season?',message:'Archiving freezes this season as a read-only archive and unlocks creating a next-season league.',confirmLabel:'Archive season',cancelLabel:'Cancel',danger:true});
   if(!ok)return;
  }else if(action==='stat-activate'){
   const ok=await openConfirmDialog({title:'Restore stat import version?',message:'This reactivates the selected stat import version and recalculates matchup scores and standings.',confirmLabel:'Restore version',cancelLabel:'Cancel'});
   if(!ok)return;
  }else if(action==='playoff-advance'){
   const ok=await openConfirmDialog({title:'Create championship final?',message:'This creates the championship matchup from the completed semifinal results.',confirmLabel:'Create final',cancelLabel:'Cancel'});
   if(!ok)return;
  }
  target.disabled=true;
  await api(path,data);document.dispatchEvent(new Event('gridiron:render'));
 }catch(e){error(e);}finally{if(target.isConnected)target.disabled=false;}
});
