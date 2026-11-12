import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try {for(const width of [1440,390]){
 const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage(),errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes.push(r.url())});
 await page.addInitScript(()=>{if(!localStorage.getItem('fixture-test')){localStorage.setItem('pb-data-mode','"sample"');localStorage.setItem('pb-sample-workspace-v1',JSON.stringify({syndicate:{roster:['allen'],lineup:['allen']}}));localStorage.setItem('unrelated-test','keep');localStorage.setItem('fixture-test','1')}});
 await page.goto('http://127.0.0.1:4173/#team');await page.locator('[name=slot0]').waitFor();
 for(const [key,team] of [['syndicate','CAR'],['dynasty','GB']]){
 await page.evaluate(async key=>{const a=await import('/app.js');a.state.league=key;a.navigate('team')},key);
 await page.locator('[name=slot0]').waitFor();
 const verify=await page.evaluate(async({key,team})=>{const {SAMPLE_KEY}=await import('/sample-workspace.js');const {importedSampleCatalog:c}=await import('/sample-catalog.js');const s=JSON.parse(localStorage.getItem(SAMPLE_KEY))[key];return {pure:s.roster.every(id=>c.find(p=>p.id===id)?.team===team),opposite:s.other.every(id=>c.find(p=>p.id===id)?.team===(team==='CAR'?'GB':'CAR')),count:s.lineup.length,other:s.other.length}}, {key,team});assert(verify.pure&&verify.opposite);assert.equal(verify.count,7);assert(verify.other>=7);
 await page.reload();await page.locator('[name=slot0]').waitFor();
 for(const route of ['overview','matchup','standings','leagues','home','team']){await page.evaluate(async({key,route})=>{const a=await import('/app.js');a.state.league=key;a.navigate(route)},{key,route});await page.waitForTimeout(100);if(route==='matchup'){assert.equal(await page.locator('.nfl-duel').first().locator(':scope > .nfl-duel-row').count(),7);assert.equal(await page.locator('.nfl-duel').first().locator(':scope > .nfl-duel-row .nfl-person').count(),14);assert(!/NaN|undefined/.test(await page.locator('.nfl-match-header').innerText()));}}
 }
 assert.equal(await page.evaluate(()=>localStorage.getItem('unrelated-test')),'keep');assert(await page.evaluate(()=>localStorage.getItem('pb-sample-workspace-v1').includes('allen')));assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);console.log(`PASS live server ${width}px both rosters/reload/old storage/opponent/routes/home/no errors/no writes`);await context.close();
}}finally{await browser.close()}
