// Account → "Your AI model": local CLI providers (Claude Code, Codex CLI, Antigravity)
// and optional dev-only LangChain Gemini backup when available on the server.
import {machine} from './state-machine.js';
import {afterRender,contentChanged} from './render-hooks.js';
import {apiRequest,currentUser,errorCode} from './api-client.js';
import {CONNECT_AI_LOCAL_BODY,CONNECT_AI_HOSTED_BODY,cliStatusMeta,cliHintText,effortLabel,statusFromProviders,captureFocusSelector,restoreFocusSelector,providerMutationSeq,providerAuthEpoch,noteProviderAuthChange,afterProviderQueue,enqueueProviderMutation,emitProviderChange,isProviderUnavailableError,unavailableProviderReason} from './assistant-ui.js';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ID='assistant-model-panel';
// idle ─load─▶ loading ─▶ ready | signed-out | failed; ready ─save/refresh─▶ saving|refreshing ─▶ ready | signed-out.
const panel=machine('idle',{
 idle:{load:'loading',sync:'ready',reset:'idle'},
 loading:{load:'loading',ok:'ready',out:'signed-out',fail:'failed',sync:'ready',reset:'idle'},
 ready:{save:'saving',refresh:'refreshing',load:'loading',sync:'ready',reset:'idle'},
 saving:{ok:'ready',out:'signed-out',sync:'ready',reset:'idle'},
 refreshing:{ok:'ready',out:'signed-out',sync:'ready',reset:'idle'},
 'signed-out':{load:'loading',sync:'ready',reset:'idle'},
 failed:{load:'loading',sync:'ready',reset:'idle'},
},()=>paint());

let providersData=null,statusData=null,message='',tone='',reloadFailed=false,loadSeq=0,appliedSeq=0,activeMutationSeq=0,pendingSync=null,pendingPanelFocus='';
const cliDrafts=new Map();
let pairing=null;

function computers(devices,busy){
 if(!devices)return '';
 const disabled=busy?'disabled':'';
 const show=pairing&&pairing.expires>Date.now()&&!devices.some(d=>!pairing.known.has(d.id));
 return `<section class="am-section" aria-label="Your computers">
  <div class="am-section-head"><div><h3>Your computers</h3><p class="am-lede">Keep the helper running on your own computer. Re-check CLIs after connecting.</p></div>
   <button type="button" class="button small" id="am-pair" ${disabled}>Connect a computer</button></div>
  <div class="am-cli-list">
  ${show?`<div class="am-cli-card" role="status" style="overflow-wrap:anywhere">
   <p>In the Playbook prototype folder, run</p>
   <code>node helper/playbook-helper.mjs ${esc(location.origin)}</code>
   <p>Enter <strong>${esc(pairing.code)}</strong> when prompted. This code expires at ${esc(new Date(pairing.expires).toLocaleTimeString())}. Keep it private.</p>
  </div>`:''}
  ${devices.map(d=>`<div class="am-backup-row">
   <div><strong>Computer ${esc(d.id.slice(0,6))}</strong><p class="am-cli-detail">${d.connected?'Connected':'Disconnected'} &middot; Paired ${esc(new Date(d.created).toLocaleString())}</p></div>
   <button type="button" class="button small" data-am-remove="${esc(d.id)}" aria-label="Remove computer ${esc(d.id.slice(0,6))}" ${disabled}>Remove</button>
  </div>`).join('')}
  </div>
 </section>`;
}

const n=v=>Number(v||0).toLocaleString();
function meter(label,w){
 if(!w||w.used===undefined)return '';
 const pct=w.limit?Math.min(100,Math.round(w.used/w.limit*100)):0;
 return `<div class="am-meter"><div class="am-meter-top"><span>${esc(label)}</span><span>${n(w.remaining)} of ${n(w.limit)} left</span></div><div class="am-bar" role="progressbar" aria-label="${esc(label)} used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div></div>`;
}

