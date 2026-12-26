// Assistant drawer pieces: charts, "Confirm this change?" cards and the usage line.
// A confirm sends the exact request the server prepared to the normal league endpoint, from the
// user's own session, only after they tap Confirm. The browser only accepts the three league
// paths below, so a reply can never point the button somewhere else.
import {machine} from './state-machine.js';
import {ApiError,isConflict,errorCode} from './api-client.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ALLOWED=/^\/leagues\/[A-Za-z0-9_-]{1,80}\/(lineup|claims|trades)$/;
const KIND={lineup:'Lineup',waiver_claim:'Waiver claim',trade_offer:'Trade offer'};
const DONE={lineup:'Lineup saved.',waiver_claim:'Claim submitted. It settles at the waiver deadline.',trade_offer:'Offer sent.'};
// Per card: pending ─confirm─▶ saving ─▶ done | failed; pending ─dismiss─▶ dismissed; failed ─confirm─▶ saving.
const CARD={pending:{confirm:'saving',dismiss:'dismissed',expire:'expired'},saving:{ok:'done',fail:'failed'},failed:{confirm:'saving',dismiss:'dismissed'},done:{},dismissed:{},expired:{}};
const cards=new Map();let rerender=()=>{};

export function initAssistantUI(render){rerender=render}

// One chart or a list of them (radar stat profile, weekly line, bars).
export function chartSlot(chart){
 if(Array.isArray(chart))return chart.map(chartSlot).join('');
 const radar=chart?.type==='radar';
 if(!(radar?chart.values?.series?.length:chart?.points?.length))return '';
 const type=radar?'radar':chart.type==='line'?'line':'bars';
 return `<figure class="assistant-chart is-${type}"><figcaption>${esc(chart.title||'Chart')}</figcaption><div class="bklit-slot" data-bklit-chart="${type}" data-values="${esc(JSON.stringify(radar?chart.values:chart.points))}" data-labels="${esc(JSON.stringify(chart.labels||{}))}"></div>${chart.missing?.length?`<small>Not charted (value unavailable): ${esc(chart.missing.join(', '))}</small>`:''}</figure>`;
}

export function actionCards(actions){
 if(!Array.isArray(actions)||!actions.length)return '';
 return `<div class="assistant-actions">${actions.map(a=>{
  if(!cards.has(a.id))cards.set(a.id,{action:a,state:machine('pending',CARD),error:''});
  const c=cards.get(a.id),s=c.state;
  if(s.is('pending')&&Date.parse(a.expiresAt)<Date.now())s.send('expire');
  const valid=ALLOWED.test(a.request?.path||'');
  const foot=s.is('done')?`<p class="assistant-action-result" role="status">✓ ${esc(DONE[a.kind]||'Saved.')}</p>`
   :s.is('dismissed')?'<p class="assistant-action-result">Dismissed. Nothing was changed.</p>'
   :s.is('expired')?'<p class="assistant-action-result">This suggestion expired. Ask again for a fresh one.</p>'
   :`${s.is('failed')?`<p class="assistant-action-error" role="alert">${esc(c.error)}</p>`:''}<div class="assistant-action-buttons"><span>Confirm this change?</span><button type="button" class="button primary small" data-assistant-confirm="${esc(a.id)}" ${s.is('saving')||!valid?'disabled':''}>${s.is('saving')?'Saving…':s.is('failed')?'Try again':'Confirm'}</button><button type="button" class="button small" data-assistant-dismiss="${esc(a.id)}" ${s.is('saving')?'disabled':''}>Dismiss</button></div>`;
  return `<section class="assistant-action is-${s.state}" aria-label="${esc(a.title)}"><header><span class="assistant-action-kind">${esc(KIND[a.kind]||'Change')}</span><strong>${esc(a.title)}</strong></header><ul>${(a.lines||[]).map(l=>`<li>${esc(l)}</li>`).join('')}</ul>${a.note?`<small>${esc(a.note)}</small>`:''}${foot}</section>`;
 }).join('')}</div>`;
}

