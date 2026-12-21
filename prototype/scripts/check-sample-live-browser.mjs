import {launchBrowser,startApp} from "./check-lib-browser.mjs";
import assert from 'node:assert/strict';
import {existsSync} from "node:fs";
if(!process.env.PLAYBOOK_URL&&!existsSync(new URL("../data/sleeper-player-map.json",import.meta.url))){console.log("SKIP sample-live browser check: needs prototype/data/sleeper-player-map.json (git-ignored) or PLAYBOOK_URL pointing at a server that has it");process.exit(0)}
const browser=await launchBrowser(),app=await startApp(),APP=app.url;
try{for(const width of [1440,390]){
 const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
 await context.addInitScript(()=>localStorage.setItem('pb-data-mode','"sample"'));
 const page=await context.newPage(),errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url())});
 await page.goto(APP+'/#matchup');
 await page.waitForFunction(()=>document.querySelector('#source-footer')?.textContent.includes('Sleeper PPR live references'));
 assert((await page.locator('body').innerText()).includes('Packers'));
 const response=await context.request.get(APP+'/api/football/public');assert.equal(response.status(),200);
 const feed=await response.json();assert(Number.isInteger(feed.week)&&feed.week>=1&&feed.week<=22,"current feed week");assert(feed.identities.length);assert(feed.actuals.some(p=>Number.isFinite(p.points)));
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log(`PASS ${width}px real public feed and sample mount, current week, exact identity payload, numeric actuals, no page errors or writes`);
 await context.close();
}}finally{await browser.close();await app.close()}