function syncDrafts(data){
 if(!data||!Array.isArray(data.cliProviders))return;
 const active=data.active||{};
 for(const cli of data.cliProviders){
  const models=Array.isArray(cli.models)?cli.models:[];
  const efforts=Array.isArray(cli.efforts)&&cli.efforts.length?cli.efforts:['low','medium','high'];
  const isAct=active.mode==='cli'&&active.provider===cli.id;
  const existing=cliDrafts.get(cli.id);
  const model=isAct?(active.model??models[0]?.id??''):(existing&&models.some(m=>m.id===existing.model)?existing.model:(models[0]?.id??''));
  const effort=isAct?(active.effort||efforts[0]):(existing&&efforts.includes(existing.effort)?existing.effort:efforts[0]);
  cliDrafts.set(cli.id,{model,effort});
 }
}

function activeBadge(data){
 const active=data?.active||{};
 const lc=data?.langchain||{};
 const lcAvailable=lc.available!==false;
 if(active.mode==='cli'){
  const cli=(data.cliProviders||[]).find(p=>p.id===active.provider);
  const meta=cli?cliStatusMeta(cli):{dot:'is-mut'};
  const rawModel=active.model??cli?.models?.[0]?.id??'';
  const modelEntry=cli?.models?.find(m=>m.id===rawModel);
  const modelName=modelEntry?.label||(rawModel||'Default model');
  const eff=active.effort?` · ${effortLabel(active.effort)} effort`:'';
  return `<span class="am-active-pill"><span class="am-dot ${meta.dot}" aria-hidden="true"></span><span>Active: ${esc(cli?.label||active.provider||'Local CLI')} · ${esc(modelName)}${esc(eff)}</span></span>`;
 }
 if(active.mode==='langchain'&&lcAvailable){
  return `<span class="am-active-pill"><span class="am-dot ${lc.configured?'is-ready':'is-mut'}" aria-hidden="true"></span><span>Active: LangChain backup${lc.model?` · ${esc(lc.model)}`:''}</span></span>`;
 }
 return '<span class="am-active-pill"><span class="am-dot is-mut" aria-hidden="true"></span><span>No AI connected</span></span>';
}

