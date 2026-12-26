import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from './backend/api.mjs';
import { openDatabase } from './backend/db.mjs';
import { availability, log, requestId, summarize, traceRequest } from './backend/log.mjs';

const db = await openDatabase(':memory:');
const output = [], print = console.log;
const supplied = 'a'.repeat(32);
const secret = ['private@example.org','PrivateName','my-password','assistant-message','query-secret',
  '192.0.2.88','deadbeef1234','bearer-secret','postgres://private:secret@db','sql-param'];
try {
  console.log = (...args) => output.push(args.join(' '));
  process.env.ROLE = 'all';
  delete process.env.LOG_FORMAT;
  log('info','local');
  assert.match(output.pop(), /info all .* local/);
  process.env.ROLE = 'web';
  const id = value => traceRequest({ headers: { 'x-request-id': value } }, {}, requestId);
  process.env.TRUST_PROXY = '0';
  assert.notEqual(id(supplied), supplied);
  process.env.TRUST_PROXY = '1';
  assert.equal(id(supplied), supplied);
  for (const value of [undefined, 'A'.repeat(32), supplied + 'a', 'g'.repeat(32), supplied + ', ' + supplied]) {
    assert.match(id(value), /^[a-f0-9]{32}$/);
    assert.notEqual(id(value), value);
  }
  log('error','job.failed',{ error: Object.assign(Error(secret.join('\n    at ')), { code:'42P01' }) });
  assert.equal(JSON.parse(output[0]).error,'42P01');
  for (const value of secret) assert(!output[0].includes(value));
  output.length = 0;
  const report = availability('redis');
  for (let i = 0; i < 1000; i++) {
    report(false);
    summarize('http.overload', { status: 503 }, 10);
  }
  report(true);
  await sleep(30);
  assert.deepEqual(output.splice(0).map(line => JSON.parse(line)).map(x => [x.event,x.count]),
    [['redis.unavailable',undefined],['redis.recovered',undefined],['http.overload',1000]]);

  const one = db.one;
  db.one = async (sql,...args) => {
    if (!sql.includes('FROM users WHERE email')) return one(sql,...args);
    const expected = requestId();
    await sleep(expected === supplied ? 25 : 1);
    assert.equal(requestId(), expected);
    log('warn','lookup.failed',{ error: secret, body: secret });
    throw Object.assign(Error(secret.join(' ')), { code: secret[9] });
  };
  const api = await createApi(db);
  const origin = 'http://127.0.0.1:4173';
  await Promise.all([supplied,'b'.repeat(32)].map(async expected => {
    const req = { method:'POST', socket:{remoteAddress:secret[5]}, headers:{
      origin, 'content-type':'application/json', 'x-request-id':expected,
      cookie:'pb_session=' + secret[6], authorization:'Bearer ' + secret[7] },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({email:secret[0],name:secret[1],password:secret[2],message:secret[3]}));
      } };
    let header, status, body;
    await api(req, { setHeader(k,v){ if(k === 'X-Request-ID') header=v; },
      writeHead(n){status=n;}, end(value){body=JSON.parse(value);} },
      new URL('/api/auth/login?token=' + secret[4],origin));
    assert.equal(status,500);
    assert.equal(header,expected);
    assert.equal(body.requestId,expected);
  }));
  for (const value of secret) assert(!output.join('').includes(value));
  const lines = output.map(line => JSON.parse(line));
  for (const expected of [supplied,'b'.repeat(32)]) {
    assert.deepEqual(lines.filter(x => x.requestId === expected).map(x => x.event),['lookup.failed','http.failed']);
    assert.match(lines.find(x => x.requestId === expected && x.event === 'http.failed').at,/^log\.test\.mjs:\d+/);
  }
  assert.equal(requestId(),undefined);
  print('PASS log formats, spoofing, concurrent failures, privacy and storm limits');
} finally { console.log = print; await db.close(); }
