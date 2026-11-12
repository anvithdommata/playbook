import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {collectYahooPages} from '../backend/live-automation.mjs';
const model=fileURLToPath(new URL('../../../NFL Predictions/',import.meta.url));
const audited=JSON.parse(readFileSync(model+'communication/yahoo-adapter-20261029/audited-contract.json','utf8'));
const browser=await chromium.launch({executablePath:process.env.PLAYBOOK_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{
 const page=await browser.newPage();let mode='complete';
 await page.route('https://football.fantasysports.yahoo.com/**',route=>{
  const offset=Number(new URL(route.request().url()).searchParams.get('count'));
  const cells=audited.headers.map((_,i)=>i===2?`<a href="https://sports.yahoo.com/nfl/players/${offset+1}">Synthetic fixture</a>`:i===7?'0':'');
  const html=`<select name="status"><option value="T">All Taken Players</option></select><select name="stat1"><option value="S_W_8">Week 8</option></select><table><thead><tr><th colspan="25">Grouped fixture header</th></tr><tr>${audited.headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody><tr>${cells.map(c=>`<td>${c}</td>`).join('')}</tr></tbody></table>${offset===0?`<a href="?status=T&pos=O&stat1=${mode==='scope'?'S_W_9':'S_W_8'}&count=25">Next 25</a>`:mode==='missingHref'?'<a>Next 25</a>':''}`;
  return route.fulfill({contentType:'text/html',body:html});
 });
 const url='https://football.fantasysports.yahoo.com/f1/123/players?status=T&pos=O&stat1=S_W_8&count=0';
 const result=await collectYahooPages(page,url);assert.equal(result.pages,2);assert.equal(result.rows.length,2);assert.equal(result.rows[0].cells[7],'0');assert.equal(result.context.issuedAt,null);
 await assert.rejects(collectYahooPages(page,url,{maxPages:1}),/limit/);
 await assert.rejects(collectYahooPages(page,url.replace('S_W_8','S_S_2026')),/scope/);
 mode='scope';await assert.rejects(collectYahooPages(page,url),/scope/);
 mode='missingHref';await assert.rejects(collectYahooPages(page,url),/missing href/);
 const snapshot={...result,provider:'Synthetic DOM fixture ONLY',pointsNormalized:false,season:2026,week:8,startedAt:result.observedAt};
 const payload={snapshot,contract:audited};
 const check=spawnSync(model+'.venv/Scripts/python.exe',['-c',`import json,sys
from yahoo_source_adapter import adapt
p=json.load(sys.stdin); s=p['snapshot']; m=p['contract']; cut=s['observedAt']
c=[{'id':'fixture','team':'TEST','position':'WR','sleeperId':'fixture-s1'}]
x=[{'provider':'sleeper','providerId':'fixture-s1','yahooPlayerId':'1','team':'TEST','position':'WR','verifiedAt':cut,'evidence':'synthetic fixture only'}]
r=adapt(c,s,m,x,cut)
assert r['summary']['referenceReady']==1, r['summary']
assert r['players'][0]['reference']['value']==0
assert r['players'][0]['modelReady'] is False
assert adapt(c,s,m,[],cut)['summary']['referenceReady']==0
s['rows'][0]['cells'][7]='–'
assert adapt(c,s,m,x,cut)['summary']['referenceReady']==0
s['context']['kind']='pregame_projection'
assert 'CAPTURE_CONTEXT_MISMATCH' in adapt(c,s,m,x,cut)['players'][0]['reference']['reasons']
print('PASS collector -> adapter: audited leaf schema, exact zero, missing values, missing crosswalk, horizon mismatch')`],{cwd:model,input:JSON.stringify(payload),encoding:'utf8'});
 assert.equal(check.status,0,check.stderr||check.stdout);console.log(check.stdout.trim());
 console.log('PASS DOM pagination completeness, changed scope, wrong horizon, missing Next href; all requests intercepted');
}finally{await browser.close()}