export function renderAccountModelPanel({phase='idle',data=null,status=null,drafts=cliDrafts,note='',noteTone='',retryReload=false}={}){
 const headBase='<div class="am-head"><div><span class="eyebrow">Assistant</span><h2>Your AI model</h2></div>';
 if(phase==='idle'||phase==='loading'){
  return `${headBase}</div><div class="am-loading" role="status"><span class="pb-shimmer-text">Loading AI providers…</span></div>`;
 }
 if(phase==='signed-out'){
  return `${headBase}</div><p class="source-note">Sign in to connect Claude Code, Codex or Antigravity and manage your assistant settings.</p>`;
 }
 if(phase==='failed'||!data){
  return `${headBase}</div><p class="${noteTone==='is-error'?'am-note is-error':'source-note'}"${noteTone==='is-error'?' role="alert"':''}>${esc(note||'Model settings are unavailable right now.')}</p><button type="button" class="button small" data-am-reload>Retry</button>`;
 }
 const busy=phase==='saving'||phase==='refreshing';
 const refreshing=phase==='refreshing';
 const active=data.active||{mode:'none'};
 const cliList=data.localCliEnabled&&Array.isArray(data.cliProviders)?data.cliProviders:[];
 const lc=data.langchain||{available:false,configured:false,model:'gemini-3.1-flash-lite',thinking:'low'};
 const lcAvailable=lc.available!==false;
 const mode=active.mode==='cli'?'cli':(active.mode==='langchain'&&lcAvailable)?'langchain':'none';

 const feedback=refreshing?'<p class="am-note" role="status"><span class="pb-shimmer-text">Re-checking local CLIs…</span></p>'
  :phase==='saving'?'<p class="am-note" role="status"><span class="pb-shimmer-text">Saving model preference…</span></p>'
  :note?`<p class="am-note ${noteTone}" role="${noteTone==='is-error'?'alert':'status'}">${esc(note)}</p>${retryReload?'<div class="am-actions"><button type="button" class="button small" data-am-reload>Retry</button></div>':''}`
  :'';

 let connectSection='';
 if(mode==='none'&&!data.devices){
  const hasUsableCli=cliList.some(c=>c.usable);
  if(data.localCliEnabled&&!hasUsableCli){
   connectSection=`<section class="am-section am-connect-card" aria-label="Connect your AI" data-am-connect="local">
    <div class="am-section-head">
     <div><h3>Connect your AI</h3><p class="am-lede">${esc(CONNECT_AI_LOCAL_BODY)}</p></div>
     <button type="button" class="button small" data-am-refresh ${busy?'disabled':''}>${refreshing?'Checking…':'Re-check CLIs'}</button>
    </div>
   </section>`;
  }else if(!data.localCliEnabled){
   connectSection=`<section class="am-section am-connect-card" aria-label="Connect your AI" data-am-connect="hosted">
    <div class="am-section-head">
     <div><h3>Connect your AI</h3><p class="am-lede">${esc(CONNECT_AI_HOSTED_BODY)}</p></div>
    </div>
   </section>`;
  }
 }

 let cliSection='';
 if(data.localCliEnabled){
  const cards=cliList.map(cli=>{
   const meta=cliStatusMeta(cli);
   const hint=cliHintText(cli);
   const isAct=mode==='cli'&&active.provider===cli.id;
   const models=Array.isArray(cli.models)?cli.models.slice():[];
   const efforts=Array.isArray(cli.efforts)&&cli.efforts.length?cli.efforts:['low','medium','high'];
   const d=drafts?.get?.(cli.id)||{model:isAct?(active.model??models[0]?.id??''):(models[0]?.id??''),effort:isAct?(active.effort||efforts[0]):efforts[0]};
   if(!models.some(m=>m.id===d.model))models.push({id:d.model,label:d.model||'Default model'});
   const exactActive=isAct&&(active.model??'')===(d.model??'')&&(active.effort||efforts[0])===d.effort;
   const btnText=exactActive?'Active':isAct?'Update':'Use';
   const btnClass=`button small am-cli-use${exactActive||isAct?' primary':''}`;
   const btnDisabled=busy||!cli.usable||exactActive;
   const detailHtml=cli.usable
    ?(hint?`<p class="am-cli-detail">${esc(hint)}</p>`:'')
    :`<p class="am-cli-hint" role="note"><span class="am-dot ${meta.dot}" aria-hidden="true"></span><code>${esc(hint)}</code></p>`;
   return `<article class="am-cli-card${isAct?' is-active':''}${!cli.usable?' is-unusable':''}" data-am-cli-card="${esc(cli.id)}">
    <div class="am-cli-top">
     <div class="am-cli-title">
      <strong>${esc(cli.label)}</strong>
      ${cli.version?`<span class="am-cli-ver">v${esc(cli.version)}</span>`:''}
     </div>
     <span class="am-status-badge"><span class="am-dot ${meta.dot}" aria-hidden="true"></span><span>${esc(meta.label)}</span></span>
    </div>
    ${detailHtml}
    <div class="am-cli-controls">
     <label><span>Model</span><select data-am-cli-model="${esc(cli.id)}" ${busy||!cli.usable?'disabled':''}>${models.map(m=>`<option value="${esc(m.id)}" ${m.id===d.model?'selected':''}>${esc(m.label||m.id||'Default model')}</option>`).join('')}</select></label>
     <label><span>Effort</span><select data-am-cli-effort="${esc(cli.id)}" ${busy||!cli.usable?'disabled':''}>${efforts.map(e=>`<option value="${esc(e)}" ${e===d.effort?'selected':''}>${esc(effortLabel(e))}</option>`).join('')}</select></label>
     <button type="button" class="${btnClass}" data-am-cli-use="${esc(cli.id)}" aria-pressed="${exactActive?'true':'false'}" ${btnDisabled?'disabled':''}>${esc(btnText)}</button>
    </div>
   </article>`;
  }).join('');
  cliSection=`<section class="am-section" aria-label="Local CLI providers">
   <div class="am-section-head">
    <div><h3>Local CLI providers</h3><p class="am-lede">Use the Claude, Codex or Antigravity plan signed in on this computer. Playbook token limits don’t apply.</p></div>
    ${connectSection?'':`<button type="button" class="button small" data-am-refresh ${busy?'disabled':''}>${refreshing?'Checking…':'Re-check CLIs'}</button>`}
   </div>
   <div class="am-cli-list">${cards||'<p class="source-note">No local CLI providers reported by this server.</p>'}</div>
  </section>`;
 }

 let lcSection='';
 if(lcAvailable){
  const lcActive=mode==='langchain';
  const lcUsable=Boolean(lc.configured);
  const allowance=lcActive&&status?.tokens?`<div class="am-allowance"><p>Playbook’s shared model gives each person 1/${esc(status.tokens.share)} of the owner’s budget.</p>${meter('This 5 hours',status.tokens.fiveHour)}${meter('This week',status.tokens.week)}</div>`:'';
  lcSection=`<section class="am-section" aria-label="LangChain Gemini API backup">
   <div class="am-section-head"><div><h3>LangChain (Gemini API backup)</h3></div></div>
   <div class="am-backup-row${lcActive?' is-active':''}${!lcUsable?' is-unusable':''}">
    <div>
     <div class="am-cli-title">
      <strong>${esc(lc.model||'gemini-3.1-flash-lite')}</strong>
      <span class="am-status-badge"><span class="am-dot ${lcUsable?'is-ready':'is-mut'}" aria-hidden="true"></span><span>${lcUsable?'Configured':'Not configured'}</span></span>
     </div>
     <p class="am-cli-detail">Server-hosted Gemini API backup · thinking: ${esc(lc.thinking||'low')}</p>
     ${lcUsable?'':'<p class="am-cli-hint" role="note"><span class="am-dot is-mut" aria-hidden="true"></span><span>Not configured on this server</span></p>'}
    </div>
    <button type="button" class="button small${lcActive?' primary':''}" data-am-use-langchain aria-pressed="${lcActive?'true':'false'}" ${busy||lcActive||!lcUsable?'disabled':''}>${lcActive?'Active':'Use LangChain backup'}</button>
   </div>
   ${allowance}
  </section>`;
 }

 return `${headBase}${activeBadge(data)}</div>${feedback}${computers(data.devices,busy)}${connectSection}${cliSection}${lcSection}`;
}

