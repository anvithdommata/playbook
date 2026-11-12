import assert from 'node:assert/strict';
import {createFootballFeed,normalizeFootball} from './backend/football-feed.mjs';
const board={season:{year:2026},week:{number:8},events:[{id:'g',date:'2026-10-30T00:15Z',status:{type:{state:'in',completed:false},period:2,displayClock:'4:00'},competitions:[{competitors:[{team:{abbreviation:'BUF'},score:'0'}]}]}]};
const rows=[{player_id:'x',player:{first_name:'Test',last_name:'Player',position:'QB'},season:'2026',week:8,stats:{pts_ppr:0}}];
const n=normalizeFootball(board,{articles:[]},rows,[],new Date(0));assert.equal(n.projections[0].points,0);assert.equal(n.games[0].teams[0].score,'0');assert.equal(n.actuals.length,0);
let time=0,calls=0,fail=false;const feed=createFootballFeed({now:()=>time,fetcher:async url=>{calls++;if(fail)throw Error('offline');return {ok:true,json:async()=>url.includes('scoreboard')?board:url.includes('news')?{articles:[]}:rows}}});
const [a,b]=await Promise.all([feed.get(),feed.get()]);assert.equal(calls,4);assert.equal(a.retrievedAt,b.retrievedAt);await feed.get();assert.equal(calls,4);time=61000;fail=true;const stale=await feed.get();assert.equal(stale.stale,true);assert.equal(stale.projections[0].points,0);assert(stale.error);console.log('PASS: feed zero/missing semantics, source normalization, coalescing, live cache and stale-on-failure.');
