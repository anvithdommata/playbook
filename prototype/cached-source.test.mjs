import test from 'node:test';
import assert from 'node:assert/strict';
import {createCachedSource} from './backend/cached-source.mjs';
import {createTrending} from './backend/trending.mjs';

test('cached source moves empty → fresh → refreshing → stale, and failed retries', async () => {
 let time=0,calls=0,fail=false;
 const s=createCachedSource({now:()=>time,ttl:()=>100,load:async()=>{calls++;if(fail)throw Error('down');return {n:calls}}});
 assert.equal(s.peek().status,'empty');
 fail=true;assert.equal((await s.get()).status,'failed');assert.equal((await s.get()).status,'failed');assert.equal(calls,2);
 fail=false;const [a,b]=await Promise.all([s.get(),s.get()]);assert.equal(a.status,'fresh');assert.equal(b.data.n,3);assert.equal(calls,3);
 time=50;assert.equal((await s.get()).data.n,3);assert.equal(calls,3);
 time=100;fail=true;const pending=s.get();assert.equal(s.peek().status,'refreshing');const st=await pending;
 assert.equal(st.status,'stale');assert.equal(st.data.n,3);assert.match(st.error.message,/down/);
 time=150;assert.equal((await s.get()).status,'stale');assert.equal(calls,4);
 time=200;fail=false;assert.equal((await s.get()).status,'fresh');
});

test('trending serves the last list marked stale when Sleeper fails', async () => {
 let time=0,fail=false;
 const get=createTrending({now:()=>time,load:async()=>{if(fail)throw Error('Sleeper feed unavailable');return {adds:[],drops:[],retrievedAt:'t1'}}});
 assert.equal((await get()).stale,false);
 time=300000;fail=true;const r=await get();assert.equal(r.stale,true);assert.equal(r.retrievedAt,'t1');
 const empty=createTrending({load:async()=>{throw Error('Sleeper feed unavailable')}});
 await assert.rejects(empty(),/unavailable/);
});
