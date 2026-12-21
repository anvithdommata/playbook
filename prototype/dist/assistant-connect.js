// Account → "Your AI model": local CLI providers, BYOM (OpenRouter OAuth PKCE & API keys),
// and LangChain (Gemini API backup). API keys are sent once over same-origin API and never shown again.
import {machine} from './state-machine.js';
import {afterRender,contentChanged} from './render-hooks.js';
import {apiRequest,currentUser,errorCode} from './api-client.js';
import {cliStatusMeta,cliHintText,effortLabel,statusFromProviders,captureFocusSelector,restoreFocusSelector,providerMutationSeq,providerAuthEpoch,noteProviderAuthChange,afterProviderQueue,enqueueProviderMutation,emitProviderChange,isProviderUnavailableError,unavailableProviderReason} from './assistant-ui.js';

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
 if(active.mode==='cli'){
  const cli=(data.cliProviders||[]).find(p=>p.id===active.provider);
  const meta=cli?cliStatusMeta(cli):{dot:'is-mut'};
  const rawModel=active.model??cli?.models?.[0]?.id??'';
  const modelEntry=cli?.models?.find(m=>m.id===rawModel);
  const modelName=modelEntry?.label||(rawModel||'Default model');
  const eff=active.effort?` · ${effortLabel(active.effort)} effort`:'';
  return `<span class="am-active-pill"><span class="am-dot ${meta.dot}" aria-hidden="true"></span><span>Active: ${esc(cli?.label||active.provider||'Local CLI')} · ${esc(modelName)}${esc(eff)}</span></span>`;
 }
 if(active.mode==='byom'){
  const c=data.byom?.connected;
  return `<span class="am-active-pill"><span class="am-dot ${c?'is-ready':'is-warn'}" aria-hidden="true"></span><span>Active: ${esc(c?.label||'BYOM')}${c?.model?` · ${esc(c.model)}`:''}</span></span>`;
 }
 const lc=data?.langchain||{};
 return `<span class="am-active-pill"><span class="am-dot ${lc.configured?'is-ready':'is-mut'}" aria-hidden="true"></span><span>Active: LangChain backup${lc.model?` · ${esc(lc.model)}`:''}</span></span>`;
}

