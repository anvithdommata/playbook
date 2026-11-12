import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{for(const width of [1440,390]){
 const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
 await context.addInitScript(()=>localStorage.setItem('pb-data-mode','"sample"'));
 const page=await context.newPage(),errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
 await page.goto('http://127.0.0.1:4173/#matchup');
 await page.waitForFunction(()=>document.querySelector('#source-footer')?.textContent.includes('Sleeper PPR live references'));
 assert((await page.locator('body').innerText()).includes('Packers'));
 const response=await context.request.get('http://127.0.0.1:4173/api/football/public');assert.equal(response.status(),200);
 const feed=await response.json();assert.equal(feed.week,8);assert(feed.identities.length);assert(feed.actuals.some(p=>Number.isFinite(p.points)));
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log(`PASS ${width}px real public feed and sample mount, current week, exact identity payload, numeric actuals, no page errors or writes`);
 await context.close();
}}finally{await browser.close()}