function paint(){
 if(typeof document==='undefined')return;
 const el=document.getElementById(ID);if(!el)return;
 const next=renderAccountModelPanel({phase:panel.state,data:providersData,status:statusData,drafts:cliDrafts,note:message,noteTone:tone,retryReload:reloadFailed});
 if(el.dataset.html!==next){
  const curFocus=captureFocusSelector(el);
  if(curFocus)pendingPanelFocus=curFocus;
  const busy=panel.is('saving','refreshing','loading');
  const focusHereOrLost=Boolean(curFocus)||!document.activeElement||document.activeElement===document.body||document.activeElement===document.documentElement;
  el.innerHTML=next;el.dataset.html=next;contentChanged();
  if(pendingPanelFocus&&focusHereOrLost){
   if(restoreFocusSelector(el,pendingPanelFocus)||!busy)pendingPanelFocus='';
  }else if(!busy){
   pendingPanelFocus='';
  }
 }
}

function broadcast(providers,seq=providerMutationSeq(),status=statusData){
 emitProviderChange(providers,'account',seq,status);
}

async function fetchData(knownUser){
 const user=knownUser!==undefined?knownUser:await currentUser();
 if(!user)return null;
 const [providers,st]=await Promise.all([
  apiRequest('/assistant/providers'),
  apiRequest('/assistant/status').catch(()=>null),
 ]);
 return {providers,status:statusFromProviders(providers,st)};
}

function setSignedOut(){
 pairing=null;
 providersData=null;statusData=null;message='';tone='';reloadFailed=false;
 panel.send('out');
}

async function load(knownUser){
 if(activeMutationSeq||!panel.send('load'))return;
 const myLoad=++loadSeq;
 const startMutSeq=providerMutationSeq();
 const startAuth=providerAuthEpoch();
 const notifyAfterLoad=reloadFailed;
 message='';tone='';reloadFailed=false;
 try{
  const fetched=await fetchData(knownUser);
  if(myLoad!==loadSeq||startMutSeq!==providerMutationSeq()||startAuth!==providerAuthEpoch()||activeMutationSeq)return;
  if(!fetched){setSignedOut();return}
  providersData=fetched.providers;
  statusData=fetched.status;
  syncDrafts(providersData);
  if(notifyAfterLoad)broadcast(providersData,providerMutationSeq());
  panel.send('ok');
 }catch(e){
  if(myLoad!==loadSeq||startMutSeq!==providerMutationSeq()||startAuth!==providerAuthEpoch()||activeMutationSeq)return;
  if(errorCode(e)==='AUTH_REQUIRED'){setSignedOut();return}
  message=e.message;tone='is-error';panel.send('fail');
 }
}

