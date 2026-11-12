// Account → "Your AI model": connect your own model for the assistant, and see your share of
// Playbook's allowance. API keys are sent once over the same-origin API and never shown again.
import {machine} from './state-machine.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ID='assistant-model-panel';
// idle ─load─▶ loading ─▶ ready | signed-out | failed; ready ─save─▶ saving ─▶ ready (error kept in `message`).
const panel=machine('idle',{idle:{load:'loading'},loading:{ok:'ready',out:'signed-out',fail:'failed'},ready:{save:'saving',load:'loading'},saving:{ok:'ready'},'signed-out':{load:'loading'},failed:{load:'loading'}},()=>paint());
let data=null,status=null,message='',tone='';

const post=async(path,body={})=>{const r=await fetch('/api'+path,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(body)});const b=await r.json().catch(()=>({}));if(!r.ok)throw Error(b.error||'Request failed');return b};
const n=v=>Number(v||0).toLocaleString();
function meter(label,w){if(!w||w.used===undefined)return '';const pct=w.limit?Math.min(100,Math.round(w.used/w.limit*100)):0;return `<div class="am-meter"><div class="am-meter-top"><span>${label}</span><span>${n(w.remaining)} of ${n(w.limit)} left</span></div><div class="am-bar" role="progressbar" aria-label="${label} used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div></div>`}

function html(){
 const head=`<div class="am-head"><span class="eyebrow">Assistant</span><h2>Your AI model</h2></div>`;
 if(panel.is('idle','loading'))return head+'<div class="op-skel" style="height:96px;border-radius:14px"></div>';
 if(panel.is('signed-out'))return head+'<p class="source-note">Sign in to connect a model.</p>';
 if(panel.is('failed'))return head+`<p class="source-note">${esc(message||'Model settings are unavailable right now.')}</p><button type="button" class="button small" data-am-reload>Retry</button>`;
 const c=data.connected,busy=panel.is('saving');
 const allowance=status?.tokens&&!c?`<div class="am-allowance"><p>Playbook’s shared model gives each person 1/${status.tokens.share} of the owner’s budget.</p>${meter('This 5 hours',status.tokens.fiveHour)}${meter('This week',status.tokens.week)}</div>`:'';
 const note=message?`<p class="am-note ${tone}" role="${tone==='is-error'?'alert':'status'}">${esc(message)}</p>`:'';
 if(c)return head+`<div class="am-connected"><span class="am-dot" aria-hidden="true"></span><div><strong>${esc(c.label)} connected</strong><p>${c.source==='oauth'?'Signed in with OpenRouter':'API key '+esc(c.hint)} · the assistant now uses your model and your quota. Playbook limits don’t apply.</p></div></div>
  <form class="am-form" data-am-model><label>Model<input name="model" value="${esc(c.model)}" maxlength="80" autocomplete="off" spellcheck="false" required></label><div class="am-actions"><button class="button small" ${busy?'disabled':''}>Save model</button><button type="button" class="button small" data-am-remove ${busy?'disabled':''}>Disconnect</button></div></form>${note}`;
 const providers=data.providers||{};
 return head+`<p class="am-lede">Use your own Gemini, OpenAI, Anthropic or OpenRouter account for the assistant. Same fantasy-only rules and confirm-before-change; your provider bills you directly.</p>${allowance}
  <div class="am-or"><button type="button" class="button primary" data-am-openrouter ${busy||!data.available?'disabled':''}>Sign in with OpenRouter</button><small>Opens OpenRouter to approve a key for Playbook. Works with your OpenRouter credits.</small></div>
  <form class="am-form" data-am-key><label>Provider<select name="provider">${Object.entries(providers).map(([id,p])=>`<option value="${esc(id)}" data-model="${esc(p.defaultModel||'')}" data-hint="${esc(p.keyHint)}">${esc(p.label)}</option>`).join('')}</select></label>
  <label>Model<input name="model" maxlength="80" autocomplete="off" spellcheck="false" placeholder="${esc(Object.values(providers)[0]?.defaultModel||'model name')}"></label>
  <label>API key<input name="apiKey" type="password" autocomplete="off" spellcheck="false" required placeholder="${esc(Object.values(providers)[0]?.keyHint||'')}"></label>
  <div class="am-actions"><button class="button small" ${busy||!data.available?'disabled':''}>${busy?'Saving…':'Save key'}</button></div></form>
  ${data.available?'':'<p class="am-note is-error">The server owner needs to set PLAYBOOK_CREDENTIAL_KEY before keys can be saved.</p>'}
  <p class="source-note">Keys are encrypted on the server and never shown again. ChatGPT Plus, Claude Pro and the Gemini app can’t be connected: those subscriptions have no sign-in for other apps. Use an API key or OpenRouter instead.</p>${note}`;
}
function paint(){const el=document.getElementById(ID);if(!el)return;const next=html();if(el.dataset.html!==next){el.innerHTML=next;el.dataset.html=next}}
async function fetchData(){const r=await fetch('/api/assistant/model',{credentials:'same-origin'});if(r.status===401)return false;const b=await r.json();if(!r.ok)throw Error(b.error);data=b;status=await fetch('/api/assistant/status',{credentials:'same-origin'}).then(x=>x.ok?x.json():null).catch(()=>null);return true}
async function load(){
 if(!panel.send('load'))return;message='';
 try{panel.send(await fetchData()?'ok':'out')}catch(e){message=e.message;panel.send('fail')}
}
// Save something, then refresh what is shown. The panel stays usable if the refresh fails.
async function act(fn,ok){if(!panel.send('save'))return;message='';tone='';try{await fn();message=ok;tone='is-ok';await fetchData().catch(()=>{})}catch(e){message=e.message;tone='is-error'}panel.send('ok')}

document.addEventListener('submit',e=>{
 const f=e.target;if(!f.closest?.('#'+ID))return;e.preventDefault();const b=Object.fromEntries(new FormData(f));
 if(f.matches('[data-am-key]'))act(()=>post('/assistant/model',b),'Connected. Your next assistant question uses this model.');
 if(f.matches('[data-am-model]'))act(()=>post('/assistant/model/settings',b),'Model updated.');
});
document.addEventListener('click',e=>{
 const t=e.target;if(!t.closest?.('#'+ID))return;
 if(t.closest('[data-am-remove]'))act(()=>post('/assistant/model/remove'),'Disconnected. The assistant uses Playbook’s shared model again.');
 if(t.closest('[data-am-reload]'))load();
 if(t.closest('[data-am-openrouter]'))act(async()=>{const {url}=await post('/assistant/connect/openrouter');location.assign(url)},'Opening OpenRouter…');
});
document.addEventListener('change',e=>{const s=e.target;if(!s.matches?.(`#${ID} select[name=provider]`))return;const o=s.selectedOptions[0],f=s.form;f.model.placeholder=o.dataset.model||'Model name from your provider';f.apiKey.placeholder=o.dataset.hint||''});

function ensure(){
 if(document.documentElement.dataset.page!=='account')return;
 const host=document.getElementById('platform-page');if(!host||host.querySelector('#'+ID)||!host.children.length||/Loading Playbook/.test(host.textContent.slice(0,40)))return;
 host.insertAdjacentHTML('beforeend',`<section class="panel" id="${ID}" aria-live="polite"></section>`);
 paint();load();
}
let raf=0;new MutationObserver(()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(ensure)}).observe(document.getElementById('content'),{childList:true,subtree:true});
ensure();
