// OpenRouter sends the browser here with ?code=…. The session cookie is SameSite=Strict, so it
// is not sent on that cross-site redirect; this same-origin request finishes the exchange.
const status=document.getElementById('status');
const code=new URLSearchParams(location.search).get('code');
history.replaceState(null,'',location.pathname); // keep the one-time code out of history
if(!code){status.textContent='OpenRouter did not return a sign-in code. Start again from Account.';}
else fetch('/api/assistant/connect/openrouter/complete',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({code})})
 .then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw Error(b.error||'Sign-in failed.');status.textContent='Connected. Returning to Account…';setTimeout(()=>location.replace('/#account'),900)})
 .catch(e=>{status.textContent=e.message+' You can try again from Account.'});
