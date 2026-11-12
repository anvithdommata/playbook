import assert from 'node:assert/strict';
import {gameDayIsOpen} from './backend/game-day-window.mjs';
const game=(date,state,completed=false)=>({date,status:{type:{state,completed}}});
const games=[game('2026-11-01T18:00Z','post',true),game('2026-11-02T01:20Z','pre')];
assert.equal(gameDayIsOpen(games,Date.parse('2026-11-01T17:00Z')),false);
assert.equal(gameDayIsOpen(games,Date.parse('2026-11-01T22:00Z')),true,'gap before late game remains open');
assert.equal(gameDayIsOpen([game('2026-11-02T01:20Z','in')],Date.parse('2026-11-02T05:30Z')),true,'carry live game over Eastern midnight');
assert.equal(gameDayIsOpen(games.map(g=>({...g,status:{type:{state:'post',completed:true}}})),Date.parse('2026-11-02T04:00Z')),false);
assert.equal(gameDayIsOpen([],Date.now()),false);console.log('PASS: before kickoff, gaps, midnight carry and last-final stop.');
