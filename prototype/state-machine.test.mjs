import test from 'node:test';
import assert from 'node:assert/strict';
import {machine} from './dist/state-machine.js';

test('machine follows only listed events and reports changes', () => {
 const seen=[];
 const m=machine('idle',{idle:{ask:'waiting'},waiting:{done:'idle'}},(to,from,event)=>seen.push(`${from}-${event}->${to}`));
 assert.equal(m.state,'idle');
 assert.equal(m.send('done'),false);
 assert.equal(m.send('ask'),true);
 assert.equal(m.send('ask'),false,'a second question is refused while waiting');
 assert.ok(m.is('waiting'));assert.ok(m.is('idle','waiting'));
 assert.equal(m.can('done'),true);assert.equal(m.can('toString'),false);
 m.send('done');
 assert.deepEqual(seen,['idle-ask->waiting','waiting-done->idle']);
});

test('unknown states accept nothing', () => {
 const m=machine('ghost',{idle:{go:'idle'}});
 assert.equal(m.send('go'),false);
 assert.equal(m.state,'ghost');
});
