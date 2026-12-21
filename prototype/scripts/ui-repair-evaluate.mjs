import {launchBrowser,startApp} from "./check-lib-browser.mjs";
import {mkdir,writeFile} from 'node:fs/promises';
const out='research/ui-repair-captures';await mkdir(out,{recursive:true});
const browser=await launchBrowser(),app=await startApp(),APP=app.url;
const results=[];try{
for(const width of [1440,390]){const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});await context.addInitScript(()=>{localStorage.setItem('pb-data-mode','"sample"');sessionStorage.setItem('pb-opening-seen','1')});await context.route('**/api/**',r=>r.fulfill({contentType:'application/json',body:JSON.stringify(r.request().url().endsWith('/auth/me')?{user:null}:[])}));const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));for(const route of ['home','overview','team','players','matchup','standings','transactions','leagues','draft','commish','lab','account']){await page.goto(APP+'/#'+route);await page.waitForTimeout(450);await page.screenshot({path:`${out}/${route}-${width}.png`,fullPage:true});results.push({route,width,overflow:await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),errors:[...errors]});}await context.close()}
}finally{await browser.close();await app.close()}await writeFile(`${out}/results.json`,JSON.stringify(results,null,2));console.log(results);
