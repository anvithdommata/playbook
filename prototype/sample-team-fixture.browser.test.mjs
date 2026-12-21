import {launchBrowser,startApp} from "./scripts/check-lib-browser.mjs";
import assert from 'node:assert/strict';
const browser=await launchBrowser(),app=await startApp(),APP=app.url;
try{for(const width of [1440,390]){
 const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
 const page=await context.newPage(),errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes.push(r.url())});
 // Seed legacy CAR/GB localStorage snapshots across old keys + stale version under current key.
 await page.addInitScript(()=>{
  if(!localStorage.getItem('fixture-test')){
   localStorage.setItem('pb-data-mode','"sample"');
   localStorage.setItem('pb-sample-workspace-v1',JSON.stringify({syndicate:{roster:['allen'],lineup:['allen']}}));
   localStorage.setItem('pb-sample-workspace-car-gb-v2',JSON.stringify({syndicate:{fixtureVersion:'car-gb-2026-10-29-live-v2',team:'CAR',roster:['sl_9228'],lineup:['sl_9228']}}));
   localStorage.setItem('pb-sample-workspace-12ppr-v1',JSON.stringify({syndicate:{fixtureVersion:'car-gb-2026-10-29-live-v2',team:'CAR',roster:['sl_9228'],lineup:['sl_9228']}}));
   localStorage.setItem('gl-lineups',JSON.stringify({syndicate:['sl_9228','sl_7594','sl_12531','sl_12526','sl_11646','sl_2505','sl_8147']}));
   localStorage.setItem('unrelated-test','keep');
   localStorage.setItem('fixture-test','1');
  }
 });
 await page.goto(APP+'/#team');await page.locator('[name=slot0]').waitFor();
 for(const key of ['syndicate','dynasty']){
  await page.evaluate(async key=>{const a=await import('/app.js');a.state.league=key;a.navigate('team')},key);
  await page.locator('[name=slot8]').waitFor();
  const verify=await page.evaluate(async key=>{
   const {SAMPLE_KEY}=await import('/sample-workspace.js');
   const {TEAM_FIXTURE_VERSION,USER_STARTERS}=await import('/sample-team-fixture.js');
   const s=JSON.parse(localStorage.getItem(SAMPLE_KEY))[key];
   const text=document.querySelector('#content').innerText;
   return {
    version:s.fixtureVersion===TEAM_FIXTURE_VERSION,
    startersMatch:JSON.stringify(s.lineup)===JSON.stringify(USER_STARTERS),
    emptyBench:s.roster.length===9&&s.benchSupplied===false,
    noOverlap:s.other.every(id=>!s.roster.includes(id)),
    otherCount:s.other.length,
    rowCount:document.querySelectorAll('#content .nfl-lineup-form .nfl-roster-row').length,
    hasDSt:!!document.querySelector('#content .nfl-roster-row[data-position="D/ST"]'),
    hasK:!!document.querySelector('#content .nfl-roster-row[data-position="K"]'),
    hasScreenshotLabel:text.includes('From your screenshot'),
    hasHostProjLabel:text.includes('Host proj. (screenshot)'),
    hasWeekNotStated:text.includes('Week not stated'),
    hasBenchNotSupplied:text.includes('Bench not supplied'),
    hasRealZero:text.includes('0.0')&&text.includes('Will Reichard'),
    hasChiefsScheduled:text.includes('Chiefs D/ST')&&text.includes('vs NE Mon 8:15 PM'),
    hasLivePip:!!document.querySelector('#content .nfl-live-pip'),
    qBadges:document.querySelectorAll('#content .nfl-lineup-form .tag.q').length,
    noStaleBrand:!/Panthers|Packers|Week 8/.test(text),
    noOverflow:document.documentElement.scrollWidth<=innerWidth
   };
  },key);
  assert.ok(verify.version,'fixtureVersion migrated to current');
  assert.ok(verify.startersMatch,'9 user starters restored cleanly');
  assert.ok(verify.emptyBench,'bench stays empty');
  assert.ok(verify.noOverlap,'opponent has zero overlap with user starters');
  assert.ok(verify.otherCount>=7,'fictional opponent has catalog starters');
  assert.equal(verify.rowCount,9,'9 starter rows rendered');
  assert.ok(verify.hasDSt&&verify.hasK,'D/ST and K rows rendered');
  assert.ok(verify.hasScreenshotLabel,'From your screenshot label shown');
  assert.ok(verify.hasHostProjLabel,'Host proj. (screenshot) label shown');
  assert.ok(verify.hasWeekNotStated,'Week not stated shown');
  assert.ok(verify.hasBenchNotSupplied,'Empty bench labeled Not supplied');
  assert.ok(verify.hasRealZero,'Will Reichard real zero 0.0 preserved');
  assert.ok(verify.hasChiefsScheduled,'Chiefs D/ST scheduled game shown');
  assert.ok(verify.hasLivePip,'Live pip rendered on Will Reichard');
  assert.equal(verify.qBadges,2,'Two Q badges (Bijan Robinson & Carnell Tate)');
  assert.ok(verify.noStaleBrand,'No Panthers/Packers/Week 8 text');
  assert.ok(verify.noOverflow,`No horizontal overflow at ${width}px`);

  await page.reload();await page.locator('[name=slot8]').waitFor();
  for(const route of ['overview','matchup','standings','leagues','home','team']){
   await page.evaluate(async({key,route})=>{const a=await import('/app.js');a.state.league=key;a.navigate(route)},{key,route});
   await page.waitForTimeout(100);
   if(route==='matchup'){
    assert.equal(await page.locator('.nfl-duel').first().locator(':scope > .nfl-duel-row').count(),9);
    const headerText=await page.locator('.nfl-match-header').innerText();
    assert.ok(!/NaN|undefined/.test(headerText));
    assert.ok(headerText.includes('124.2'));
    assert.ok(headerText.includes('Not supplied'));
    assert.ok(headerText.includes('Fictional opponent'));
   }
   if(route==='standings'){
    assert.equal(await page.locator('#content tbody tr').count(),12,'12 teams in standings');
   }
  }
 }
 assert.equal(await page.evaluate(()=>localStorage.getItem('unrelated-test')),'keep');
 assert.ok(await page.evaluate(()=>localStorage.getItem('pb-sample-workspace-v1').includes('allen')));
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log(`PASS live server ${width}px 12-team PPR 9-starter fixture/migration/reload/K+DST/labels/states/routes/no errors/no writes`);
 await context.close();
}}finally{await browser.close();await app.close()}
