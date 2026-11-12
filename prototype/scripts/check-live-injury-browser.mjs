import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{for(const width of [1440,390]){
 const context=await browser.newContext({viewport:{width,height:960},reducedMotion:'reduce'});
 await context.route('**/api/football/public',async route=>{
  const time=new Date().toISOString(),row={id:'9228',position:'QB',team:'CAR',season:2026,week:8,points:5,injury:'Out',updatedAt:time};
  await route.fulfill({json:{provider:'ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)',season:2026,week:8,retrievedAt:time,identities:[{id:'sl_9228',sleeperId:'9228',position:'QB',team:'CAR'}],actuals:[row],projections:[{...row,injury:null,points:20}],games:[{id:'injury-fixture',state:'in',period:2,clock:'15:00',kickoff:new Date(Date.now()-1800000).toISOString(),teams:[{team:'CAR',score:3},{team:'GB',score:6}]}]}});
 });
 const page=await context.newPage();await page.goto('http://127.0.0.1:4173/?demo=live#matchup');
 const out=page.locator('.nfl-duel').first().locator('.nfl-out-status');await out.waitFor();
 const cell=out.locator('..');assert((await cell.innerText()).includes('5.00'));
 assert((await cell.getAttribute('title')).includes('0%'));
 await page.evaluate(()=>location.hash='team');await page.locator('.nfl-roster-row .nfl-out-status').waitFor();
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log(`PASS ${width}px OUT badge and actual-only live projection in Team/Matchup; intercepted fixture only`);await context.close();
}}finally{await browser.close()}
