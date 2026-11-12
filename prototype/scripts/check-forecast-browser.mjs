import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {Browser} from 'file:///C:/Users/anvit/.codex/skills/design-taste-frontend/scripts/lib/cdp.mjs';
const server=http.createServer(async(req,res)=>{try{const file=path.resolve('prototype/dist','.'+req.url);if(!file.startsWith(path.resolve('prototype/dist')+path.sep))throw Error();res.setHeader('Content-Type','text/javascript');res.end(await readFile(file))}catch{res.end('<html><body><main id="content"></main></body></html>')}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await Browser.launch();
try{const page=await browser.newPage({width:390,height:844});await page.goto(`http://127.0.0.1:${server.address().port}/`);
const result=await page.eval(async()=>{
 const p={id:'a',sleeperId:'1',name:'Fixture Player',position:'RB',pos:'RB',team:'BUF'},member={id:'u',label:'Fixture',roster:['a'],faab:100};
 const d={members:[member],catalog:{a:'RB'},lineup:[{slot:'RB1',player:'a'}],teamLineups:[],startingSlots:{RB1:['RB']},slots:{RB1:['RB']},reserveSlots:{IR1:['RB']},roster:['a'],trades:[],lock:Date.now()+100000};
 const feed={provider:'ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)',season:2026,week:8,retrievedAt:'2026-10-29T10:00:00Z',projections:[{id:'1',season:2026,week:8,team:'BUF',position:'RB',points:0}],games:[],articles:[]};
 window.fetch=async url=>({ok:true,json:async()=>url.includes('workspace')?d:url.endsWith('season')?{year:2026,playerScores:{},schedule:[]}:url.endsWith('catalog')?{players:[p]}:url.endsWith('football')?feed:[]});
 const {savedFantasyPage}=await import('/saved-fantasy.js');document.querySelector('#content').innerHTML=await savedFantasyPage('team',{id:'x',name:'Fixture'},member,[],8);
 const select=document.querySelector('#saved-stat-view');select.value='projection';select.dispatchEvent(new Event('change',{bubbles:true}));
 const roster=document.querySelector('#content').textContent;
 const {openPlayerCard}=await import('/player-card.js');
 openPlayerCard({players:[p],d,season:{year:2026},samples:[],week:8,league:{id:'x',name:'Fixture'},user:member},'a',(title,html)=>{document.body.insertAdjacentHTML('beforeend','<dialog id="saved-dialog"><button data-native-close>X</button><div class="saved-dialog-error"></div>'+html+'</dialog>');document.querySelector('dialog').showModal()},async route=>route==='/football'?feed:[]);
 await new Promise(r=>setTimeout(r,20));document.querySelector('[data-player-tab="Projections"]').click();const card=document.querySelector('#player-tab-panel').textContent;
 document.querySelector('[data-native-close]').click();return {roster,card,closed:!document.querySelector('dialog').open};
});assert.match(result.roster,/Complete total: 0.0/);assert.match(result.roster,/1\/1 starting slots covered/);assert.match(result.card,/0.0/);assert.match(result.card,/Provider updateTime unavailable/);assert(result.closed);console.log('PASS 390px real browser roster projection selector, player-card projection tab and close; fixtures only');
}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r))}
