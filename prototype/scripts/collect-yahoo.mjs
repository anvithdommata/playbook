import {chromium} from 'playwright-core';
import {spawnSync} from 'node:child_process';
import {access,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gameDayIsOpen} from '../backend/game-day-window.mjs';
import {publicFootballOperation} from '../backend/web-operations.mjs';
import {atomicJson,collectorLock,collectYahooPages,validateYahooUrl} from '../backend/live-automation.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),data=resolve(root,'data');
const target=validateYahooUrl(process.env.YAHOO_PLAYERS_URL);
const cadence=Number(process.env.PLAYBOOK_SCRAPE_INTERVAL_MS||1000);if(!Number.isInteger(cadence)||cadence<1000)throw Error('Interval must be >=1000ms');
const release=await collectorLock(resolve(data,'yahoo-collector.lock'),{recover:process.argv.includes('--recover-lock')});
let browser,stopped=false,lastCollection=null;const stop=()=>{stopped=true};process.on('SIGINT',stop);process.on('SIGTERM',stop);
const sleep=ms=>new Promise(r=>{const t=setTimeout(r,ms);const check=setInterval(()=>{if(stopped){clearTimeout(t);clearInterval(check);r()}},250);t.unref?.();setTimeout(()=>clearInterval(check),ms).unref?.()});
async function heartbeat(status){await atomicJson(resolve(data,'primary-heartbeat.json'),{status,heartbeatAt:new Date().toISOString(),collectedAt:lastCollection,complete:!!lastCollection})}
try{
 let executablePath=process.env.PLAYBOOK_CHROME_PATH;
 if(!executablePath)for(const p of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'])try{await access(p);executablePath=p;break}catch{}
 if(!executablePath)throw Error('Set PLAYBOOK_CHROME_PATH');
 if(process.argv.includes('--login')){browser=await chromium.launchPersistentContext(resolve(data,'yahoo-profile'),{executablePath,headless:false});const page=await browser.newPage();await page.goto(target.href,{timeout:30000});console.log('Sign in directly in this dedicated browser. Close the window when finished.');await new Promise(r=>browser.on('close',r));browser=null}
 else{let board=null,checked=0;while(!stopped){const began=Date.now();try{
 if(!board||began-checked>=60000){board=await publicFootballOperation('scoreboard');checked=Date.now()}
 if(gameDayIsOpen(board.events||[])||process.argv.includes('--capture-once')){
 if(!Number.isInteger(board.week?.number)||!Number.isInteger(board.season?.year))throw Error('Schedule identity missing');
 if(!browser)browser=await chromium.launchPersistentContext(resolve(data,'yahoo-profile'),{executablePath,headless:true});
 const page=browser.pages()[0]||await browser.newPage();page.setDefaultTimeout(10000);
 target.searchParams.set('status','T');target.searchParams.set('pos','O');target.searchParams.set('stat1','S_W_'+board.week.number);target.searchParams.set('count','0');
 const result=await collectYahooPages(page,target.href);lastCollection=result.observedAt;await atomicJson(resolve(data,'yahoo-rostered.json'),{...result,provider:'Yahoo displayed rostered offensive players',season:board.season.year,week:board.week.number,startedAt:new Date(began).toISOString(),observedAt:lastCollection,readiness:'audited-table-shape; scoring and exact crosswalk required by offline adapter',pointsNormalized:false});await heartbeat('raw-collected');
 if(process.env.YAHOO_AUDITED_CONTRACT){
 const contract=JSON.parse(await readFile(process.env.YAHOO_AUDITED_CONTRACT,'utf8'));
 if(contract.season!==board.season.year||contract.week!==board.week.number||contract.kind!=='actuals'||contract.horizon!=='week'||result.rows.some(r=>JSON.stringify(r.headers)!==JSON.stringify(contract.headers)))throw Error('Audited contract does not match capture');
 const modelRoot=resolve(root,'../../NFL Predictions');
 const adapted=spawnSync(resolve(modelRoot,'.venv/Scripts/python.exe'),[resolve(modelRoot,'yahoo_source_adapter.py'),'--catalog-db',resolve(data,'playbook.sqlite'),'--snapshot',resolve(data,'yahoo-rostered.json'),'--contract',resolve(process.env.YAHOO_AUDITED_CONTRACT),'--sleeper-cache',resolve(data,'sleeper-player-map.json'),'--cutoff',lastCollection],{encoding:'utf8',maxBuffer:16*1024*1024});
 if(adapted.status!==0)throw Error('Yahoo offline adapter failed');
 await atomicJson(resolve(data,'yahoo-reference.json'),JSON.parse(adapted.stdout));
 }

 }else await heartbeat('idle');
 }catch(e){await heartbeat(e.message.includes('NEED_LOGIN')?'needs-login':'source-error');console.error(e.message.includes('NEED_LOGIN')?'Yahoo login expired. Run --login; source paused.':'Collection failed; previous complete snapshot retained.');break}
 if(process.argv.includes('--capture-once')||!process.argv.includes('--run'))break;await sleep(Math.max(0,(gameDayIsOpen(board.events||[])?cadence:60000)-(Date.now()-began)))} }
}finally{await browser?.close();await release();process.off('SIGINT',stop);process.off('SIGTERM',stop)}