async function confirmAction(id){
 const c=cards.get(id);if(!c||!ALLOWED.test(c.action.request?.path||''))return;
 if(Date.parse(c.action.expiresAt)<Date.now()){c.state.send('expire');rerender();return}
 if(!c.state.send('confirm'))return;rerender();
 try{
  const r=await fetch('/api'+c.action.request.path,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(c.action.request.body)});
  const body=await r.json().catch(()=>({}));
  if(!r.ok)throw new ApiError(body.error||'The league did not accept this change.',{status:r.status,code:body.code});
  c.state.send('ok');document.dispatchEvent(new CustomEvent('playbook:assistant-change',{detail:{kind:c.action.kind}}));
 }catch(e){c.error=e.message+(isConflict(e)||/changed|refresh/i.test(e.message)?' Ask me again for an updated suggestion.':'');c.state.send('fail')}
 rerender();
}
if(typeof document!=='undefined'&&document.addEventListener){
document.addEventListener('click',e=>{
 const yes=e.target.closest('[data-assistant-confirm]');if(yes){confirmAction(yes.dataset.assistantConfirm);return}
 const no=e.target.closest('[data-assistant-dismiss]');if(no){const c=cards.get(no.dataset.assistantDismiss);if(c?.state.send('dismiss'))rerender()}
});
}

const n=v=>Number(v||0).toLocaleString();
const EFFORT_LABELS={low:'Low',medium:'Medium',high:'High'};
export const effortLabel=e=>EFFORT_LABELS[e]||String(e||'');

export function cliStatusMeta(cli){
 if(cli?.disconnected)return {label:'Disconnected',tone:'mut',dot:'is-mut'};
 if(!cli?.installed)return {label:'Not installed',tone:'down',dot:'is-off'};
 if(cli.usable)return {label:'Ready',tone:'up',dot:'is-ready'};
 if(cli.auth==='unauthenticated')return {label:'Sign in required',tone:'amber',dot:'is-warn'};
 return {label:'Unknown',tone:'mut',dot:'is-mut'};
}

export function cliHintText(cli){
 if(!cli)return '';
 if(cli.usable)return cli.authDetail||'';
 if(cli.hint)return cli.hint;
 if(!cli.installed)return `Install ${cli.label||cli.id||'CLI'}`;
 if(cli.loginHint)return `Sign in: ${cli.loginHint}`;
 return 'Unavailable';
}

export const CONNECT_AI_LOCAL_BODY='Sign in to Claude Code, Codex or Antigravity on this computer, then re-check.';
export const CONNECT_AI_HOSTED_BODY='Using your own Claude, Codex or Antigravity plan isn’t available on the hosted site yet. The rest of Playbook works normally.';
export const CONNECT_AI_LOCAL_COPY=`Connect your AI. ${CONNECT_AI_LOCAL_BODY}`;
export const CONNECT_AI_HOSTED_COPY=`Connect your AI. ${CONNECT_AI_HOSTED_BODY}`;

export function isProviderUnavailableError(error){
 const raw=String(error?.code||'');
 return raw==='PROVIDER_UNAVAILABLE'||(error?.status===409&&raw!=='NO_AI_CONNECTED'&&!raw.startsWith('CONFLICT'));
}

export function isNoAiConnectedError(errorOrBody,status){
 const code=String(errorOrBody?.code||'');
 return code==='NO_AI_CONNECTED'||(status===409&&code==='NO_AI_CONNECTED');
}

export function unavailableProviderReason(data,payload){
 if(!data||!payload)return '';
 if(payload.mode==='cli'){
  if(!data.localCliEnabled)return 'Local CLI providers are not enabled on this server.';
  const cli=(data.cliProviders||[]).find(p=>p.id===payload.provider);
  if(!cli||!cli.usable)return cli?cliHintText(cli):'Selected CLI is unavailable.';
  return '';
 }
 if(payload.mode==='langchain'){
  if(data.langchain?.available===false)return 'Gemini backup is not available on this site.';
  if(!data.langchain?.configured)return 'LangChain backup is not configured on this server.';
  return '';
 }
 return 'Selected assistant provider is not supported.';
}

