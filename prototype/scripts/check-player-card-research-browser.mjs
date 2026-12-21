import {launchBrowser,startApp} from "./check-lib-browser.mjs";
import {mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {existsSync} from "node:fs";
if(!process.env.PLAYBOOK_URL&&!existsSync(new URL("../data/sleeper-player-map.json",import.meta.url))){console.log("SKIP player-card research browser check: needs prototype/data/sleeper-player-map.json (git-ignored) or PLAYBOOK_URL pointing at a server that has it");process.exit(0)}
const dir='research/player-card-captures';await mkdir(dir,{recursive:true});
const browser=await launchBrowser(),app=await startApp(),APP=app.url;
try{for(const width of [1440,768,390]){
 const context=await browser.newContext({viewport:{width,height:960},reducedMotion:'reduce'}),page=await context.newPage(),errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes.push(r.url())});
 await page.goto(APP+'/?demo=live#matchup');await page.locator('.nfl-person').first().waitFor();
 await page.locator('.nfl-duel-player.away .nfl-person').first().click();await page.locator('.player-card-dialog').waitFor();
 await page.waitForFunction(()=>document.querySelector('#player-research-hero')?.textContent.includes('#10'),{timeout:20000});
 assert((await page.locator('#player-research-metrics').innerText()).includes('QB 8'));
 assert((await page.locator('#player-tab-panel').innerText()).includes('Utah State'));
 assert(await page.locator('.player-card-portrait').evaluate(e=>e.complete&&e.naturalWidth>0));
 await page.screenshot({path:`${dir}/overview-${width}.png`,fullPage:true});
 for(const tab of ['News','Game log','Stats','Projections','Compare','Discussion']){
  await page.locator(`[data-player-tab="${tab}"]`).click();
  if(tab==='Game log'){assert(await page.locator('#player-tab-panel tbody tr').count()>=8);assert((await page.locator('#player-tab-panel').innerText()).includes('288'));await page.screenshot({path:`${dir}/game-log-${width}.png`,fullPage:true});}
  if(tab==='News')assert(await page.locator('.player-news-item').count()>0);
  if(tab==='Compare'){await page.locator('#player-compare').selectOption('sl_9228');await page.waitForFunction(()=>document.querySelector('#player-comparison')?.textContent.includes('Bryce Young'));assert((await page.locator('#player-comparison').innerText()).match(/Week \d+ PPR/));}
  assert(await page.locator('.player-card-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1),tab);
 }
 if(width===1440){
 await page.locator('[data-player-tab="Game log"]').click();
 await page.locator('[data-player-season]').selectOption('2025');
 await page.waitForFunction(()=>document.querySelectorAll('#player-tab-panel tbody tr').length===16);
 assert((await page.locator('.player-section-toolbar').innerText()).includes('2025'));
 await page.locator('[data-player-season]').selectOption('2026');
 await page.waitForFunction(()=>document.querySelectorAll('#player-tab-panel tbody tr').length===8);
 }
 await page.locator('[data-player-tab="Overview"]').click();await page.locator('#player-watch').click();assert.equal(await page.locator('#player-watch').getAttribute('aria-pressed'),'true');
 await page.getByRole('button',{name:'Close player card',exact:true}).click();assert.equal(await page.locator('dialog[open]').count(),0);
 await page.locator('.nfl-person').first().click();await page.locator('.player-card-dialog').waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('dialog[open]').count(),0);
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);console.log(`PASS ${width}px real research metadata/history/news, all tabs, comparison, local watch, pointer/Escape close, no overflow/errors/writes`);await context.close();
}}finally{await browser.close();await app.close()}
