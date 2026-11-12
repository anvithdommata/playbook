function syncTheme(){
 const light=document.documentElement.dataset.theme==='light';
 document.querySelectorAll('[data-theme-toggle]').forEach(button=>{button.textContent=light?'Dark':'Light';button.setAttribute('aria-label',`Switch to ${light?'dark':'light'} mode`)});
 document.querySelector('meta[name="theme-color"]').content=light?'#F4EDE0':'#14213D';
}
document.addEventListener('click',event=>{if(!event.target.closest('[data-theme-toggle]'))return;const theme=document.documentElement.dataset.theme==='light'?'dark':'light';document.documentElement.dataset.theme=theme;try{localStorage.setItem('playbook-theme',theme)}catch{}syncTheme();document.dispatchEvent(new Event('playbook:theme'))});
document.addEventListener('gridiron:render',syncTheme);
syncTheme();