export function statusFromProviders(providers,prevStatus=null){
 if(!providers)return prevStatus;
 const active=providers.active||{};
 const cliList=providers.localCliEnabled&&Array.isArray(providers.cliProviders)?providers.cliProviders:[];
 const lc=providers.langchain||{};
 const lcAvailable=lc.available!==false;
 const mode=active.mode==='cli'?'cli':(active.mode==='langchain'&&lcAvailable)?'langchain':'none';
 const cli=mode==='cli'?cliList.find(p=>p.id===active.provider)||null:null;
 const ownModel=mode==='cli';
 const none=mode==='none';
 const configured=mode==='cli'?!!cli?.usable:mode==='langchain'?!!lc.configured:false;
 const provider=mode==='cli'?(cli?.label||active.provider||'Local CLI')
  :mode==='langchain'?'Playbook (Gemini)'
  :null;
 const model=mode==='cli'?(active.model??cli?.models?.[0]?.id??'')
  :mode==='langchain'?(lc.model||active.model||'')
  :null;
 const effort=mode==='cli'?(active.effort||'low')
  :mode==='langchain'?(lc.thinking||active.effort||'low')
  :null;
 const keepLcLimits=mode==='langchain'&&prevStatus?.mode==='langchain';
 return {
  ...(prevStatus||{}),
  configured,
  mode,
  provider,
  model,
  thinking:effort,
  ownModel,
  activeProvider:none?null:(active.provider??null),
  activeModel:model,
  activeEffort:effort,
  localCliEnabled:!!providers.localCliEnabled,
  cliProviders:cliList,
  langchainAvailable:lcAvailable,
  tokens:keepLcLimits?(prevStatus?.tokens??null):null,
  minuteRequestLimit:keepLcLimits?(prevStatus?.minuteRequestLimit??null):null,
  globalDailyRequestLimit:keepLcLimits?(prevStatus?.globalDailyRequestLimit??null):null,
  maxConcurrent:keepLcLimits?(prevStatus?.maxConcurrent??null):null,
  maxOutputTokens:keepLcLimits?(prevStatus?.maxOutputTokens??null):null,
  dailyRequestLimit:keepLcLimits?(prevStatus?.dailyRequestLimit??null):null,
 };
}

export function assistantStatusText(status){
 if(!status)return 'Assistant unavailable.';
 if(status.mode==='none')return status.localCliEnabled?'Connect your AI to use the assistant.':'AI analysis isn’t available on the hosted site yet · free local answers work.';
 if(status.mode==='cli'){
  const cli=(status.cliProviders||[]).find(p=>p.id===status.activeProvider||p.label===status.provider);
  const label=cli?.label||status.provider||status.activeProvider||'Local CLI';
  if(!status.configured)return `${label} unavailable · ${cli?cliHintText(cli):'Check CLI setup in Account.'}`;
  const rawModel=status.activeModel??status.model;
  const modelEntry=cli?.models?.find(m=>m.id===rawModel);
  const modelName=modelEntry?.label||(rawModel||'Default model');
  const eff=status.activeEffort||status.thinking;
  return `${label} · ${modelName}${eff?` · ${eff} effort`:''} (local CLI)`;
 }
 if(status.mode==='langchain'){
  if(!status.configured)return 'Gemini backup is not configured on this server.';
  const model=status.activeModel||status.model;
  return `LangChain (Gemini API backup)${model?` · ${model}`:''}`;
 }
 return status.localCliEnabled?'Connect your AI to use the assistant.':'AI analysis isn’t available on the hosted site yet · free local answers work.';
}

/** Line under the input: who answers and what is left of the user's share. */
export function usageLine(status){
 if(!status)return 'Fantasy football only';
 if(status.mode==='none'){
  return status.localCliEnabled
   ?'Fantasy football only · free local answers work · connect your AI in Account for full analysis'
   :"Fantasy football only · free local answers work · AI analysis isn't available on the hosted site yet";
 }
 if(status.mode==='cli'){
  const cli=(status.cliProviders||[]).find(p=>p.id===status.activeProvider||p.label===status.provider);
  const label=cli?.label||status.provider||status.activeProvider||'Local CLI';
  const rawModel=status.activeModel??status.model;
  const modelEntry=cli?.models?.find(m=>m.id===rawModel);
  const modelName=modelEntry?.label||(rawModel||'Default model');
  const eff=status.activeEffort||status.thinking;
  return `Fantasy football only · ${label} (${modelName}${eff?`, ${eff} effort`:''}) · local CLI · not counted against Playbook limits`;
 }
 if(status.mode!=='langchain')return 'Fantasy football only';
 const t=status.tokens;
 const model=status.activeModel||status.model;
 const prefix=model?`Fantasy football only · LangChain backup (${model})`:'Fantasy football only';
 if(!t?.fiveHour||t.fiveHour.used===undefined){
  return t?.fiveHour?.limit!==undefined
   ?`${prefix} · ${n(t.fiveHour.limit)} tokens per 5 hours, ${n(t.week?.limit)} per week`
   :prefix;
 }
 return `${prefix} · ${n(t.fiveHour.remaining)} of ${n(t.fiveHour.limit)} tokens left this 5 hours · ${n(t.week.remaining)} this week`;
}

