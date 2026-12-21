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

export function isProviderUnavailableError(error){
 const raw=String(error?.code||'');
 return raw==='PROVIDER_UNAVAILABLE'||(error?.status===409&&!raw.startsWith('CONFLICT'));
}

export function unavailableProviderReason(data,payload){
 if(!data||!payload)return '';
 if(payload.mode==='cli'){
  const cli=(data.cliProviders||[]).find(p=>p.id===payload.provider);
  if(!cli||!cli.usable)return cli?cliHintText(cli):'Selected CLI is unavailable.';
  return '';
 }
 if(payload.mode==='langchain'){
  if(!data.langchain?.configured)return 'LangChain backup is not configured on this server.';
  return '';
 }
 if(payload.mode==='byom'){
  if(!data.byom?.connected)return 'No personal model connected. Connect an API key or OpenRouter in Account first.';
  if(data.byom?.available===false)return 'Credential key unavailable on this server.';
  return '';
 }
 return '';
}

export function statusFromProviders(providers,prevStatus=null){
 if(!providers)return prevStatus;
 const active=providers.active||{};
 const cliList=Array.isArray(providers.cliProviders)?providers.cliProviders:[];
 const cli=active.mode==='cli'?cliList.find(p=>p.id===active.provider)||null:null;
 const byom=providers.byom?.connected||null;
 const byomUsable=Boolean(byom)&&providers.byom?.available!==false;
 const lc=providers.langchain||{};
 const mode=active.mode||'langchain';
 const configured=mode==='cli'?!!cli?.usable:mode==='byom'?byomUsable:!!lc.configured;
 const provider=mode==='cli'?(cli?.label||active.provider||'Local CLI')
  :mode==='byom'?(byom?.label||active.provider||'BYOM')
  :'Playbook (Gemini)';
 const model=mode==='cli'?(active.model??cli?.models?.[0]?.id??'')
  :mode==='byom'?(byom?.model||active.model||'')
  :(lc.model||active.model||'');
 const effort=mode==='cli'?(active.effort||'low')
  :mode==='byom'?(active.effort||lc.thinking||'low')
  :(lc.thinking||active.effort||'low');
 return {
  ...(prevStatus||{}),
  configured,
  mode,
  provider,
  model,
  thinking:effort,
  ownModel:mode!=='langchain',
  activeProvider:active.provider??null,
  activeModel:model,
  activeEffort:effort,
  localCliEnabled:!!providers.localCliEnabled,
  cliProviders:cliList,
  tokens:prevStatus?.tokens,
 };
}

export function assistantStatusText(status){
 if(!status)return 'Assistant unavailable.';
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
 if(status.mode==='byom'||status.ownModel){
  if(!status.configured)return 'No connected model. Connect one in Account or pick a local CLI.';
  const model=status.activeModel||status.model;
  return `${status.provider||'BYOM'}${model?` · ${model}`:''} (your model)`;
 }
 if(!status.configured)return status.localCliEnabled?'Gemini backup not configured. Pick a local CLI below or connect your own model in Account.':'No model connected. Add GOOGLE_API_KEY to .env.local, or connect your own model in Account.';
 const model=status.activeModel||status.model;
 return `LangChain (Gemini API backup)${model?` · ${model}`:''}`;
}