async function act(fn,okMessage,{transition='save',reFetch=false}={}){
 if(activeMutationSeq||!panel.send(transition))return;
 ++loadSeq;
 const startAuth=providerAuthEpoch();
 message='';tone='';reloadFailed=false;
 const {seq,promise}=enqueueProviderMutation(async mySeq=>{
  if(startAuth!==providerAuthEpoch()){
   if(activeMutationSeq===mySeq)activeMutationSeq=0;
   return;
  }
  try{
   const result=await fn();
   if(startAuth!==providerAuthEpoch()){
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    return;
   }
   if(result&&typeof result==='object'&&'active'in result&&Array.isArray(result.cliProviders)){
    if(mySeq<appliedSeq){
     if(activeMutationSeq===mySeq){activeMutationSeq=0;panel.send('ok')}
     return;
    }
    let nextStatus=statusFromProviders(result,statusData);
    if(nextStatus?.mode==='langchain'&&!nextStatus.tokens){
     const freshSt=await apiRequest('/assistant/status').catch(()=>null);
     if(startAuth!==providerAuthEpoch()){
      if(activeMutationSeq===mySeq)activeMutationSeq=0;
      return;
     }
     if(freshSt)nextStatus=statusFromProviders(result,freshSt);
    }
    appliedSeq=mySeq;
    pendingSync=null;
    providersData=result;
    statusData=nextStatus;
    syncDrafts(providersData);
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    message=okMessage;tone='is-ok';
    panel.send('ok');
    broadcast(providersData,mySeq);
   }else{
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    message=okMessage;tone='is-ok';
    panel.send('ok');
   }
  }catch(e){
   if(startAuth!==providerAuthEpoch()){
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    return;
   }
   if(errorCode(e)==='AUTH_REQUIRED'){
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    pendingSync=null;setSignedOut();return;
   }
   let syncedFresh=false;
   if(isProviderUnavailableError(e)){
    try{
     const fresh=await fetchData();
     if(startAuth!==providerAuthEpoch()){
      if(activeMutationSeq===mySeq)activeMutationSeq=0;
      return;
     }
     if(fresh&&mySeq>=appliedSeq){
      appliedSeq=mySeq;
      pendingSync=null;
      providersData=fresh.providers;
      statusData=fresh.status;
      syncDrafts(providersData);
      syncedFresh=true;
      broadcast(providersData,mySeq);
     }
    }catch(reloadErr){
     if(startAuth!==providerAuthEpoch()){
      if(activeMutationSeq===mySeq)activeMutationSeq=0;
      return;
     }
     if(errorCode(reloadErr)==='AUTH_REQUIRED'){
      if(activeMutationSeq===mySeq)activeMutationSeq=0;
      pendingSync=null;setSignedOut();return;
     }
    }
   }
   if(activeMutationSeq===mySeq)activeMutationSeq=0;
   if(!syncedFresh&&pendingSync&&pendingSync.seq>=appliedSeq){
    appliedSeq=pendingSync.seq;
    providersData=pendingSync.providers;
    statusData=statusFromProviders(providersData,statusData);
    syncDrafts(providersData);
    pendingSync=null;
   }
   message=e.message||'Selected provider is unavailable.';tone='is-error';
   panel.send('ok');
  }
 });
 activeMutationSeq=seq;
 return promise;
}

