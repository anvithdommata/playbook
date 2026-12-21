import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try{for(const width of [1440,768,390]){
 const context=await browser.newContext({viewport:{width,height:960},reducedMotion:'reduce'}),page=await context.newPage();
 await page.goto('http://127.0.0.1:4173/?demo=live#matchup');
 const summary=page.locator('.nfl-projection-details summary');await summary.waitFor();
 await summary.focus();await page.keyboard.press('Enter');assert(await summary.locator('..').evaluate(el=>el.open));
 assert((await summary.locator('..').innerText()).includes('0% time remaining'));
 const colors=await page.locator('.nfl-duel').first().locator('.nfl-duel-slot').evaluateAll(es=>es.slice(0,4).map(e=>getComputedStyle(e).color));
 assert.notEqual(colors[0],colors[1]);assert.notEqual(colors[1],colors[3]);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('button.op-avatar').click();await page.locator('.op-menu [data-theme-toggle]').click();assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
 assert(await summary.evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=12));
 await page.evaluate(()=>location.hash='team');await page.locator('.nfl-lineup-form').waitFor();
 assert(await page.locator('[name=slot0]').evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=11));
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log(`PASS ${width}px keyboard projection disclosure, preserved position colors, light/dark, readable controls, no overflow`);
 await context.close();
}}finally{await browser.close()}