// Shared cross-panel mutation coordinator so Drawer & Account never race or invalidate newer saves.
let _providerSeq=0;
let _providerQueue=Promise.resolve();
let _providerAuthEpoch=0;
const _seenAuthEvents=new WeakSet();
export function providerMutationSeq(){return _providerSeq}
export function providerAuthEpoch(){return _providerAuthEpoch}
export function noteProviderAuthChange(event){
 if(event&&typeof event==='object'){
  if(_seenAuthEvents.has(event))return _providerAuthEpoch;
  _seenAuthEvents.add(event);
 }
 return ++_providerAuthEpoch;
}
export function afterProviderQueue(fn){
 return _providerQueue.then(fn,fn);
}
export function enqueueProviderMutation(fn){
 const seq=++_providerSeq;
 const promise=_providerQueue.then(()=>fn(seq),()=>fn(seq));
 _providerQueue=promise.then(()=>{},()=>{});
 return {seq,promise};
}
export function emitProviderChange(providers,source,seq=_providerSeq,status=null){
 if(typeof document==='undefined'||!providers)return;
 document.dispatchEvent(new CustomEvent('playbook:assistant-provider-change',{detail:{providers,source,seq,status}}));
}

const isCliProviderName=p=>/^(claude|claude code|codex|codex cli|agy|antigravity(\s*\(agy\))?)$/i.test(String(p||'').trim());

export function messageMeta(result,active=null){
 if(!result)return '';
 const hasModel=Boolean(result.provider)||(result.model!==null&&result.model!==undefined);
 if(!hasModel)return `Playbook ${result.mode?.replaceAll('_',' ')||'fantasy tool'} · no AI tokens used`;
 const tokens=((result.usage?.inputTokens||0)+(result.usage?.outputTokens||0)).toLocaleString();
 const week=result.source?.week;
 const rawModel=result.model!==undefined&&result.model!==null?result.model:active?.model;
 const modelText=rawModel===''||rawModel===undefined||rawModel===null?'Default model':rawModel;
 const weekPart=week!==undefined?` · saved week ${week} forecasts`:'';
 const explicitMode=result.mode==='cli'||result.mode==='langchain'?result.mode:null;
 const cliHint=isCliProviderName(result.provider)||Boolean(result.effort)||(active?.mode==='cli'&&(!result.provider||isCliProviderName(result.provider)));
 const resolvedMode=explicitMode||(result.ownModel===false?'langchain':result.ownModel===true||result.mode==='own_model'?'cli':(active?.mode==='cli'||cliHint?'cli':active?.mode==='langchain'?'langchain':'cli'));
 if(resolvedMode==='cli'){
  const eff=result.effort||result.thinking||active?.effort;
  return `${result.provider||active?.provider||'Local CLI'} · ${modelText}${eff?` · ${eff} effort`:''} · local CLI · ${tokens} tokens${weekPart}`;
 }
 return `LangChain backup · ${modelText} · ${tokens} tokens${weekPart}`;
}

