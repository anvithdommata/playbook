// Assistant drawer pieces: charts, "Confirm this change?" cards and the usage line.
// A confirm sends the exact request the server prepared to the normal league endpoint, from the
// user's own session, only after they tap Confirm. The browser only accepts the three league
// paths below, so a reply can never point the button somewhere else.
import {machine} from './state-machine.js';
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

async function confirm(id){
 const c=cards.get(id);if(!c||!ALLOWED.test(c.action.request?.path||''))return;
 if(Date.parse(c.action.expiresAt)<Date.now()){c.state.send('expire');rerender();return}
 if(!c.state.send('confirm'))return;rerender();
 try{
  const r=await fetch('/api'+c.action.request.path,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(c.action.request.body)});
  const body=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(body.error||'The league did not accept this change.');
  c.state.send('ok');document.dispatchEvent(new CustomEvent('playbook:assistant-change',{detail:{kind:c.action.kind}}));
 }catch(e){c.error=e.message+(/changed|refresh/i.test(e.message)?' Ask me again for an updated suggestion.':'');c.state.send('fail')}
 rerender();
}
document.addEventListener('click',e=>{
 const yes=e.target.closest('[data-assistant-confirm]');if(yes){confirm(yes.dataset.assistantConfirm);return}
 const no=e.target.closest('[data-assistant-dismiss]');if(no){const c=cards.get(no.dataset.assistantDismiss);if(c?.state.send('dismiss'))rerender()}
});

const n=v=>Number(v||0).toLocaleString();
/** Line under the input: who answers and what is left of the user's share. */
export function usageLine(status){
 if(!status)return 'Fantasy football only';
 if(status.ownModel)return `Fantasy football only · using your ${status.provider} model (${status.model}) · not counted against Playbook limits`;
 const t=status.tokens;
 if(!t?.fiveHour||t.fiveHour.used===undefined)return `Fantasy football only · ${n(t?.fiveHour?.limit)} tokens per 5 hours, ${n(t?.week?.limit)} per week`;
 return `Fantasy football only · ${n(t.fiveHour.remaining)} of ${n(t.fiveHour.limit)} tokens left this 5 hours · ${n(t.week.remaining)} this week`;
}
