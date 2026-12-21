import {afterRender} from './render-hooks.js';
import {syncNavOwners} from './taskbar.js';

// Mobile shell: an in-flow bottom tab bar (sticky inside the page, after the footer, so it never covers the
// last content) that reuses the hash routes. Every route maps to exactly one tab; Home has none (brand owns it).
// Presentation only: it reads no data and changes no projection labels.
const tabs=[
 ['matchup','Matchup',['matchup']],
 ['team','My team',['team']],
 ['players','Players',['players']],
 ['standings','League',['standings','transactions','draft','leagues','commish','admin']],
 ['account','More',['account','overview','lab']]
];
const nav=document.createElement('nav');
nav.className='m-tabbar';
nav.setAttribute('aria-label','Primary');
nav.innerHTML=tabs.map(([id,label])=>`<a href="#${id}" data-m-tab="${id}">${label}</a>`).join('');
(document.querySelector('.app-shell')||document.body).append(nav);

const mobileMq=matchMedia('(max-width:900px)');
function sync(){
 const page=(location.hash||'#home').slice(1).split(/[/?]/)[0]||'home';
 const isMobile=mobileMq.matches;
 document.documentElement.classList.toggle('m-has-tabbar',page!=='home');
 for(const a of nav.querySelectorAll('a')){
  const on=tabs.find(t=>t[0]===a.dataset.mTab)[2].includes(page);
  a.classList.toggle('is-current',on);
  if(on&&isMobile)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
 }
 syncNavOwners(page);
}
mobileMq.addEventListener?.('change',sync);
addEventListener('hashchange',sync);
document.addEventListener('gridiron:render',sync);
afterRender(sync);
sync();

// Score slots with nothing supplied render as a quiet text label instead of a giant number or a bar.
const MISSING=/^(not supplied|unavailable|—|-|n\/a)$/i;
function markMissing(){for(const el of document.querySelectorAll('.nfl-header-score strong,.nfl-match-team strong,.ghost-preview-grid strong,.op-stat strong'))el.classList.toggle('is-missing',MISSING.test(el.textContent.trim()))}
afterRender(markMissing);

// The league switcher can truncate on narrow headers: expose the full name as tooltip + accessible label.
function syncLeagueTitle(){const cur=document.getElementById('league-current'),sum=cur?.closest('summary');if(!sum)return;const name=cur.textContent.trim();if(sum.title!==name){sum.title=name;sum.setAttribute('aria-label',`Choose league (current: ${name})`)}}
afterRender(syncLeagueTitle);
