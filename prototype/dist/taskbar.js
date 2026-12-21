// Desktop pill navigation. Every route maps to exactly one item (NAV_OWNER); that item alone carries
// aria-current="page". Home is owned by the brand link, Account by the profile button (both outside #navigation).
export const NAV_OWNER={overview:'overview',team:'team',matchup:'matchup',players:'players',lab:'lab',standings:'league',transactions:'league',draft:'league',leagues:'league',commish:'league',admin:'league',home:'home',account:'account',setup:'home'};
const LEAGUE_LINKS=[['standings','Standings','Records, points and rosters'],['transactions','Transactions','Adds, drops, waivers, trades'],['draft','Draft room','Shared picks and private queues'],['leagues','League hub','Chat and membership'],['commish','League settings','Schedule and commissioner tools']];
export function taskbarNavigation(page){
 const owner=NAV_OWNER[page]||page,cur=id=>owner===id?' class="is-current" aria-current="page"':'';
 const direct=[['overview','Overview'],['team','My team'],['matchup','Matchup'],['players','Players'],['lab','Projections']].map(([id,title])=>`<a href="#${id}" data-nav="${id}"${cur(id)}>${title}</a>`).join('');
 const inLeague=owner==='league';
 return direct+`<details class="taskbar-menu${inLeague?' is-current':''}" data-taskbar-group="league"><summary${inLeague?' aria-current="page"':''}>League<svg class="taskbar-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary><div class="taskbar-popover">${LEAGUE_LINKS.map(([id,name,description])=>`<a href="#${id}" data-nav="${id}"${id===page?' class="is-current"':''}><strong>${name}</strong><small>${description}</small></a>`).join('')}</div></details>`;
}
// Brand and profile button carry the current marker for the two routes that live outside #navigation.
export function syncNavOwners(page){
 const owner=NAV_OWNER[page]||page;
 const mobile=typeof matchMedia==='function'&&matchMedia('(max-width:900px)').matches;
 const brand=document.querySelector('.dashboard-brand');
 if(brand){if(owner==='home')brand.setAttribute?.('aria-current','page');else brand.removeAttribute?.('aria-current')}
 const avatar=document.querySelector('.op-avatar:not(.static)');
 if(avatar){if(owner==='account'&&!mobile)avatar.setAttribute?.('aria-current','page');else avatar.removeAttribute?.('aria-current')}
 const nav=document.querySelector?.('#navigation');
 if(nav&&nav.querySelectorAll){
  for(const el of nav.querySelectorAll('[aria-current="page"]'))if(mobile)el.removeAttribute('aria-current');
  if(!mobile&&owner!=='home'&&owner!=='account'){
   const target=owner==='league'?nav.querySelector('.taskbar-menu>summary'):nav.querySelector(`a[data-nav="${owner}"]`);
   target?.setAttribute?.('aria-current','page');
  }
 }
}
const groups=()=>[...document.querySelectorAll('.taskbar-menu')];
function closeOthers(keep){for(const g of groups())if(g!==keep)g.open=false;}
if(typeof document!=='undefined'&&document.addEventListener){
document.addEventListener('toggle',e=>{if(e.target.matches?.('.taskbar-menu')&&e.target.open){closeOthers(e.target);document.dispatchEvent(new Event('gridiron:overlay'))}},true);
document.addEventListener('pointerout',e=>{const group=e.target.closest?.('.taskbar-menu');if(group&&innerWidth>1200&&matchMedia('(hover:hover)').matches&&!group.contains(e.relatedTarget)&&!group.contains(document.activeElement))group.open=false;});
document.addEventListener('click',e=>{if(!e.target.closest('.taskbar-menu')||e.target.closest('[data-nav]'))closeOthers(null)});
document.addEventListener('focusin',e=>{if(!e.target.closest?.('.taskbar-menu'))closeOthers(null)});
document.addEventListener('keydown',e=>{const group=e.target.closest?.('.taskbar-menu');if(e.key==='Escape'){const open=groups().find(g=>g.open);if(open){e.preventDefault();closeOthers(null);open.querySelector('summary').focus()}return;}if(!group||!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();group.open=true;const items=[...group.querySelectorAll('a')],at=items.indexOf(document.activeElement),next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(at+1)%items.length:(at-1+items.length)%items.length;items[next]?.focus();});
}
