import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {atomicJson,collectorLock,collectYahooPages} from '../scripts/yahoo/live-automation.mjs';
import {gameDayIsOpen} from '../scripts/yahoo/game-day-window.mjs';
import {publicFootballOperation} from '../scripts/yahoo/web-operations.mjs';
const url='https://football.fantasysports.yahoo.com/f1/123/players?status=T&pos=O&stat1=S_W_8&count=0';
// Models the collector's three locators: login inputs, rendered scope selects, and result tables; links are filtered for Next.
function fixture(pages){let i=-1,current;const scope=()=>{const u=new URL(pages[i].render||current);return {status:u.searchParams.get('status'),stat1:u.searchParams.get('stat1')}};
 return {goto:async u=>{i++;current=u},url:()=>current,locator:s=>s==='a'?{filter:()=>({count:async()=>pages[i].next?1:0,first(){return {getAttribute:async()=>pages[i].next||null}}})}:{count:async()=>pages[i].login?1:0,evaluateAll:async()=>s.startsWith('select')?scope():pages[i].rows}}}
test('pagination complete, duplicate, repeated, changed scope, login, empty and cap',async()=>{const row=id=>({yahooPlayerId:id,cells:['raw'],headers:['Raw']});assert.equal((await collectYahooPages(fixture([{rows:[row('1')],next:url.replace('count=0','count=25')},{rows:[row('2')]}]),url)).rows.length,2);for(const pages of [[{rows:[row('1')],next:url}],[{rows:[row('1')],next:url.replace('status=T','status=A')}],[{rows:[]}],[{login:true}],[{rows:[row('1')],next:url.replace('count=0','count=25')},{rows:[row('1')]}]])await assert.rejects(collectYahooPages(fixture(pages),url));await assert.rejects(collectYahooPages(fixture([{rows:[row('1')],next:url.replace('count=0','count=25')}]),url,{maxPages:1}))});
test('atomic snapshots and live PID lock refuses recovery',async()=>{const dir=await mkdtemp(join(tmpdir(),'collector-'));try{const p=join(dir,'snapshot');await atomicJson(p,{complete:true});assert.equal(JSON.parse(await readFile(p)).complete,true);const release=await collectorLock(join(dir,'lock'));await assert.rejects(collectorLock(join(dir,'lock')));await assert.rejects(collectorLock(join(dir,'lock'),{recover:true}));await release()}finally{await rm(dir,{recursive:true,force:true})}});
test('game day opens at kickoff, spans gaps and midnight, closes after the last final',()=>{
const game=(date,state,completed=false)=>({date,status:{type:{state,completed}}});
const games=[game('2026-11-01T18:00Z','post',true),game('2026-11-02T01:20Z','pre')];
assert.equal(gameDayIsOpen(games,Date.parse('2026-11-01T17:00Z')),false);
assert.equal(gameDayIsOpen(games,Date.parse('2026-11-01T22:00Z')),true,'gap before late game remains open');
assert.equal(gameDayIsOpen([game('2026-11-02T01:20Z','in')],Date.parse('2026-11-02T05:30Z')),true,'carry live game over Eastern midnight');
assert.equal(gameDayIsOpen(games.map(g=>({...g,status:{type:{state:'post',completed:true}}})),Date.parse('2026-11-02T04:00Z')),false);
assert.equal(gameDayIsOpen([],Date.now()),false);
});
test('the public scoreboard is read whole and only fixed operations run',async()=>{
const events=Array.from({length:14},(_,i)=>({id:String(i),competitions:[{competitors:[{team:{abbreviation:'CAR'},details:'x'.repeat(2000)},{team:{abbreviation:'GB'},details:'y'.repeat(2000)}]}]}));
let calls=0;
const board=await publicFootballOperation('scoreboard',{fetcher:async(url,options)=>{calls++;assert.equal(new URL(url).hostname,'site.api.espn.com');assert.equal(options.method,'GET');return {ok:true,json:async()=>({events})}}});
assert.equal(board.events.length,14);assert(board.events.every(e=>e.competitions[0].competitors.length===2));
assert(JSON.stringify(board).length>20000);assert.equal(calls,1);
await assert.rejects(publicFootballOperation('trades',{fetcher:async()=>{throw Error('must not fetch')}}));
});
