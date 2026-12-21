// A brand reveal, once per tab session. Reloads, iframes, reduced-motion and pb-motion=off never play it.
function revealOnInitialOpen(){
 if(typeof sessionStorage==='undefined')return;
 const key='playbook-opening-reveal';
 try{const seen=sessionStorage.getItem(key)==='seen';sessionStorage.setItem(key,'seen');if(seen)return;}catch{return;}
 const navigation=performance.getEntriesByType('navigation')[0];
 const inFrame=typeof window!=='undefined'&&window!==window.top;
 let prefOff=false;
 try{prefOff=typeof localStorage!=='undefined'&&localStorage.getItem('pb-motion')==='off'}catch{}
 const attrOff=typeof document!=='undefined'&&document.documentElement?.dataset?.motion==='off';
 if(navigation?.type==='reload'||inFrame||prefOff||attrOff||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 const node=document.createElement('div');node.className='brand-reveal';node.setAttribute('aria-hidden','true');
 node.innerHTML=`<div class="brand-reveal-lockup"><svg class="brand-reveal-mark" viewBox="0 0 160 160" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><g class="brand-reveal-orbits"><path d="M80 22a58 58 0 0 1 58 58"/><path d="M130 110a58 58 0 0 1-100 0"/><path d="M22 80a58 58 0 0 1 29-50"/></g><g class="brand-reveal-streaks"><path d="M17 92C39 29 52 132 108 49s66 26 14 35"/><path d="M27 53c72 63 80-12 108 27"/></g><g class="brand-reveal-football" transform="rotate(-25 80 80)"><path class="brand-reveal-outline" d="M18 80Q80 4 142 80Q80 156 18 80Z"/><path class="brand-reveal-laces" d="M48 80h64M60 69v22M74 69v22M88 69v22M102 69v22"/></g></svg><span class="brand-reveal-word">Playbook</span></div>`;
 document.body.append(node);const timer=setTimeout(()=>node.remove(),1100);
 addEventListener('pagehide',()=>{clearTimeout(timer);node.remove()},{once:true});
}
revealOnInitialOpen();
