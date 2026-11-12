import test from 'node:test';
import assert from 'node:assert/strict';
import {DRAFT,CLAIM,TRADE,REPORT,next,can,draftPhase,onClock,tradeStatus} from './backend/lifecycles.mjs';

test('draft lifecycle allows only listed moves', () => {
 assert.equal(next(DRAFT,'ACTIVE','pause'),'PAUSED');
 assert.equal(next(DRAFT,'PAUSED','resume'),'ACTIVE');
 assert.equal(next(DRAFT,'PAUSED','undo'),'PAUSED');
 assert.equal(next(DRAFT,'ACTIVE','finish'),'COMPLETE');
 assert.throws(()=>next(DRAFT,'ACTIVE','undo'),e=>e.status===409);
 assert.throws(()=>next(DRAFT,'COMPLETE','resume'),e=>e.status===409);
 assert.throws(()=>next(DRAFT,'PAUSED','pick'),/Cannot pick from paused/);
 assert.throws(()=>next(DRAFT,'ACTIVE',null,'Custom message'),/Custom message/);
});

test('claims, trades and reports end in terminal states', () => {
 for(const end of ['WON','LOST','CANCELLED'])for(const e of ['edit','win','lose','cancel'])assert.equal(can(CLAIM,end,e),false);
 for(const end of ['ACCEPTED','REJECTED','CANCELLED','EXPIRED'])for(const e of ['accept','reject','cancel'])assert.equal(can(TRADE,end,e),false);
 assert.equal(next(REPORT,'OPEN','resolve'),'RESOLVED');
 assert.throws(()=>next(REPORT,'RESOLVED','resolve'),e=>e.status===409);
});

test('time-derived phases', () => {
 const now=1_000_000,d={status:'ACTIVE',teams:['a','b'],rounds:2,picks:[],deadline:now+1};
 assert.equal(draftPhase(null),'NONE');
 assert.equal(draftPhase(d,now),'ACTIVE');
 assert.equal(draftPhase({...d,deadline:now},now),'AWAITING_AUTOPICK');
 assert.equal(draftPhase({...d,status:'PAUSED',deadline:null},now),'PAUSED');
 assert.equal(tradeStatus({status:'PENDING',expires:now},now),'EXPIRED');
 assert.equal(tradeStatus({status:'PENDING',expires:now+1},now),'PENDING');
 assert.equal(tradeStatus({status:'ACCEPTED',expires:0},now),'ACCEPTED');
});

test('snake order on the clock', () => {
 const d={teams:['a','b','c'],rounds:2,picks:[]};
 const order=[];for(let i=0;i<6;i++){order.push(onClock(d));d.picks.push({})}
 assert.deepEqual(order,['a','b','c','c','b','a']);
 assert.equal(onClock(d),null);
});
