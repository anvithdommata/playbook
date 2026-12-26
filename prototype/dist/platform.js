import {mountSample} from './sample-controller.js';
import {apiRequest,authSession,errorCode,isDevSwitchBusy,switchDevPreviewRole} from './api-client.js';
import {contentChanged} from './render-hooks.js';

import {accountSecurity} from './account-security.js';
import {leagueWorkspace} from './league-workspace.js';
import {players,navigate,state} from './app.js';
import {localPortraitUrl} from './player-card.js';
import {savedFantasyPage} from './saved-fantasy.js';
import {enginePanel} from './league-engine.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let me=null,devPreviewAuth=false,pendingDevFocusRole='',pendingSectionTarget='',pageEpoch=0,source='playbook',snapshot=null,selectedLeague='',draft=[],draftSlot=0;
try{selectedLeague=localStorage.getItem('pb-selected-league')||''}catch{}
try{draft=JSON.parse(localStorage.getItem('pb-mock-draft')||'[]')}catch{}
const api=(path,data)=>apiRequest(path,data);
const button=(text,action,extra='')=>`<button class="button" data-platform="${action}" ${extra}>${text}</button>`;
const heading=(title,desc)=>`<div class="platform-heading"><span>PLAYBOOK / ${me?.role||'VISITOR'}</span><h1>${title}</h1><p>${desc}</p></div>`;
const field=(label,name,type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" required ${extra}></label>`;
function banner(text){return `<div class="info-banner">${esc(text)}</div>`}
function account(){
 if(devPreviewAuth){
  const role=me?.role==='ADMIN'?'ADMIN':'USER';
  const isAdmin=role==='ADMIN';
  return heading('Account','Local development preview session — switch between Admin and User views without signing in.')
   +`<section class="platform-card op-dev-account" data-dev-account>`
   +`<div class="op-dev-account-head"><div><span class="op-role-badge">${esc(role)}</span><h2>${esc(me?.email||'user@local.playbook')}</h2><p>Active preview role: <strong>${isAdmin?'Admin view':'User view'}</strong></p></div></div>`
   +`<div class="op-dev-switch-block"><span class="op-dev-switch-label">Preview role</span><div class="op-role-switch" role="group" aria-label="Preview role"><button type="button" class="op-role-btn" data-platform-dev-role="ADMIN" aria-pressed="${isAdmin?'true':'false'}">Admin view</button><button type="button" class="op-role-btn" data-platform-dev-role="USER" aria-pressed="${!isAdmin?'true':'false'}">User view</button></div><p class="op-role-feedback" data-platform-dev-status role="status" aria-live="polite" hidden></p></div>`
   +`<p class="source-note">Local dev preview bypasses email sign-in, password, and authenticator flows for now. Switch views here or from the header account menu to test Admin and User access without reloading.</p>`
   +`<div class="op-dev-account-actions">${isAdmin?button('Open ADMIN console','admin'):''}${button('Your leagues','leagues')}</div>`
   +`</section>`;
 }
 return heading('Account','Email accounts, with league permissions separate from platform administration.')+(me?`<section class="platform-card"><h2>${esc(me.email)}</h2><p>Platform role: <strong>${me.role}</strong> · Verified account</p><p>League managers remain USER accounts. ADMIN access is enforced by the server.</p>${button('Sign out','logout')}${button('Sign out on all devices','logout-all')}${me.role==='ADMIN'?button('Open ADMIN console','admin'):''}${button('Your leagues','leagues')}</section>`:`<div class="platform-columns"><form data-platform-form="login" class="platform-card"><h2>Sign in</h2>${field('Email','email','email','autocomplete="email"')}${field('Password','password','password','autocomplete="current-password" minlength="8" maxlength="128"')}<label>Authenticator code (if enabled)<input name="code" inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code"></label><button class="button primary">Sign in</button></form><form data-platform-form="register" class="platform-card"><h2>Create an account</h2>${field('Email','email','email','autocomplete="email"')}${field('Password · at least 8 characters','password','password','autocomplete="new-password" minlength="8" maxlength="128"')}<p>After registering, request an email verification code below. When email delivery is unavailable, only local test accounts can be verified with the operator command. No ADMIN role is granted by registration.</p><button class="button primary">Create account</button></form></div>`)+banner('Email delivery and authenticator setup aren’t configured on this server yet, so new accounts are verified by the operator. See Account security below.');
}
async function baseLeagues(mode='leagues'){if(!me)return mode==='leagues'?account():heading(mode==='commish'?'Commish Tools':'Transactions','Account leagues')+banner('Sign in to select an account league. The top dropdown controls sample rosters only.')+button('Sign in','account');const rows=await api('/leagues');if(!selectedLeague||!rows.some(l=>l.id===selectedLeague))selectedLeague=rows[0]?.id||'';const l=rows.find(l=>l.id===selectedLeague);const claims=l?await api('/leagues/'+l.id+'/claims'):[];
 return heading(mode==='commish'?'Commish Tools':mode==='transactions'?'Transactions':'Leagues',mode==='commish'?'Manage invitations, waiver deadlines, shared drafts, seasons, and commissioner corrections.':mode==='transactions'?'Roster movement: adds, drops, trades and waiver acquisitions. FAAB claims are one acquisition method; roster and trade tools are below.':'Create or join a saved league, then open roster, trade, chat, draft, and season tools below.')+`<div class="platform-columns"><form data-platform-form="create-league" class="platform-card"><h2>Create a league</h2>${field('League name','name','text','maxlength="80" minlength="3"')}${field('FAAB budget','faab','number','value="100" min="0" max="10000"')}<button class="button primary">Create league</button></form><form data-platform-form="join-league" class="platform-card"><h2>Join a league</h2>${field('Invite code','code')}<button class="button">Join league</button></form></div><section class="platform-card"><h2>Account league</h2><p>Account leagues are separate from the sample rosters in the top navigation.</p>${rows.length?`<label>League<select id="platform-league">${rows.map(r=>`<option value="${r.id}" ${r.id===selectedLeague?'selected':''}>${esc(r.name)}${r.simulation?' · SANDBOX':''}</option>`).join('')}</select></label><p>${l.manager?'League manager':'Participant'} · PPR · FAAB remaining: <strong>${l.faab}</strong>${l.manager?` · Invite code: <code>${esc(l.code)}</code>`:''}</p><form data-platform-form="claim"><h3>Submit a FAAB claim</h3><label>Sample player<select name="player">${players.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>${field('Your bid','bid','number',`min="0" max="${l.faab}" value="0"`)}<button class="button primary">Submit sealed bid</button></form><p>Other participants’ pending bids are private. Awards respect a 16-player roster limit. Use the season tools below for scheduled deadlines and contingent drops. Current policy is season-long FAAB with no weekly budget reset.</p>${l.manager?button('Process pending claims now','resolve'):mode==='commish'?'<p>Only this league’s manager can process claims. Platform ADMIN status does not grant league ownership.</p>':''}<h3>Your waiver claims</h3><table><thead><tr><th>Player</th><th>Your bid</th><th>Status</th></tr></thead><tbody>${claims.map(c=>`<tr><td>${esc(players.find(p=>p.id===c.player)?.name||c.player)}</td><td>${c.bid}</td><td>${c.status}${c.status==='PENDING'?` <button class="button" data-workspace-action="claim-cancel" data-id="${c.id}">Cancel claim</button> <form data-workspace="claim-edit"><input type="hidden" name="id" value="${c.id}"><label>New bid<input name="bid" type="number" min="0" max="${l.faab}" value="${c.bid}" required></label><label>Claim priority<input name="priority" type="number" min="0" max="1000" value="${c.priority??0}" required></label><label>Contingent drop ID (optional)<input name="drop_player" value="${esc(c.drop_player||'')}" maxlength="60"></label><button class="button">Update claim</button></form>`:''}</td></tr>`).join('')}</tbody></table>`:'<p>No leagues yet. Create one above.</p>'}</section>`;
}
async function leagues(mode='leagues'){const html=await baseLeagues(mode);if(!me||!selectedLeague)return html;const rows=await api('/leagues'),l=rows.find(r=>r.id===selectedLeague);return html+(l?await leagueWorkspace(l,me,players,state.dataMode==='saved'?state.week:undefined):'');}
async function projections(){if(!me)return heading('Projections','Playbook model and Sleeper projections.')+banner('Sign in to view the saved projection board from the NFL Predictions project.')+button('Sign in / create account','account');snapshot=await api('/projections');const available=snapshot.players.filter(p=>p[source]!==null).sort((a,b)=>b[source]-a[source]);
 return heading('Projections',`Saved ${snapshot.season} Week ${snapshot.week} board · issued ${new Date(snapshot.issuedAt).toLocaleString()}`)+banner(snapshot.note)+`<section class="platform-card"><div class="platform-source"><label>Projection source<select id="projection-source"><option value="playbook" ${source==='playbook'?'selected':''}>Playbook model</option><option value="sleeper" ${source==='sleeper'?'selected':''}>Sleeper · saved scoring approximation</option></select></label>${button('Export this board as CSV','export-board')}${button('Save board as cheat sheet','save-sheet')}</div><p>${available.length} covered players · ${snapshot.status.replaceAll('_',' ')}. Missing projections are omitted, never replaced with invented values. The overview and lineup planner still use illustrative Week 8–10 sample leagues.</p><div class="table-scroll"><table><thead><tr><th>Player</th><th>Pos</th><th>Team</th><th>Selected source</th><th>Playbook</th><th>Sleeper approximation</th></tr></thead><tbody>${available.map(p=>`<tr><td>${esc(p.name)}</td><td>${esc(p.position)}</td><td>${esc(p.team)}</td><td>${p[source].toFixed(2)}</td><td>${p.playbook.toFixed(2)}</td><td>${p.sleeper===null?'Unavailable':p.sleeper.toFixed(2)}</td></tr>`).join('')}</tbody></table></div></section>`;
}
function draftPage(){const available=players.filter(p=>!draft.some(d=>d.id===p.id));const round=Math.floor(draft.length/6),slot=round%2===0?draft.length%6:5-draft.length%6;
 return heading('Draft','Local six-team snake mock draft · three rounds · 18-player sample pool.')+banner('Practice-only board. You make every team’s pick. For a shared draft with member picks, clocks, and queues, open Manage leagues / League season tools. Draft-pick trades are not available.')+`<div class="platform-columns"><section class="platform-card"><span>ROUND ${Math.min(3,round+1)} / PICK ${draft.length+1} / TEAM ${slot+1}</span><h2>${draft.length===18?'Draft complete':'On the board'}</h2><div class="mock-players">${available.map(p=>{const src=localPortraitUrl(p.id);return `<button class="mock-player" data-platform="pick" data-player="${p.id}">${src?`<img src="${src}" alt="">`:''}<span>${esc(p.name)}<small>${p.pos} · illustrative ${p.projection} PPR</small></span><b>＋</b></button>`;}).join('')}</div>${button('Reset mock draft','reset-draft')}</section><section class="platform-card"><h2>Draft board</h2>${draft.length?draft.map((p,i)=>`<div class="mock-pick"><span>${i+1}</span><strong>${esc(p.name)}</strong><small>Team ${p.slot+1}</small></div>`).join(''):'<p>Choose a player to make the first pick.</p>'}</section></div>`;
}
function diagTime(v){if(!v)return 'Not recorded';const d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleString():String(v);}
function renderAdminDiagnostics(live,readiness,inputs){
 const liveCard=(()=>{
  if(!live.ok)return `<article class="admin-diag-card is-unavailable" data-admin-panel="live-status"><div class="admin-diag-head"><h3>Live status</h3><span class="op-badge">Unavailable</span></div><p class="admin-diag-error" role="alert">${esc(live.error)}</p>${live.code?`<p class="admin-diag-code"><code>${esc(live.code)}</code>${live.status?` · HTTP ${live.status}`:''}</p>`:''}</article>`;
  const d=live.data||{};
  return `<article class="admin-diag-card" data-admin-panel="live-status"><div class="admin-diag-head"><h3>Live status</h3><span class="op-badge">${esc(d.status||'unverified')}</span></div><dl class="admin-diag-list"><div><dt>Primary fresh</dt><dd>${d.primaryFresh?'Yes':'No'}</dd></div><div><dt>Complete</dt><dd>${d.complete?'Yes':'No'}</dd></div><div><dt>Heartbeat</dt><dd>${esc(diagTime(d.heartbeatAt))}</dd></div><div><dt>Last collected</dt><dd>${esc(diagTime(d.collectedAt))}</dd></div></dl></article>`;
 })();
 const readinessCard=(()=>{
  if(!readiness.ok){
   const ctx=readiness.body||{};
   const slate=ctx.season&&ctx.week?`<p class="source-note">Season ${esc(ctx.season)} · Week ${esc(ctx.week)}${ctx.cutoff?` · cutoff ${esc(diagTime(ctx.cutoff))}`:''}</p>`:'';
   return `<article class="admin-diag-card is-unavailable" data-admin-panel="model-readiness"><div class="admin-diag-head"><h3>Model readiness</h3><span class="op-badge">Unavailable</span></div><p class="admin-diag-error" role="alert">${esc(readiness.error)}</p><p class="admin-diag-code"><code>${esc(readiness.code||'UNAVAILABLE')}</code>${readiness.status?` · HTTP ${readiness.status}`:''}</p>${slate}</article>`;
  }
  const d=readiness.data||{},rows=Array.isArray(d.players)?d.players:[];
  const readyCount=rows.filter(p=>p.modelReady).length;
  const blockers=new Map();
  for(const p of rows)for(const b of p.blockers||[])blockers.set(b,(blockers.get(b)||0)+1);
  const topBlockers=[...blockers.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([k,n])=>`${k} (${n})`).join(', ')||'None';
  return `<article class="admin-diag-card" data-admin-panel="model-readiness"><div class="admin-diag-head"><h3>Model readiness</h3><span class="op-badge">Snapshot</span></div><dl class="admin-diag-list"><div><dt>Slate</dt><dd>${esc(d.season??'—')} · Week ${esc(d.week??'—')}</dd></div><div><dt>Catalog rows</dt><dd>${esc(d.summary?.catalogRows??rows.length)}</dd></div><div><dt>Model ready</dt><dd>${readyCount}</dd></div><div><dt>Cutoff</dt><dd>${esc(diagTime(d.cutoff))}</dd></div><div><dt>Top blockers</dt><dd>${esc(topBlockers)}</dd></div></dl></article>`;
 })();
 const inputsCard=(()=>{
  if(!inputs.ok)return `<article class="admin-diag-card is-unavailable" data-admin-panel="prediction-inputs"><div class="admin-diag-head"><h3>Prediction inputs</h3><span class="op-badge">Unavailable</span></div><p class="admin-diag-error" role="alert">${esc(inputs.error)}</p>${inputs.code?`<p class="admin-diag-code"><code>${esc(inputs.code)}</code>${inputs.status?` · HTTP ${inputs.status}`:''}</p>`:''}</article>`;
  const d=inputs.data||{},sum=d.summary||{};
  return `<article class="admin-diag-card" data-admin-panel="prediction-inputs"><div class="admin-diag-head"><h3>Prediction inputs</h3><span class="op-badge">${esc(d.scoring||'sleeper:pts_ppr')}</span></div><dl class="admin-diag-list"><div><dt>Slate</dt><dd>${esc(d.season??'—')} · Week ${esc(d.week??'—')} · ${esc(d.seasonType||'REG')}</dd></div><div><dt>Catalog rows</dt><dd>${esc(sum.catalogRows??0)}</dd></div><div><dt>Reference ready</dt><dd>${esc(sum.referenceReady??0)}</dd></div><div><dt>Model ready</dt><dd>${esc(sum.modelReady??0)}</dd></div><div><dt>As of</dt><dd>${esc(diagTime(d.asOf))}</dd></div></dl>${d.catalogScope?`<p class="source-note">${esc(d.catalogScope)}</p>`:''}</article>`;
 })();
 return `<section class="platform-card" aria-label="System diagnostics"><h2>Diagnostics</h2><div class="admin-diagnostics-grid">${liveCard}${readinessCard}${inputsCard}</div></section>`;
}
async function admin(){if(!me||me.role!=='ADMIN')return heading('Admin','Restricted to the platform owner.')+banner('ADMIN access required. League managers do not have platform ADMIN access.');const diag=path=>api(path).then(data=>({ok:true,data}),err=>({ok:false,error:err?.message||'Diagnostic unavailable',code:errorCode(err),status:err?.status||0,body:err?.body||null}));const [data,liveStatus,modelReadiness,predictionInputs]=await Promise.all([api('/admin/overview'),diag('/admin/live-status'),diag('/admin/model-readiness'),diag('/admin/prediction-inputs')]);return heading('Admin','Model development and sandbox league testing, separate from participant accounts.')+`<div class="stats-grid"><div class="stat-card">Accounts<strong class="stat-value">${data.users}</strong></div><div class="stat-card">Leagues<strong class="stat-value">${data.leagues}</strong></div></div>`+renderAdminDiagnostics(liveStatus,modelReadiness,predictionInputs)+`<div class="platform-columns"><form data-platform-form="model-config" class="platform-card"><h2>Stage a model change</h2>${field('Version','version','text','maxlength="60"')}<label>Change notes<textarea name="notes" maxlength="2000" required></textarea></label><p>Saves a versioned draft with an audit entry. Does not train, replace, or publish the NFL model.</p><button class="button primary">Save configuration draft</button></form><form data-platform-form="simulate" class="platform-card"><h2>Create sandbox league</h2>${field('Teams','teams','number','value="12" min="2" max="12"')}<p>Creates an isolated sandbox league record. Bot participants, season simulation and load generation are separate milestones.</p><button class="button">Create sandbox</button></form></div><form data-platform-form="catalog-import" class="platform-card"><h2>Import authorized player catalog</h2><p>Append QB/RB/WR/TE players using JSON with provider, version, asOf and players (id, name, position, team). Keep canonical IDs stable. Imported catalog data is not a projection or a verified live feed.</p><label>Catalog JSON<textarea name="batch" required></textarea></label><button class="button">Import catalog</button></form><section class="platform-card"><h2>Audit trail</h2>${data.audit.map(a=>`<p><code>${esc(a.action)}</code> · ${new Date(a.created).toLocaleString()}<br><small>${esc(a.detail)}</small></p>`).join('')||'<p>No changes recorded.</p>'}</section>`}
async function renderPlatform(prefetchedSession=null){
 const page=location.hash.slice(1),root=document.querySelector('#platform-page'),epoch=++pageEpoch;if(root)root.setAttribute('aria-busy','true');
 try{
  if(root&&mountSample(root,page)){root.setAttribute('aria-busy','false');return;}
  const session=prefetchedSession&&typeof prefetchedSession==='object'&&'devPreviewAuth'in prefetchedSession?prefetchedSession:await authSession();
  if(epoch!==pageEpoch)return;
  const nextMe=session.user,nextDevPreview=session.devPreviewAuth;
  const rows=nextMe?await api('/leagues'):[];
  if(epoch!==pageEpoch)return;
  me=nextMe;devPreviewAuth=nextDevPreview;
  if(!rows.some(l=>l.id===selectedLeague))selectedLeague=rows[0]?.id||'';
  try{localStorage.setItem('pb-selected-league',selectedLeague)}catch{}
  const league=rows.find(l=>l.id===selectedLeague),picker=document.querySelector('#saved-league-select');
  if(picker)picker.innerHTML=rows.length?rows.map(l=>`<option value="${esc(l.id)}" ${l.id===selectedLeague?'selected':''}>${esc(l.name)}</option>`).join(''):'<option value="">'+(me?'Create or join a league':'Sign in to select a league')+'</option>';
  state.savedLeagueName=league?.name||'Saved leagues';if(state.dataMode==='saved'){document.querySelector('#league-current').textContent=state.savedLeagueName;contentChanged()}
  const adminLink=document.querySelector('#admin-link');if(adminLink)adminLink.hidden=me?.role!=='ADMIN';
  if(!root||epoch!==pageEpoch||!root.isConnected)return;
  const fantasy=['overview','team','players','matchup','standings','transactions'].includes(page);
  let html;
  if(fantasy&&state.dataMode==='saved')html=!me?heading('Your fantasy workspace','Sign in to manage your saved roster, find players and view other teams.')+'<section class="platform-card"><h2>Open your saved league</h2><p>Your roster and league actions are connected to your account. Use Sample demo in the workspace menu for fictional data.</p>'+button('Sign in / create account','account')+'</section>':!league?heading('Choose your league','Create or join a league to save lineups, claim players and trade.')+button('Open leagues','leagues'):await savedFantasyPage(page,league,me,players,state.week);
  else if(['draft','commish'].includes(page)&&state.dataMode==='saved'){
   if(!me)html=heading(page==='draft'?'Draft room':'League settings','Sign in to open your saved league tools.')+button('Sign in','account');
   else if(!league)html=heading('No saved league','Create or join a league first.')+button('Open leagues','leagues');
   else {const d=await api(`/leagues/${league.id}/workspace?week=${state.week}`),catalog=await api('/catalog'),ps=[...players,...catalog.players.filter(p=>!players.some(x=>x.id===p.id)).map(p=>({...p,pos:p.position}))];html=heading(page==='draft'?'Draft room':'League settings',esc(league.name)+' | Saved league')+await enginePanel(league,me,ps,d.members,page==='draft'?'draft':'all',d.config);}
  }else html=page==='lab'?await projections():['leagues','transactions','commish'].includes(page)?await leagues(page):page==='draft'?draftPage():page==='admin'?await admin():account();
  if(page==='account'&&!devPreviewAuth)html+=await accountSecurity(me,{devPreviewAuth});
  if(epoch!==pageEpoch||!root.isConnected)return;root.innerHTML=html;
  const footer=document.querySelector('#source-footer');if(footer)footer.textContent=fantasy&&state.dataMode==='saved'||['leagues','commish'].includes(page)?'Saved league | final NFL statistics after each week | no live game feed':page==='account'?'Account and security settings':page==='admin'?'Platform administration':page==='lab'?'Saved projection snapshots | not a live feed':page==='draft'?'Saved league draft | server-authoritative picks':footer.textContent;
  root.insertAdjacentHTML('afterbegin','<p id="platform-message" role="status"></p>');document.dispatchEvent(new Event('gridiron:platform-mounted'));
  if(pendingSectionTarget){
   const targetId=pendingSectionTarget;
   pendingSectionTarget='';
   const targetEl=document.getElementById(targetId);
   if(targetEl){
    requestAnimationFrame(()=>{
     const el=document.getElementById(targetId);
     if(!el)return;
     el.scrollIntoView({block:'start',behavior:'auto'});
     if(typeof el.focus==='function')el.focus({preventScroll:true});
    });
   }
  }
 }catch(e){if(root&&epoch===pageEpoch){root.innerHTML=heading(page==='lab'?'Projections':'Workspace unavailable','This page could not load its data.')+banner(e.message)+button('Try again','retry');contentChanged();const footer=document.querySelector('#source-footer');if(footer)footer.textContent='Saved account workspace | data unavailable';}}
 finally{if(root&&epoch===pageEpoch)root.setAttribute('aria-busy','false');}
}
function message(text){const el=document.querySelector('#platform-message');if(el)el.textContent=text}
document.addEventListener('gridiron:render',()=>renderPlatform());
document.addEventListener('change',e=>{if(e.target.id==='projection-source'){source=e.target.value;renderPlatform()}if(['platform-league','saved-league-select'].includes(e.target.id)){selectedLeague=e.target.value;renderPlatform()}});
document.addEventListener('submit',async e=>{const type=e.target.dataset.platformForm;if(!type)return;e.preventDefault();const b=Object.fromEntries(new FormData(e.target)),submit=e.target.querySelector('button');submit.disabled=true;try{let result;if(type==='catalog-import'){await api('/admin/catalog',JSON.parse(b.batch));await renderPlatform();message('Catalog imported with source metadata. No forecasts were changed.')}else if(type==='login'){await api('/auth/login',b);await renderPlatform()}else if(type==='register'){result=await api('/auth/register',b);e.target.reset();message(result.message)}else if(type==='create-league'){result=await api('/leagues',b);selectedLeague=result.id;await renderPlatform()}else if(type==='join-league'){result=await api('/leagues/join',b);selectedLeague=result.id;await renderPlatform()}else if(type==='claim'){await api('/leagues/'+selectedLeague+'/claims',b);await renderPlatform();message('Claim submitted. Your bid is private until processing.')}else if(type==='model-config'){await api('/admin/model-config',b);await renderPlatform();message('Draft saved. Model not trained or published.')}else if(type==='simulate'){result=await api('/admin/simulate',b);await renderPlatform();message(result.status)}}catch(error){message(error.message)}finally{if(submit.isConnected)submit.disabled=false}});
document.addEventListener('click',async e=>{
 const devRoleBtn=e.target.closest('[data-platform-dev-role]');
 if(devRoleBtn){
  const targetRole=devRoleBtn.dataset.platformDevRole;
  if(isDevSwitchBusy()||me?.role===targetRole)return;
  const card=devRoleBtn.closest('[data-dev-account]');
  const btns=card?[...card.querySelectorAll('[data-platform-dev-role]')]:[];
  const status=card?.querySelector('[data-platform-dev-status]');
  btns.forEach(b=>{b.disabled=true});
  if(status){status.hidden=false;status.classList.remove('is-error');status.setAttribute('role','status');status.textContent='Switching view…'}
  pendingDevFocusRole=targetRole;
  try{
   await switchDevPreviewRole(targetRole,{source:'account-page'});
  }catch(error){
   pendingDevFocusRole='';
   btns.forEach(b=>{b.disabled=false});
   if(status){status.hidden=false;status.classList.add('is-error');status.setAttribute('role','alert');status.textContent=error?.message||'Could not switch preview role.'}
   if(devRoleBtn.isConnected)devRoleBtn.focus();
  }
  return;
 }
 const el=e.target.closest('[data-platform]');if(!el)return;const action=el.dataset.platform;try{
 if(action==='retry')renderPlatform();
 else if(['account','leagues','admin'].includes(action))navigate(action);
 else if(action==='logout'){await api('/auth/logout',{});await renderPlatform()}
 else if(action==='logout-all'){await api('/auth/logout-all',{});await renderPlatform()}
 else if(action==='resolve'){const r=await api('/leagues/'+selectedLeague+'/resolve',{});await renderPlatform();message(`${r.won} claims awarded; budgets updated atomically.`)}
 else if(action==='pick'){if(draft.length>=18||draft.some(d=>d.id===el.dataset.player))return;const p=players.find(p=>p.id===el.dataset.player),round=Math.floor(draft.length/6);draftSlot=round%2===0?draft.length%6:5-draft.length%6;draft.push({...p,slot:draftSlot});localStorage.setItem('pb-mock-draft',JSON.stringify(draft));await renderPlatform()}
 else if(action==='reset-draft'){draft=[];localStorage.removeItem('pb-mock-draft');await renderPlatform()}
 else if(action==='save-sheet'){const rows=snapshot.players.filter(p=>p[source]!==null).sort((a,b)=>b[source]-a[source]);await api('/sheets',{name:`${source}-${snapshot.season}-week${snapshot.week}`,players:rows.map(p=>p.id)});message('Cheat sheet saved to your account.')}
 else if(action==='export-board'){const quote=s=>'"'+String(s??'').replaceAll('"','""')+'"';const rows=snapshot.players.filter(p=>p[source]!==null).sort((a,b)=>b[source]-a[source]);const csv='player_id,name,position,season,week,source,points\n'+rows.map(p=>[p.id,p.name,p.position,snapshot.season,snapshot.week,source,p[source]].map(quote).join(',')).join('\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));const a=document.createElement('a');a.href=url;a.download=`playbook-${source}-${snapshot.season}-week${snapshot.week}.csv`;a.click();URL.revokeObjectURL(url)}
 }catch(error){message(error.message)}});
renderPlatform();

document.addEventListener('playbook:auth-change',async e=>{
 const focusRole=pendingDevFocusRole;
 pendingDevFocusRole='';
 await renderPlatform(e.detail?.session||null);
 if(focusRole)document.querySelector(`[data-platform-dev-role="${CSS.escape(focusRole)}"]`)?.focus();
});
document.addEventListener('click',e=>{const navTarget=e.target.closest?.('[data-nav-target]');if(navTarget)pendingSectionTarget=navTarget.dataset.navTarget||'';},true);
document.addEventListener('playbook:leagues-updated',e=>{
 if(e.detail?.id){selectedLeague=e.detail.id;try{localStorage.setItem('pb-selected-league',selectedLeague)}catch{}}
 renderPlatform();
});
document.addEventListener('gridiron:select-account-league',e=>{
 selectedLeague=e.detail;
 try{localStorage.setItem('pb-selected-league',selectedLeague)}catch{}
 if(state.page==='leagues'&&document.querySelector('#platform-page')){
  if(location.hash!=='#leagues')location.hash='leagues';
  renderPlatform();
 }else{
  navigate('leagues');
 }
});
