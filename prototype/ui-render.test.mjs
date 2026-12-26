import assert from 'node:assert/strict';
// Render the real modules without a browser or external requests. This checks HTML branches and escaping, not layout.
global.document={addEventListener(){},querySelector(){return null;},hidden:true};
const interval=global.setInterval;global.setInterval=()=>0;
const user={id:'a',email:'test@example.test'},league={id:'league',manager:true},members=[{id:'a',label:'Team 1',roster:['allen']},{id:'b',label:'Team 2',roster:['jackson']}],players=[{id:'allen',name:'<script>untrusted</script>',pos:'QB'},{id:'jackson',name:'Second player',pos:'QB'}];
let season=null;
global.fetch=async path=>{
 let data;
 if(path.endsWith('/catalog'))data={players:[],sources:[]};
 else if(path.includes('/workspace?'))data={members,roster:['allen'],catalog:{allen:'QB',jackson:'QB'},slots:{QB:['QB']},config:{kicker:true,defense:true,irSlots:2},lineup:[],lock:null,trades:[],activity:[],blocked:[]};
 else if(path.endsWith('/draft-state'))data={draft:{status:'ACTIVE',picks:[],teams:['a','b'],rounds:1,clock:90,revision:1,deadline:Date.now()+90000},queue:[]};
 else if(path.endsWith('/season'))data=season;
 else if(path.endsWith('/waiver-deadline'))data={deadline:null};
 else if(path.endsWith('/notifications'))data={enabled:true,items:[{id:1,kind:'trade.offer',league:'league',detail:{player:'<script>bad</script>'},created:0,seen:0}]};
 else if(path.endsWith('/board-notes')||path.endsWith('/reports')||path.endsWith('/watchlist'))data=[];
 else if(path.endsWith('/auth/me'))data={user:null,emailDelivery:false};
 else if(path.endsWith('/mfa/status'))data={enabled:false,configured:false,emailDelivery:false};
 else throw Error('Unexpected render request '+path);
 return {ok:true,json:async()=>structuredClone(data)};
};
try{
 const {enginePanel}=await import('./dist/league-engine.js'),{leagueWorkspace}=await import('./dist/league-workspace.js'),{accountSecurity}=await import('./dist/account-security.js');
 const html=await leagueWorkspace(league,user,players);assert.ok(html.includes('data-workspace="lineup"'));assert.ok(html.includes('data-engine-form="draft-pick"'));assert.ok(html.includes('data-engine-form="season-create"'));assert.ok(html.includes('<select name="kicker"><option value="false">Disabled</option><option value="true" selected>Enabled</option></select>'));assert.ok(html.includes('<select name="defense"><option value="false">Disabled</option><option value="true" selected>Enabled</option></select>'));assert.ok(html.includes('name="irSlots" type="number" min="0" max="4" value="2"'));assert.ok(html.includes('&lt;script&gt;untrusted&lt;/script&gt;'));assert.ok(!html.includes('<script>'));assert.equal((html.match(/<form\b/g)||[]).length,(html.match(/<\/form>/g)||[]).length);
 season={year:2026,weeks:1,archived:0,playoffs:0,champion:null,recordBook:{highestTeamScore:null},standings:[{owner:'a',wins:0,losses:0,ties:0,pointsFor:0,pointsAgainst:0}],schedule:[{week:1,home:'a',away:'b',homeScore:null,awayScore:null,stage:'REGULAR'}],history:[],imports:[]};
 const seasonHtml=await enginePanel(league,user,players,members,'all',{kicker:true,defense:false,irSlots:3});assert.ok(seasonHtml.includes('Unavailable / Unavailable'));assert.ok(seasonHtml.includes('data-engine-form="stat-import"'));assert.ok(seasonHtml.includes('data-engine-action="season-export"'));assert.ok(seasonHtml.includes('<select name="kicker"><option value="false">Disabled</option><option value="true" selected>Enabled</option></select>'));assert.ok(seasonHtml.includes('<select name="defense"><option value="false" selected>Disabled</option><option value="true">Enabled</option></select>'));assert.ok(seasonHtml.includes('name="irSlots" type="number" min="0" max="4" value="3"'));
 const security=await accountSecurity(user);assert.ok(security.includes('data-security="change-password"'));assert.ok(security.includes('data-security="mfa/start"'));assert.ok(security.includes('disabled'));assert.ok((await accountSecurity(null)).includes('Email delivery is not connected'));
 const {usageLine,renderDrawerSwitcher}=await import('./dist/assistant-ui.js');
 assert.equal(usageLine(null),'Fantasy football only');
 assert.ok(usageLine({mode:'none',localCliEnabled:true,configured:false,ownModel:false,provider:null,model:null,thinking:null,tokens:null}).includes('connect your AI'));
 assert.equal(usageLine({mode:'none',localCliEnabled:false,configured:false,ownModel:false,provider:null,model:null,thinking:null,tokens:null}),"Fantasy football only · free local answers work · AI analysis isn't available on the hosted site yet");
 assert.ok(usageLine({mode:'cli',provider:'Claude Code',model:'claude-opus-5-6',activeEffort:'high'}).includes('local CLI'));
 assert.ok(usageLine({mode:'langchain',model:'gemini-3.1-flash-lite',tokens:{fiveHour:{limit:50000,used:1000,remaining:49000},week:{limit:500000,used:2000,remaining:498000}}}).includes('49,000 of 50,000'));
 const swHtml=renderDrawerSwitcher({phase:'ready',data:{localCliEnabled:true,active:{mode:'cli',provider:'claude',model:'claude-opus-5-6',effort:'low'},cliProviders:[{id:'claude',label:'<script>bad</script>',models:[{id:'claude-opus-5-6',label:'Opus 5.6'}],efforts:['low'],installed:true,usable:true},{id:'agy',label:'AGY',models:[],efforts:['low'],installed:true,usable:false,auth:'unauthenticated',hint:'Sign in: agy login'}],langchain:{available:false,configured:false,model:'gemini-3.1-flash-lite'}}});
 assert.ok(swHtml.includes('&lt;script&gt;bad&lt;/script&gt;'));assert.ok(!swHtml.includes('<script>'));assert.ok(swHtml.includes('Sign in: agy login'));assert.ok(!swHtml.includes('LangChain'));assert.ok(!swHtml.includes('BYOM'));
 console.log('PASS: actual UI module rendering, shared-draft/native-season/account/assistant-switcher branches, form balance, unavailable scores and escaped untrusted labels/notification details. No visual/browser verification.');
}finally{global.setInterval=interval;}
