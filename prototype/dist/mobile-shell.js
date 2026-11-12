// Mobile-first user shell: bottom tab bar that reuses existing hash routes.
// Presentation only; it reads no data and changes no projection labels.
const tabs=[
 ['matchup','Matchup','<circle cx="8" cy="12" r="4"/><circle cx="16" cy="12" r="4"/>',['matchup']],
 ['team','My Team','<path d="M4 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1"/><circle cx="10" cy="8" r="3.5"/><path d="M19 8v6M16 11h6"/>',['team']],
 ['players','Players','<circle cx="11" cy="11" r="6.5"/><path d="m16 16 5 5"/>',['players','lab']],
 ['standings','League','<path d="M5 20V10M12 20V4M19 20v-7"/>',['standings','transactions','draft','leagues','commish']],
 ['account','More','<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',['account','overview','admin']]
];
const nav=document.createElement('nav');
nav.className='m-tabbar';nav.setAttribute('aria-label','Primary');
nav.innerHTML=tabs.map(([id,label,icon])=>`<a href="#${id}" data-m-tab="${id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span>${label}</span></a>`).join('');
document.body.append(nav);
function sync(){
 const page=(location.hash||'#home').slice(1).split(/[/?]/)[0];
 document.documentElement.classList.toggle('m-has-tabbar',page!=='home'&&page!=='');
 for(const a of nav.querySelectorAll('a')){
  const tab=tabs.find(t=>t[0]===a.dataset.mTab),on=tab[3].includes(page);
  a.classList.toggle('is-current',on);
  if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
 }
}
addEventListener('hashchange',sync);
document.addEventListener('gridiron:render',sync);
sync();
// Keep the Opero theme sheet last, after sheets other modules append at runtime.
// opero.css then overhaul.css must stay last, in that order.
// Theme layers must stay last, in this order, after stylesheets other modules add at runtime.
const keepThemeLast=()=>{const order=['opero-theme','overhaul-theme','palette-theme'].map(id=>document.getElementById(id)).filter(Boolean);if(!order.length)return;const tail=[...document.head.children].slice(-order.length);if(order.every((el,i)=>tail[i]===el))return;for(const el of order)document.head.append(el)};
new MutationObserver(keepThemeLast).observe(document.head,{childList:true});keepThemeLast();
// Presentation: score slots that say "Unavailable" render as a quiet label instead of a giant number.
const MISSING=/^(unavailable|—|-|n\/a)$/i;
function markMissing(){for(const el of document.querySelectorAll('.nfl-header-score strong,.nfl-match-team strong,.ghost-preview-grid strong,.op-stat strong'))el.classList.toggle('is-missing',MISSING.test(el.textContent.trim()))}
new MutationObserver(()=>{cancelAnimationFrame(markMissing.raf);markMissing.raf=requestAnimationFrame(markMissing)}).observe(document.getElementById('content'),{childList:true,subtree:true,characterData:true});
markMissing();
// The league switcher truncates on narrow headers; expose the full name as tooltip + accessible label.
function syncLeagueTitle(){const cur=document.getElementById('league-current'),sum=cur?.closest('summary');if(!sum)return;const name=cur.textContent.trim();if(sum.title!==name){sum.title=name;sum.setAttribute('aria-label',`Choose league (current: ${name})`)}}
new MutationObserver(syncLeagueTitle).observe(document.getElementById('league-current'),{childList:true,characterData:true,subtree:true});syncLeagueTitle();
