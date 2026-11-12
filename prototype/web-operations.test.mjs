import assert from 'node:assert/strict';
import {publicFootballOperation} from './backend/web-operations.mjs';
const events=Array.from({length:14},(_,i)=>({id:String(i),competitions:[{competitors:[{team:{abbreviation:'CAR'},details:'x'.repeat(2000)},{team:{abbreviation:'GB'},details:'y'.repeat(2000)}]}]}));
let calls=0;
const board=await publicFootballOperation('scoreboard',{fetcher:async(url,options)=>{calls++;assert.equal(new URL(url).hostname,'site.api.espn.com');assert.equal(options.method,'GET');return {ok:true,json:async()=>({events})}}});
assert.equal(board.events.length,14);assert(board.events.every(e=>e.competitions[0].competitors.length===2));
assert(JSON.stringify(board).length>20000);assert.equal(calls,1);
await assert.rejects(publicFootballOperation('trades',{fetcher:async()=>{throw Error('must not fetch')}}));
console.log('PASS full scoreboard above 20k chars retains every game/competitor; only fixed public read operations allowed');
