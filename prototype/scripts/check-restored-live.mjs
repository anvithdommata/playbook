import {chromium} from 'playwright-core';
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const out='research/restored-live-captures';await mkdir(out,{recursive:true});
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{for(const width of [1440,390]){
 const context=await browser.newContext({viewport:{width,height:960},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:4173/?demo=live#matchup');
 await page.locator('.nfl-duel').first().waitFor();
 await page.locator('.nfl-game').waitFor({timeout:25000});
 assert.equal(await page.locator('.nfl-duel').first().locator(':scope > .nfl-duel-row').count(),7);
 assert.equal(await page.locator('.nfl-duel').first().locator('.nfl-person').count(),14);
 assert(await page.locator('.nfl-match-header').innerText().then(t=>t.includes('Carolina Panthers')&&t.includes('Green Bay Packers')));
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.screenshot({path:`${out}/matchup-${width}.png`,fullPage:true});
 await page.locator('.nfl-person').first().click();await page.locator('dialog[open]').waitFor();
 await page.getByRole('button',{name:'Close player card',exact:true}).click();assert.equal(await page.locator('dialog[open]').count(),0);
 await page.evaluate(()=>location.hash='team');await page.locator('.nfl-roster-row').first().waitFor();
 const first=page.locator('[name=slot0]'),before=await first.inputValue();
 await page.locator('[data-sample=swap]').first().click();assert.notEqual(await first.inputValue(),before);
 const after=await first.inputValue();await page.reload();await first.waitFor();assert.equal(await first.inputValue(),after);
 await page.screenshot({path:`${out}/team-${width}.png`,fullPage:true});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
 console.log(`PASS ${width}px direct live URL, real game feed, mirrored starters, card close, swap/reload, no page errors/overflow`);
 await context.close();
}}finally{await browser.close()}
