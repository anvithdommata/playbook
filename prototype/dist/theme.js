function syncTheme(){
 const light=document.documentElement.dataset.theme==='light';
 document.querySelectorAll('[data-theme-toggle]').forEach(button=>{const isMenu=button.getAttribute('role')==='menuitem';button.textContent=isMenu?(light?'Theme: Light':'Theme: Dark'):(light?'Dark':'Light');button.setAttribute('aria-label',`Switch to ${light?'dark':'light'} mode`)});
 document.querySelector('meta[name="theme-color"]').content=light?'#f4f4f0':'#0a0a0a';
}
document.addEventListener('click',event=>{if(!event.target.closest('[data-theme-toggle]'))return;const theme=document.documentElement.dataset.theme==='light'?'dark':'light';document.documentElement.dataset.theme=theme;try{localStorage.setItem('playbook-theme',theme)}catch{}syncTheme();document.dispatchEvent(new Event('playbook:theme'))});
document.addEventListener('gridiron:render',syncTheme);
syncTheme();