if(typeof document!=='undefined'&&document.addEventListener){
 document.addEventListener('click',e=>{
  const t=e.target;if(!t.closest?.('#'+ID))return;
  if(t.closest('#am-pair')){
   const auth=providerAuthEpoch();
   act(async()=>{
    const result=await apiRequest('/assistant/helper/code',{});
    if(auth!==providerAuthEpoch())return;
    pairing={...result,known:new Set(providersData.devices.map(d=>d.id))};
    setTimeout(()=>{if(pairing?.code===result.code){pairing=null;paint()}},300000);
   },'');
   return;
  }
  const remove=t.closest('[data-am-remove]');
  if(remove){
   act(()=>apiRequest('/assistant/helper/remove',{id:remove.dataset.amRemove}),'Computer removed.').then(()=>document.getElementById('am-pair')?.focus());
   return;
  }
  const cliBtn=t.closest('[data-am-cli-use]');
  if(cliBtn){
   const id=cliBtn.dataset.amCliUse;
   const reason=unavailableProviderReason(providersData,{mode:'cli',provider:id});
   if(reason){message=reason;tone='is-error';paint();return}
   const cli=(providersData?.cliProviders||[]).find(p=>p.id===id);
   if(!cli)return;
   const card=cliBtn.closest('[data-am-cli-card]');
   const model=card?.querySelector('[data-am-cli-model]')?.value??cliDrafts.get(id)?.model??cli.models?.[0]?.id??'';
   const effort=card?.querySelector('[data-am-cli-effort]')?.value??cliDrafts.get(id)?.effort??cli.efforts?.[0]??'low';
   act(()=>apiRequest('/assistant/providers/select',{mode:'cli',provider:id,model,effort}),`Switched assistant to ${cli.label}.`);
   return;
  }
  if(t.closest('[data-am-refresh]')){
   act(()=>apiRequest('/assistant/providers/refresh',{}),'CLI provider status refreshed.',{transition:'refresh'});
   return;
  }
  if(t.closest('[data-am-use-langchain]')){
   const reason=unavailableProviderReason(providersData,{mode:'langchain'});
   if(reason){message=reason;tone='is-error';paint();return}
   act(()=>apiRequest('/assistant/providers/select',{mode:'langchain'}),'Switched assistant to LangChain (Gemini API backup).');
   return;
  }
  if(t.closest('[data-am-reload]')){load();return}
 });
 document.addEventListener('change',e=>{
  const s=e.target;
  if(!s.closest?.('#'+ID))return;
  if(s.matches('[data-am-cli-model]')){
   const id=s.dataset.amCliModel;
   const prev=cliDrafts.get(id)||{model:'',effort:'low'};
   cliDrafts.set(id,{...prev,model:s.value});
   paint();
   return;
  }
  if(s.matches('[data-am-cli-effort]')){
   const id=s.dataset.amCliEffort;
   const prev=cliDrafts.get(id)||{model:'',effort:'low'};
   cliDrafts.set(id,{...prev,effort:s.value});
   paint();
  }
 });
 document.addEventListener('playbook:assistant-provider-change',e=>{
  if(e.detail?.source==='account'||!e.detail?.providers)return;
  const evSeq=typeof e.detail.seq==='number'?e.detail.seq:providerMutationSeq();
  if(evSeq<appliedSeq)return;
  if(evSeq<activeMutationSeq){
   if(!pendingSync||evSeq>=pendingSync.seq)pendingSync={providers:e.detail.providers,seq:evSeq};
   return;
  }
  ++loadSeq;
  appliedSeq=evSeq;
  pendingSync=null;
  reloadFailed=false;
  providersData=e.detail.providers;
  statusData=statusFromProviders(providersData,e.detail.status||statusData);
  syncDrafts(providersData);
  panel.send('sync');
 });
 document.addEventListener('playbook:auth-change',e=>{
  pairing=null;
  const authSeq=noteProviderAuthChange(e);
  ++loadSeq;
  activeMutationSeq=0;
  pendingSync=null;
  providersData=null;
  statusData=null;
  message='';tone='';reloadFailed=false;
  panel.send('reset');
  const nextUser=e.detail?.session?e.detail.session.user:undefined;
  if(document.getElementById(ID)){
   afterProviderQueue(()=>{
    if(authSeq===providerAuthEpoch()&&document.getElementById(ID)){
     load(nextUser);
    }
   });
  }
 });
}

function ensure(){
 if(typeof document==='undefined'||document.documentElement.dataset.page!=='account')return;
 const host=document.getElementById('platform-page');
 if(!host||host.querySelector('#'+ID)||!host.children.length||/Loading Playbook/.test(host.textContent.slice(0,40)))return;
 host.insertAdjacentHTML('beforeend',`<section class="panel" id="${ID}" aria-live="polite"></section>`);
 paint();load();
}
afterRender(ensure);