/** Line under the input: who answers and what is left of the user's share. */
export function usageLine(status){
 if(!status)return 'Fantasy football only';
 if(status.mode==='cli'){
  const cli=(status.cliProviders||[]).find(p=>p.id===status.activeProvider||p.label===status.provider);
  const label=cli?.label||status.provider||status.activeProvider||'Local CLI';
  const rawModel=status.activeModel??status.model;
  const modelEntry=cli?.models?.find(m=>m.id===rawModel);
  const modelName=modelEntry?.label||(rawModel||'Default model');
  const eff=status.activeEffort||status.thinking;
  return `Fantasy football only · ${label} (${modelName}${eff?`, ${eff} effort`:''}) · local CLI · not counted against Playbook limits`;
 }
 if(status.mode==='byom'||status.ownModel){
  const prov=status.provider||status.activeProvider||'connected';
  const model=status.activeModel||status.model;
  return `Fantasy football only · using your ${prov} model${model?` (${model})`:''} · not counted against Playbook limits`;
 }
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
export function emitProviderChange(providers,source,seq=_providerSeq){
 if(typeof document==='undefined'||!providers)return;
 document.dispatchEvent(new CustomEvent('playbook:assistant-provider-change',{detail:{providers,source,seq}}));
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
 const explicitMode=result.mode==='cli'||result.mode==='byom'||result.mode==='langchain'?result.mode:null;
 const cliHint=isCliProviderName(result.provider)||Boolean(result.effort)||(active?.mode==='cli'&&(!result.provider||isCliProviderName(result.provider)));
 const resolvedMode=explicitMode||(result.ownModel===false?'langchain':result.ownModel===true?(cliHint?'cli':'byom'):(active?.mode||(cliHint?'cli':'langchain')));
 if(resolvedMode==='cli'){
  const eff=result.effort||result.thinking||active?.effort;
  return `${result.provider||active?.provider||'Local CLI'} · ${modelText}${eff?` · ${eff} effort`:''} · local CLI · ${tokens} tokens${weekPart}`;
 }
 if(resolvedMode==='byom'){
  return `Your ${result.provider||active?.provider||'connected'} model · ${modelText} · ${tokens} tokens${weekPart}`;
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
  'data-am-refresh','data-am-use-byom','data-am-use-langchain','data-am-remove','data-am-reload','data-am-openrouter',
  'data-asw-provider','data-asw-model','data-asw-effort','data-asw-refresh',
  'data-nav',
 ]){
  if(a.hasAttribute(attr)){
   const v=a.getAttribute(attr);
   return v?`[${attr}="${escAttr(v)}"]`:`[${attr}]`;
  }
 }
 const form=a.closest?.('form');
 if(form&&root.contains(form)&&a.name){
  const fAttr=form.hasAttribute('data-am-model')?'[data-am-model]':form.hasAttribute('data-am-key')?'[data-am-key]':'form';
  return `${fAttr} [name="${escAttr(a.name)}"]`;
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
  return '<div class="asw-bar is-signed-out"><p class="asw-signed-out-copy">Sign in to choose a local CLI provider, connected model, or Gemini backup.</p><a class="button small primary" href="#account" data-nav="account">Sign in</a></div>';
 }
 if(phase==='error'&&!data){
  return `<div class="asw-bar is-error"><p class="asw-feedback is-error" role="alert">${esc(error||'Could not load AI providers.')}</p><button type="button" class="button small" data-asw-refresh>Retry</button></div>`;
 }
 if(!data)return '';
 const active=data.active||{mode:'langchain'};
 const cliList=data.localCliEnabled&&Array.isArray(data.cliProviders)?data.cliProviders:[];
 const selectedKey=active.mode==='cli'?`cli:${active.provider||''}`:active.mode==='byom'?'byom':'langchain';
 const selectedCli=active.mode==='cli'?cliList.find(p=>p.id===active.provider)||null:null;
 const byomConnected=data.byom?.connected||null;
 const byomUsable=Boolean(byomConnected)&&data.byom?.available!==false;
 const lcConfigured=Boolean(data.langchain?.configured);
 let pillDot='is-mut',pillText='Not configured';
 if(active.mode==='cli'&&selectedCli){
  const m=cliStatusMeta(selectedCli);
  pillDot=m.dot;
  pillText=m.label+(selectedCli.version?` · v${selectedCli.version}`:'');
 }else if(active.mode==='byom'){
  pillDot=byomUsable?'is-ready':'is-warn';
  pillText=byomUsable?'BYOM connected':byomConnected?'Credential key unavailable':'No model connected';
 }else{
  pillDot=lcConfigured?'is-ready':'is-mut';
  pillText=lcConfigured?'Backup ready':'Backup unconfigured';
 }
 const byomAvailable=data.byom?.available!==false;
 const byomOption=byomConnected
  ?`<option value="byom" ${selectedKey==='byom'?'selected':''} ${!byomUsable?'disabled':''}>BYOM · ${esc(byomConnected.label||byomConnected.provider||'Connected')}${byomUsable?'':' — Credential key unavailable'}</option>`
  :`<option value="byom" ${selectedKey==='byom'?'selected':''} disabled>${byomAvailable?'BYOM — Not connected (connect in Account)':'BYOM — Credential key unavailable'}</option>`;
 const lcOption=`<option value="langchain" ${selectedKey==='langchain'?'selected':''} ${!lcConfigured?'disabled':''}>LangChain (Gemini API backup)${lcConfigured?'':' — Not configured on this server'}</option>`;
 const providerOptions=[
  ...cliList.map(cli=>{
   const m=cliStatusMeta(cli),val=`cli:${cli.id}`,sel=selectedKey===val;
   const suffix=cli.usable?'':` — ${m.label}`;
   return `<option value="${esc(val)}" ${sel?'selected':''} ${!cli.usable&&!sel?'disabled':''}>${esc(cli.label+suffix)}</option>`;
  }),
  ...(byomOption?[byomOption]:[]),
  lcOption,
 ].join('');

 let modelOptions='',modelDisabled=Boolean(busy);
 if(active.mode==='cli'&&selectedCli){
  const models=Array.isArray(selectedCli.models)?selectedCli.models.slice():[];
  const curModel=active.model??models[0]?.id??'';
  if(!models.some(m=>m.id===curModel))models.push({id:curModel,label:curModel||'Default model'});
  modelOptions=models.map(m=>`<option value="${esc(m.id)}" ${m.id===curModel?'selected':''}>${esc(m.label||m.id||'Default model')}</option>`).join('');
  if(!selectedCli.usable)modelDisabled=true;
 }else if(active.mode==='byom'){
  const m=data.byom?.connected?.model||active.model||(data.byom?.connected?'Connected model':'No model connected');
  modelOptions=`<option value="${esc(m)}" selected>${esc(m)}</option>`;
  modelDisabled=true;
 }else{
  const m=data.langchain?.model||active.model||'gemini-3.1-flash-lite';
  modelOptions=`<option value="${esc(m)}" selected>${esc(m)}</option>`;
  modelDisabled=true;
 }

 const efforts=active.mode==='cli'&&Array.isArray(selectedCli?.efforts)&&selectedCli.efforts.length?selectedCli.efforts:[];
 const showEffort=efforts.length>0;
 const curEffort=active.effort||efforts[0]||'low';
 const effortOptions=(showEffort?efforts:['low']).map(e=>`<option value="${esc(e)}" ${e===curEffort?'selected':''}>${esc(effortLabel(e))}</option>`).join('');
 const effortDisabled=Boolean(busy)||!showEffort||!selectedCli?.usable;

 const unusableClis=cliList.filter(c=>!c.usable);
 const hintItems=[
  ...unusableClis.map(c=>{
   const m=cliStatusMeta(c);
   return `<span class="asw-hint-item"><span class="am-dot ${m.dot}" aria-hidden="true"></span><strong>${esc(c.label)}</strong> <span>${esc(m.label)}</span> · <code>${esc(cliHintText(c))}</code></span>`;
  }),
  ...(!byomUsable&&(!byomAvailable||byomConnected)?['<span class="asw-hint-item"><span class="am-dot is-warn" aria-hidden="true"></span><strong>BYOM</strong> <span>Unavailable</span> · <span>Credential key unavailable</span></span>']:[]),
  ...(!lcConfigured?['<span class="asw-hint-item"><span class="am-dot is-mut" aria-hidden="true"></span><strong>LangChain backup</strong> <span>Unavailable</span> · <span>Not configured on this server</span></span>']:[]),
 ];
 const hintsHtml=hintItems.length?`<div class="asw-hints">${hintItems.join('')}</div>`:'';

 const feedbackHtml=busy==='saving'?'<p class="asw-feedback" role="status"><span class="pb-shimmer-text">Updating AI provider…</span></p>'
  :busy==='refreshing'?'<p class="asw-feedback" role="status"><span class="pb-shimmer-text">Re-checking local CLIs…</span></p>'
  :error?`<p class="asw-feedback is-error" role="alert">${esc(error)}</p>`
  :notice?`<p class="asw-feedback is-ok" role="status">${esc(notice)}</p>`
  :'';

 return `<section class="asw-bar" aria-label="AI provider switcher">
  <div class="asw-head">
   <div class="asw-head-left">
    <span class="asw-eyebrow">AI Provider</span>
    <span class="asw-pill"><span class="am-dot ${pillDot}" aria-hidden="true"></span><span>${esc(pillText)}</span></span>
   </div>
   ${data.localCliEnabled?`<button type="button" class="button small asw-refresh" data-asw-refresh aria-label="Re-check CLI providers" ${busy?'disabled':''}>${busy==='refreshing'?'Checking…':'↻ Refresh'}</button>`:''}
  </div>
  <div class="asw-grid">
   <label class="asw-field is-wide"><span>Provider</span><select id="asw-provider" data-asw-provider ${busy?'disabled':''}>${providerOptions}</select></label>
   <label class="asw-field${showEffort?'':' is-wide'}"><span>Model</span><select id="asw-model" data-asw-model ${modelDisabled?'disabled':''}>${modelOptions}</select></label>
   <label class="asw-field" ${showEffort?'':'hidden'}><span>Effort</span><select id="asw-effort" data-asw-effort ${effortDisabled?'disabled':''}>${effortOptions}</select></label>
  </div>
  ${hintsHtml}${feedbackHtml}
 </section>`;
}