export function renderAccountModelPanel({phase='idle',data=null,status=null,drafts=cliDrafts,note='',noteTone='',retryReload=false}={}){
 const headBase='<div class="am-head"><div><span class="eyebrow">Assistant</span><h2>Your AI model</h2></div>';
 if(phase==='idle'||phase==='loading'){
  return `${headBase}</div><div class="am-loading" role="status"><span class="pb-shimmer-text">Loading AI providers…</span></div>`;
 }
 if(phase==='signed-out'){
  return `${headBase}</div><p class="source-note">Sign in to choose a local CLI provider, connect your own API model, or use Playbook’s Gemini backup.</p>`;
 }
 if(phase==='failed'||!data){
  return `${headBase}</div><p class="${noteTone==='is-error'?'am-note is-error':'source-note'}"${noteTone==='is-error'?' role="alert"':''}>${esc(note||'Model settings are unavailable right now.')}</p><button type="button" class="button small" data-am-reload>Retry</button>`;
 }
 const busy=phase==='saving'||phase==='refreshing';
 const refreshing=phase==='refreshing';
 const active=data.active||{mode:'langchain'};
 const cliList=data.localCliEnabled&&Array.isArray(data.cliProviders)?data.cliProviders:[];
 const byom=data.byom||{connected:null,available:false,providers:{}};
 const lc=data.langchain||{configured:false,model:'gemini-3.1-flash-lite',thinking:'low'};

 const feedback=refreshing?'<p class="am-note" role="status"><span class="pb-shimmer-text">Re-checking local CLIs…</span></p>'
  :phase==='saving'?'<p class="am-note" role="status"><span class="pb-shimmer-text">Saving model preference…</span></p>'
  :note?`<p class="am-note ${noteTone}" role="${noteTone==='is-error'?'alert':'status'}">${esc(note)}</p>${retryReload?'<div class="am-actions"><button type="button" class="button small" data-am-reload>Retry</button></div>':''}`
  :'';

 let cliSection='';
 if(data.localCliEnabled){
  const cards=cliList.map(cli=>{
   const meta=cliStatusMeta(cli);
   const hint=cliHintText(cli);
   const isAct=active.mode==='cli'&&active.provider===cli.id;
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
    <div><h3>Local CLI providers</h3><p class="am-lede">Use your locally signed-in CLI subscriptions on this host. Playbook token limits don’t apply.</p></div>
    <button type="button" class="button small" data-am-refresh ${busy?'disabled':''}>${refreshing?'Checking…':'Re-check CLIs'}</button>
   </div>
   <div class="am-cli-list">${cards||'<p class="source-note">No local CLI providers reported by this server.</p>'}</div>
  </section>`;
 }

 const c=byom.connected;
 const byomUsable=Boolean(c)&&byom.available!==false;
 const byomActive=active.mode==='byom';
 let byomSection='';
 if(c){
  byomSection=`<section class="am-section" aria-label="Bring your own model">
   <div class="am-section-head"><div><h3>Bring your own model (API / OpenRouter)</h3></div></div>
   <div class="am-connected-card${byomActive?' is-active':''}${!byomUsable?' is-unusable':''}">
    <div class="am-connected-info">
     <span class="am-dot ${byomUsable?'is-ready':'is-warn'}" aria-hidden="true"></span>
     <div>
      <strong>${esc(c.label)} connected</strong>
      <p>${c.source==='oauth'?'Signed in with OpenRouter':'API key '+esc(c.hint)} · model <code>${esc(c.model)}</code> · Playbook limits don’t apply when active.</p>
      ${byomUsable?'':'<p class="am-cli-hint" role="note"><span class="am-dot is-warn" aria-hidden="true"></span><span>Credential key unavailable</span></p>'}
     </div>
    </div>
    <button type="button" class="button small${byomActive?' primary':''}" data-am-use-byom aria-pressed="${byomActive?'true':'false'}" ${busy||byomActive||!byomUsable?'disabled':''}>${byomActive?'Active':'Use connected BYOM'}</button>
   </div>
   <form class="am-form" data-am-model>
    <label>Model<input name="model" value="${esc(c.model)}" maxlength="80" autocomplete="off" spellcheck="false" required></label>
    <div class="am-actions">
     <button class="button small" ${busy?'disabled':''}>Save model</button>
     <button type="button" class="button small" data-am-remove ${busy?'disabled':''}>Disconnect</button>
    </div>
   </form>
  </section>`;
 }else{
  const providers=byom.providers||{};
  const first=Object.values(providers)[0]||{};
  const keyNote=data.localCliEnabled
   ?'Keys are encrypted on the server and never shown again. API keys and OpenRouter are optional alternatives to the local CLI providers above.'
   :'Keys are encrypted on the server and never shown again. Connect an API key or OpenRouter account to use your own provider quota.';
  byomSection=`<section class="am-section" aria-label="Bring your own model">
   <div class="am-section-head"><div><h3>Bring your own model (API / OpenRouter)</h3><p class="am-lede">Connect your own Gemini, OpenAI, Anthropic or OpenRouter API account. Same fantasy-only rules and confirm-before-change; your provider bills you directly.</p></div></div>
   <div class="am-or">
    <button type="button" class="button primary" data-am-openrouter ${busy||!byom.available?'disabled':''}>Sign in with OpenRouter</button>
    <small>Opens OpenRouter to approve a key for Playbook. Works with your OpenRouter credits.</small>
   </div>
   <form class="am-form" data-am-key>
    <label>Provider<select name="provider">${Object.entries(providers).map(([id,p])=>`<option value="${esc(id)}" data-model="${esc(p.defaultModel||'')}" data-hint="${esc(p.keyHint||'')}">${esc(p.label)}</option>`).join('')}</select></label>
    <label>Model<input name="model" maxlength="80" autocomplete="off" spellcheck="false" placeholder="${esc(first.defaultModel||'model name')}"></label>
    <label>API key<input name="apiKey" type="password" autocomplete="off" spellcheck="false" required placeholder="${esc(first.keyHint||'')}"></label>
    <div class="am-actions"><button class="button small" ${busy||!byom.available?'disabled':''}>${phase==='saving'?'Saving…':'Save key'}</button></div>
   </form>
   ${byom.available?'':'<p class="am-note is-error">The server owner needs to set PLAYBOOK_CREDENTIAL_KEY before keys can be saved.</p>'}
   <p class="source-note">${esc(keyNote)}</p>
  </section>`;
 }

 const lcActive=active.mode==='langchain';
 const lcUsable=Boolean(lc.configured);
 const allowance=status?.tokens?`<div class="am-allowance"><p>Playbook’s shared model gives each person 1/${esc(status.tokens.share)} of the owner’s budget.</p>${meter('This 5 hours',status.tokens.fiveHour)}${meter('This week',status.tokens.week)}</div>`:'';
 const lcSection=`<section class="am-section" aria-label="LangChain Gemini API backup">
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

 return `${headBase}${activeBadge(data)}</div>${feedback}${cliSection}${byomSection}${lcSection}`;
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

function broadcast(providers,seq=providerMutationSeq()){
 emitProviderChange(providers,'account',seq);
}

async function fetchData(knownUser){
 const user=knownUser!==undefined?knownUser:await currentUser();
 if(!user)return null;
 const [prov,st]=await Promise.all([
  apiRequest('/assistant/providers'),
  apiRequest('/assistant/status').catch(()=>null),
 ]);
 const providers=prov&&!prov.byom
  ?{...prov,byom:await apiRequest('/assistant/model').catch(()=>({connected:null,available:false,providers:{}}))}
  :prov;
 return {providers,status:statusFromProviders(providers,st)};
}

function setSignedOut(){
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
    appliedSeq=mySeq;
    pendingSync=null;
    providersData=result;
    statusData=statusFromProviders(providersData,statusData);
    syncDrafts(providersData);
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    message=okMessage;tone='is-ok';
    panel.send('ok');
    broadcast(providersData,mySeq);
   }else if(reFetch){
    let fetched;
    try{
     fetched=await fetchData();
    }catch(reloadErr){
     if(startAuth!==providerAuthEpoch()){
      if(activeMutationSeq===mySeq)activeMutationSeq=0;
      return;
     }
     if(activeMutationSeq===mySeq)activeMutationSeq=0;
     if(errorCode(reloadErr)==='AUTH_REQUIRED'){pendingSync=null;setSignedOut();return}
     reloadFailed=true;
     message=`${okMessage} Could not reload current provider settings (${reloadErr?.message||'network error'}).`;
     tone='is-error';
     panel.send('ok');
     return;
    }
    if(startAuth!==providerAuthEpoch()){
     if(activeMutationSeq===mySeq)activeMutationSeq=0;
     return;
    }
    if(activeMutationSeq===mySeq)activeMutationSeq=0;
    if(!fetched){pendingSync=null;setSignedOut();return}
    if(mySeq<appliedSeq){panel.send('ok');return}
    appliedSeq=mySeq;
    pendingSync=null;
    providersData=fetched.providers;
    statusData=fetched.status;
    syncDrafts(providersData);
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
 document.addEventListener('submit',e=>{
  const f=e.target;if(!f.closest?.('#'+ID))return;e.preventDefault();
  const b=Object.fromEntries(new FormData(f));
  if(f.matches('[data-am-key]'))act(()=>apiRequest('/assistant/model',b),'API model connected.',{reFetch:true});
  if(f.matches('[data-am-model]'))act(()=>apiRequest('/assistant/model/settings',b),'Model updated.',{reFetch:true});
 });
 document.addEventListener('click',e=>{
  const t=e.target;if(!t.closest?.('#'+ID))return;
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
  if(t.closest('[data-am-use-byom]')){
   const reason=unavailableProviderReason(providersData,{mode:'byom'});
   if(reason){message=reason;tone='is-error';paint();return}
   act(()=>apiRequest('/assistant/providers/select',{mode:'byom'}),'Switched assistant to your connected model.');
   return;
  }
  if(t.closest('[data-am-use-langchain]')){
   const reason=unavailableProviderReason(providersData,{mode:'langchain'});
   if(reason){message=reason;tone='is-error';paint();return}
   act(()=>apiRequest('/assistant/providers/select',{mode:'langchain'}),'Switched assistant to LangChain (Gemini API backup).');
   return;
  }
  if(t.closest('[data-am-remove]')){
   act(()=>apiRequest('/assistant/model/remove',{}),'Disconnected your API model.',{reFetch:true});
   return;
  }
  if(t.closest('[data-am-reload]')){load();return}
  if(t.closest('[data-am-openrouter]')){
   act(async()=>{const {url}=await apiRequest('/assistant/connect/openrouter',{});location.assign(url)},'Opening OpenRouter…');
  }
 });
 document.addEventListener('change',e=>{
  const s=e.target;
  if(!s.closest?.('#'+ID))return;
  if(s.matches('select[name=provider]')){
   const o=s.selectedOptions[0],f=s.form;
   if(f?.model)f.model.placeholder=o?.dataset.model||'Model name from your provider';
   if(f?.apiKey)f.apiKey.placeholder=o?.dataset.hint||'';
   return;
  }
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
  statusData=statusFromProviders(providersData,statusData);
  syncDrafts(providersData);
  panel.send('sync');
 });
 document.addEventListener('playbook:auth-change',e=>{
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