const escAttr=v=>typeof CSS!=='undefined'&&CSS.escape?CSS.escape(String(v)):String(v).replace(/["\\]/g,'\\$&');

export function captureFocusSelector(root){
 if(typeof document==='undefined'||!root)return '';
 const a=document.activeElement;
 if(!a||a===root||!root.contains(a))return '';
 if(a.id)return `#${escAttr(a.id)}`;
 for(const attr of [
  'data-am-cli-model','data-am-cli-effort','data-am-cli-use',
  'data-am-refresh','data-am-use-langchain','data-am-reload',
  'data-asw-provider','data-asw-model','data-asw-effort','data-asw-refresh',
  'data-nav',
 ]){
  if(a.hasAttribute(attr)){
   const v=a.getAttribute(attr);
   return v?`[${attr}="${escAttr(v)}"]`:`[${attr}]`;
  }
 }
 return '';
}

export function restoreFocusSelector(root,selector){
 if(typeof document==='undefined'||!root||!selector)return false;
 const target=root.querySelector(selector);
 if(!target||target.disabled||target.closest?.('[hidden]'))return false;
 target.focus({preventScroll:true});
 return document.activeElement===target;
}

/** Compact inline switcher bar rendered inside the Assistant drawer. */
export function renderDrawerSwitcher({phase='idle',data=null,busy='',error='',notice=''}={}){
 if(phase==='idle'||phase==='loading'){
  return '<div class="asw-bar is-loading" role="status"><span class="pb-shimmer-text">Checking AI providers…</span></div>';
 }
 if(phase==='signed-out'){
  return '<div class="asw-bar is-signed-out"><p class="asw-signed-out-copy">Sign in to connect your AI and use the assistant.</p><a class="button small primary" href="#account" data-nav="account">Sign in</a></div>';
 }
 if(phase==='error'&&!data){
  return `<div class="asw-bar is-error"><p class="asw-feedback is-error" role="alert">${esc(error||'Could not load AI providers.')}</p><button type="button" class="button small" data-asw-refresh>Retry</button></div>`;
 }
 if(!data)return '';
 const active=data.active||{mode:'none'};
 const cliList=data.localCliEnabled&&Array.isArray(data.cliProviders)?data.cliProviders:[];
 const lcAvailable=data.langchain?.available!==false;
 const lcConfigured=lcAvailable&&Boolean(data.langchain?.configured);
 const mode=active.mode==='cli'?'cli':(active.mode==='langchain'&&lcAvailable)?'langchain':'none';
 const selectedKey=mode==='cli'?`cli:${active.provider||''}`:mode==='langchain'?'langchain':'none';
 const selectedCli=mode==='cli'?cliList.find(p=>p.id===active.provider)||null:null;

 const unusableClis=cliList.filter(c=>!c.usable);
 const hintItems=[
  ...unusableClis.map(c=>{
   const m=cliStatusMeta(c);
   return `<span class="asw-hint-item"><span class="am-dot ${m.dot}" aria-hidden="true"></span><strong>${esc(c.label)}</strong> <span>${esc(m.label)}</span> · <code>${esc(cliHintText(c))}</code></span>`;
  }),
  ...(lcAvailable&&!lcConfigured?['<span class="asw-hint-item"><span class="am-dot is-mut" aria-hidden="true"></span><strong>LangChain backup</strong> <span>Unavailable</span> · <span>Not configured on this server</span></span>']:[]),
 ];
 const hintsHtml=hintItems.length?`<div class="asw-hints">${hintItems.join('')}</div>`:'';

 const feedbackHtml=busy==='saving'?'<p class="asw-feedback" role="status"><span class="pb-shimmer-text">Updating AI provider…</span></p>'
  :busy==='refreshing'?'<p class="asw-feedback" role="status"><span class="pb-shimmer-text">Re-checking local CLIs…</span></p>'
  :error?`<p class="asw-feedback is-error" role="alert">${esc(error)}</p>`
  :notice?`<p class="asw-feedback is-ok" role="status">${esc(notice)}</p>`
  :'';

 const hasAnyUsable=cliList.some(c=>c.usable)||lcConfigured;

 // Mode 'none' with nothing usable: render clean Option E "Connect your AI" state (no dead select).
 if(mode==='none'&&!hasAnyUsable){
  const connectCopy=data.devices?'Open Account and connect the computer where you signed in to your CLI.':data.localCliEnabled?CONNECT_AI_LOCAL_COPY:CONNECT_AI_HOSTED_COPY;
  const accountLink=data.localCliEnabled?'<div class="asw-connect-actions"><a class="button small" href="#account" data-nav="account">Open Account</a></div>':'';
  return `<section class="asw-bar is-connect" aria-label="Connect your AI" data-asw-connect="${data.localCliEnabled?'local':'hosted'}">
   <div class="asw-head">
    <div class="asw-head-left">
     <span class="asw-eyebrow">AI Provider</span>
     <span class="asw-pill"><span class="am-dot is-mut" aria-hidden="true"></span><span>No AI connected</span></span>
    </div>
    ${data.localCliEnabled?`<button type="button" class="button small asw-refresh" data-asw-refresh aria-label="Re-check CLI providers" ${busy?'disabled':''}>${busy==='refreshing'?'Checking…':'↻ Re-check'}</button>`:''}
   </div>
   <p class="asw-connect-copy">${esc(connectCopy)}</p>
   ${accountLink}
   ${hintsHtml}${feedbackHtml}
  </section>`;
 }

 let pillDot='is-mut',pillText='No AI connected';
 if(mode==='cli'&&selectedCli){
  const m=cliStatusMeta(selectedCli);
  pillDot=m.dot;
  pillText=m.label+(selectedCli.version?` · v${selectedCli.version}`:'');
 }else if(mode==='langchain'){
  pillDot=lcConfigured?'is-ready':'is-mut';
  pillText=lcConfigured?'Backup ready':'Backup unconfigured';
 }

 const lcOption=lcAvailable
  ?`<option value="langchain" ${selectedKey==='langchain'?'selected':''} ${!lcConfigured?'disabled':''}>LangChain (Gemini API backup)${lcConfigured?'':' — Not configured on this server'}</option>`
  :'';
 const noneOption=mode==='none'?'<option value="none" selected disabled>No AI connected</option>':'';
 const providerOptions=[
  noneOption,
  ...cliList.map(cli=>{
   const m=cliStatusMeta(cli),val=`cli:${cli.id}`,sel=selectedKey===val;
   const suffix=cli.usable?'':` — ${m.label}`;
   return `<option value="${esc(val)}" ${sel?'selected':''} ${!cli.usable&&!sel?'disabled':''}>${esc(cli.label+suffix)}</option>`;
  }),
  lcOption,
 ].filter(Boolean).join('');

 let modelOptions='',modelDisabled=Boolean(busy);
 if(mode==='cli'&&selectedCli){
  const models=Array.isArray(selectedCli.models)?selectedCli.models.slice():[];
  const curModel=active.model??models[0]?.id??'';
  if(!models.some(m=>m.id===curModel))models.push({id:curModel,label:curModel||'Default model'});
  modelOptions=models.map(m=>`<option value="${esc(m.id)}" ${m.id===curModel?'selected':''}>${esc(m.label||m.id||'Default model')}</option>`).join('');
  if(!selectedCli.usable)modelDisabled=true;
 }else if(mode==='langchain'){
  const m=data.langchain?.model||active.model||'gemini-3.1-flash-lite';
  modelOptions=`<option value="${esc(m)}" selected>${esc(m)}</option>`;
  modelDisabled=true;
 }else{
  modelOptions='<option value="" selected>No AI connected</option>';
  modelDisabled=true;
 }

 const efforts=mode==='cli'&&Array.isArray(selectedCli?.efforts)&&selectedCli.efforts.length?selectedCli.efforts:[];
 const showEffort=efforts.length>0;
 const curEffort=active.effort||efforts[0]||'low';
 const effortOptions=(showEffort?efforts:['low']).map(e=>`<option value="${esc(e)}" ${e===curEffort?'selected':''}>${esc(effortLabel(e))}</option>`).join('');
 const effortDisabled=Boolean(busy)||!showEffort||!selectedCli?.usable;

 const connectBanner=mode==='none'
  ?`<p class="asw-connect-copy">${esc(data.localCliEnabled?CONNECT_AI_LOCAL_COPY:CONNECT_AI_HOSTED_COPY)}${data.localCliEnabled?' <a href="#account" data-nav="account">Account</a>':''}</p>`
  :'';

 return `<section class="asw-bar" aria-label="AI provider switcher">
  <div class="asw-head">
   <div class="asw-head-left">
    <span class="asw-eyebrow">AI Provider</span>
    <span class="asw-pill"><span class="am-dot ${pillDot}" aria-hidden="true"></span><span>${esc(pillText)}</span></span>
   </div>
   ${data.localCliEnabled?`<button type="button" class="button small asw-refresh" data-asw-refresh aria-label="Re-check CLI providers" ${busy?'disabled':''}>${busy==='refreshing'?'Checking…':'↻ Refresh'}</button>`:''}
  </div>
  ${connectBanner}
  <div class="asw-grid">
   <label class="asw-field is-wide"><span>Provider</span><select id="asw-provider" data-asw-provider ${busy?'disabled':''}>${providerOptions}</select></label>
   <label class="asw-field${showEffort?'':' is-wide'}"><span>Model</span><select id="asw-model" data-asw-model ${modelDisabled?'disabled':''}>${modelOptions}</select></label>
   <label class="asw-field" ${showEffort?'':'hidden'}><span>Effort</span><select id="asw-effort" data-asw-effort ${effortDisabled?'disabled':''}>${effortOptions}</select></label>
  </div>
  ${hintsHtml}${feedbackHtml}
 </section>`;
}
