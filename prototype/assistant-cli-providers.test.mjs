import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from './backend/db.mjs';
import { createAssistant, assistantProviderError } from './backend/assistant.mjs';
import {
  CLI_PROVIDERS, callCliProvider, checkCliProvider, clearCliCache, createCliProviders, isLocalCliEnabled, resolveCli, spawnCli,
} from './backend/assistant-cli-providers.mjs';

assert.equal(isLocalCliEnabled({}), true);
assert.equal(isLocalCliEnabled({ NODE_ENV: 'production' }), false);
assert.equal(isLocalCliEnabled({ NODE_ENV: 'production', PLAYBOOK_LOCAL_CLI_PROVIDERS: 'true' }), true);
assert.equal(isLocalCliEnabled({ PLAYBOOK_LOCAL_CLI_PROVIDERS: 'false' }), false);

const dir = mkdtempSync(join(tmpdir(), 'playbook-shims-'));
try {
  const lookup = name => resolveCli(name, { platform: 'win32', env: { PATH: dir } });
  const file = (name, content = '') => writeFileSync(join(dir, name), content);
  file('codex', '#!/bin/sh');
  if (process.platform !== 'win32') {
    const opts = { platform: 'linux', env: { PATH: dir } };
    chmodSync(join(dir, 'codex'), 0o600);
    assert.equal(resolveCli('codex', opts), null);
    chmodSync(join(dir, 'codex'), 0o700);
    clearCliCache();
    assert.equal(resolveCli('codex', opts).command, join(dir, 'codex'));
  }
  const nested = join(dir, 'bin', 'shim');
  mkdirSync(nested, { recursive: true });
  file('evil.exe');
  file('bin/evil.js');
  file('bin/shim/good.js');
  mkdirSync(join(nested, 'evil.js'));
  for (const target of ['"%dp0%\\..\\..\\evil.exe"', '"$basedir/../evil.js"', '"$basedir/evil.js"',
    '"$basedir/./good.js"', '"$basedir//good.js"', '"%dp0%\\..\\evil.js"']) {
    file('bin/shim/agy.cmd', target);
    clearCliCache();
    assert.equal(resolveCli('agy', { platform: 'win32', env: { path: nested } }), null, target);
  }
  mkdirSync(join(nested, 'node.exe'));
  file('bin/shim/agy.cmd', '"$basedir/good.js"');
  clearCliCache();
  assert.equal(resolveCli('agy', { platform: 'win32', env: { path: nested } }), null);
  file('bin/shim/agy.exe');
  clearCliCache();
  assert.equal(resolveCli('agy', { platform: 'win32', env: { path: nested } }).command, join(nested, 'agy.exe'));
  file('codex.ps1', '& "$basedir/node$exe" "$basedir/codex.js" $args');
  assert.equal(lookup('codex'), null);
  file('codex.js');
  assert.equal(lookup('codex'), null);
  clearCliCache();
  assert.equal(lookup('codex').command, process.execPath);
  assert.deepEqual(lookup('codex').prefixArgs, [join(dir, 'codex.js')]);
  file('node.exe');
  file('claude.cmd', '"%_prog%" "%dp0%\\claude.cjs" %*');
  file('claude.cjs');
  file('agy.bat', '"%dp0%\\native.exe" %*');
  file('native.exe');
  assert.equal(lookup('agy').command, join(dir, 'native.exe'));
  spawnCli(lookup('claude'), ['--version'], {
    shell: true, windowsHide: false,
    spawn(command, args, opts) {
      assert.equal(command, join(dir, 'node.exe'));
      assert.deepEqual(args, [join(dir, 'claude.cjs'), '--version']);
      assert.equal(opts.shell, false);
      assert.equal(opts.windowsHide, true);
    },
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
  clearCliCache();
}

const resolve = command => ({ command, prefixArgs: [] });
let runs = 0, clock = 0, loggedIn = false;
const checkEnv = {};
const checks = createCliProviders({
  env: checkEnv, resolve, now: () => clock,
  run: async (cli, args) => {
    runs++;
    if (args[0] === '--version') return { code: 0, stdout: 'codex-cli 1.2.3 (Claude Code)' };
    if (cli.command === 'claude') return { code: 0, stdout: '\x1b[32m' + JSON.stringify({
      loggedIn, authMethod: 'claude.ai', email: 'private@email', orgId: 'private', token: 'private',
    }) + '\x1b[0m' };
    if (cli.command === 'codex') return { code: 0, stderr: loggedIn ? 'Logged in using ChatGPT private' : 'Not logged in' };
    return { code: 0, stdout: loggedIn ? 'Gemini Neon' : '\x1b[31mPlease sign in\x1b[0m' };
  },
});
for (const p of await checks.checkAll()) {
  assert.equal(p.usable, false);
  assert.equal(p.hint, 'Sign in: ' + p.loginHint);
  assert.equal(p.auth, 'unauthenticated');
  assert.equal(p.version, '1.2.3');
}
loggedIn = true;
clock = 29999;
await checks.checkAll();
assert.equal(runs, 6);
clock++;
const healthy = await checks.checkAll();
assert.equal(runs, 12);
assert.ok(healthy.every(p => p.usable));
assert.doesNotMatch(JSON.stringify(healthy), /private/);
clearCliCache();
await checks.checkAll();
assert.equal(runs, 18);
const [mutated] = await checks.checkAll();
mutated.usable = false;
mutated.models[0].id = 'corrupted';
mutated.efforts.pop();
assert.deepEqual(await checks.checkAll(), healthy);
assert.equal(runs, 18);
checkEnv.PATH = 'changed';
await checks.checkAll();
assert.equal(runs, 24);

const request = { system: 'private system\n"example"', user: 'private question & | $()' };
const selection = { provider: 'codex', model: '' };
assert.equal(checks.enabled, true);
checkEnv.PLAYBOOK_LOCAL_CLI_PROVIDERS = 'false';
assert.equal(checks.enabled, false);
assert.deepEqual(await checks.checkAll(), []);
await assert.rejects(checkCliProvider('codex', { env: checkEnv }), { status: 403 });
await assert.rejects(callCliProvider(selection, request, { env: checkEnv }), { status: 403 });

let timeoutDir;
const timeoutCall = (active, prompt) => callCliProvider(active, { ...prompt, timeoutMs: 120 }, {
  env: { PLAYBOOK_LOCAL_CLI_PROVIDERS: 'true' },
  resolve: () => ({ command: process.execPath, prefixArgs: ['-e', 'setTimeout(() => {}, 60000)', '--'] }),
  mkdtemp: prefix => (timeoutDir = mkdtempSync(prefix)),
});
const timeout = { name: 'TimeoutError', status: 504, safe: true };
await assert.rejects(timeoutCall(selection, request), error => {
  assert.equal(assistantProviderError(error).status, 504);
  assert.match(error.message, /Codex CLI did not respond.*no automatic retry/);
  return error.name === 'TimeoutError' && error.status === 504 && error.safe === true;
});
assert.match(timeoutDir, /playbook-cli-/);
assert.equal(existsSync(timeoutDir), false);
let output, captured, killed;
const runner = createCliProviders({
  env: { ANTHROPIC_API_KEY: 'secret', ANTHROPIC_AUTH_TOKEN: 'token' }, resolve,
  spawn(command, args, opts) {
    const child = new EventEmitter();
    child.kill = () => { killed = true; };
    for (const key of ['stdin', 'stdout', 'stderr']) child[key] = new PassThrough();
    captured = { args, opts, input: '' };
    if (command === 'claude') {
      captured.system = readFileSync(join(opts.cwd, 'system-prompt.md'), 'utf8');
      captured.mcp = readFileSync(join(opts.cwd, 'mcp.json'), 'utf8');
    }
    child.stdin.on('data', chunk => { captured.input += chunk; });
    queueMicrotask(() => {
      child.stdout.end(output.stdout);
      child.stderr.end(output.stderr);
      child.emit('close', output.code ?? 0);
    });
    return child;
  },
});
async function turn(provider, stdout, options = {}) {
  output = { stdout, ...options };
  const model = CLI_PROVIDERS.find(p => p.id === provider).models[0].id;
  try {
    return await runner.call({ provider, model, effort: 'high' }, { ...request, timeoutMs: 1501 });
  } finally {
    assert.equal(existsSync(captured.opts.cwd), false);
  }
}
const usage = { input_tokens: 3, output_tokens: 7 };
assert.deepEqual(await turn('claude', JSON.stringify({ result: 'ok', usage })), { text: 'ok', usage });
assert.equal(captured.input, request.user);
assert.equal(captured.system, request.system);
assert.equal(captured.mcp, '{"mcpServers":{}}');
assert.deepEqual(captured.opts.env, {});
assert.deepEqual(captured.args, ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config',
  '--mcp-config', join(captured.opts.cwd, 'mcp.json'), '--permission-mode', 'dontAsk', '--setting-sources', '',
  '--system-prompt-file', join(captured.opts.cwd, 'system-prompt.md'), '--model', 'claude-opus-5-6', '--effort', 'high']);
assert.equal((await turn('claude', 'plain text')).text, 'plain text');
assert.equal((await turn('claude', '{"type":"init"}\n{"result":"done"}')).text, 'done');
assert.deepEqual(await turn('codex', [
  JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }),
  JSON.stringify({ type: 'turn.completed', usage }),
].join('\n')), { text: 'ok', usage });
assert.equal(captured.input, request.user);
assert.deepEqual(captured.args, ['exec', '--json', '--skip-git-repo-check', '--ignore-user-config',
  '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
  '-c', 'developer_instructions=' + JSON.stringify(request.system), '-c', 'model_reasoning_effort="high"',
  ...['shell_tool','unified_exec','apps','plugins','browser_use','computer_use','image_generation',
    'multi_agent','in_app_browser'].flatMap(f => ['--disable', f]), '-']);
assert.equal((await turn('agy', '{"message":{"content":"ok"}}')).text, 'ok');
assert.equal(captured.input, 'System instructions:\n' + request.system + '\n\n' + request.user);
assert.deepEqual(captured.args, ['-p','--output-format','json','--disable-slash-commands','--sandbox',
  '--mode','plan','--print-timeout','2s','--model','gemini-4-neon','--effort','high']);
assert.equal((await turn('agy', '\x1b[32mplain\x1b[0m')).text, 'plain');
assert.equal((await turn('agy', 'Start Bijan.\n20.5')).text, 'Start Bijan.\n20.5');
for (const provider of ['agy', 'claude'])
  for (const raw of ['{"offTopic":true}', '{"clarify":"Which week?"}', '{"answer":"ok"}'])
    assert.equal((await turn(provider, raw)).text, raw);
const content = [{ type: 'text', text: 'hidden', thought: true }, { type: 'text', text: 'ok' }];
for (const event of [{ content }, { message: { content } }])
  assert.equal((await turn('agy', JSON.stringify([event]))).text, 'ok');
const messages = ['ok', '', 42].map(text => ({ type: 'item.completed', item: { type: 'agent_message', text } }));
assert.equal((await turn('codex', JSON.stringify(messages))).text, 'ok');
await assert.rejects(turn('agy', 'error', { code: 1, stderr: 'private path login' }),
  e => e.status === 503 && !e.message.includes('private'));
await assert.rejects(turn('claude', '{"is_error":true,"result":"rate limit"}'), { status: 429 });
await assert.rejects(turn('codex', '{"type":"turn.failed"}'), { status: 502 });
await assert.rejects(turn('agy', 'x'.repeat(2 * 1024 * 1024 + 1)), /output limit/);
assert.equal(killed, true);
killed = false;
await assert.rejects(turn('agy', 'ok', { stderr: 'x'.repeat(65537) }), /output limit/);
assert.equal(killed, true);
for (const invalid of [{ provider: 'other' }, { model: '--model' }, { model: '' }, { effort: 'max' }])
  await assert.rejects(runner.call({ provider: 'agy', model: 'test', ...invalid }, request), { status: 400 });

const db = openDatabase(':memory:');
try {
  const config = { key: '', model: 'gemini', thinking: 'low', minuteRequestLimit: 2,
    dailyRequestLimit: 1, globalDailyRequestLimit: 1 };
  const user = { id: 'test' }, ask = { question: 'Explain Playbook projections' };
  let connected = null, calls = 0;
  const options = {
    now: () => 100, getConfig: async () => config, readSnapshot: async () => ({ week: 2, season: 2026, players: [], note: 'private evidence' }),
    credentials: { status: async () => ({ connected }), resolve: async () => connected },
    invoke: async () => ({ text: 'shared' }), callUserModel: async () => ({ text: 'byom' }),
    cliProviders: { enabled: true, checkAll: async () => healthy,
      call: async active => { calls++; return { text: active.provider, usage }; } },
  };
  const dir = mkdtempSync(join(tmpdir(), 'playbook-opus-'));
  const file = join(dir, 'v4.sqlite');
  let legacy = openDatabase(file);
  try {
    legacy.exec(`PRAGMA user_version=4;
      INSERT INTO assistant_preferences VALUES('u','cli','claude','claude-opus-5-5','high',1);
      INSERT INTO audit(id,actor,action,detail,created) VALUES(1,'u','assistant.provider.select','{"model":"claude-opus-5-5"}',1)`);
    legacy.close();
    legacy = openDatabase(file);
    const migrated = createAssistant(legacy, { ...options, cliProviders: { ...options.cliProviders, call: runner.call } });
    const owner = { id: 'u' };
    const active = { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'high' };
    assert.deepEqual({ ...legacy.prepare('SELECT * FROM assistant_preferences').get() }, { user_id: 'u', ...active, updated: 1 });
    assert.deepEqual((await migrated.providers(owner)).active, active);
    const status = await migrated.status(owner);
    assert.equal(status.activeModel, active.model);
    assert.equal(status.activeEffort, active.effort);
    output = { stdout: JSON.stringify({ result: 'upgraded', usage }) };
    assert.equal((await migrated.answer(owner, ask)).answer, 'upgraded');
    assert.deepEqual(captured.args.slice(-4), ['--model', active.model, '--effort', active.effort]);
    assert.equal(legacy.prepare('SELECT detail FROM audit WHERE id=1').get().detail, '{"model":"claude-opus-5-5"}');
  } finally {
    if (legacy.isOpen) legacy.close();
    rmSync(dir, { recursive: true, force: true });
  }
  const a = createAssistant(db, options);
  const retryUser = { id: 'retry' };
  let attempts = 0;
  const retry = createAssistant(db, { ...options, cliProviders: {
    ...options.cliProviders,
    call: (active, prompt) => ++attempts === 1 ? timeoutCall(active, prompt) : { text: 'recovered' },
  } });
  await retry.selectProvider(retryUser, { mode: 'cli', provider: 'codex' });
  await assert.rejects(retry.answer(retryUser, ask), timeout);
  assert.equal(existsSync(timeoutDir), false);
  assert.equal((await retry.answer(retryUser, ask)).answer, 'recovered');
  assert.equal(attempts, 2);
  options.cliProviders.enabled = false;
  assert.equal((await a.providers(retryUser)).localCliEnabled, false);
  await assert.rejects(a.selectProvider(user, { mode: 'cli', provider: 'codex' }), { status: 403 });
  options.cliProviders.enabled = true;
  const missing = createAssistant(db, { ...options, cliProviders: { enabled: true, checkAll: async () => [] } });
  assert.equal((await missing.status(retryUser)).provider, 'Codex CLI');
  const priorEvents = db.prepare('SELECT COUNT(*) n FROM assistant_token_events WHERE byo=1').get().n;
  const active = async () => (await a.providers(user)).active.provider;
  for (const p of healthy) {
    assert.equal(await active(), p.id);
    p.usable = false;
  }
  healthy.forEach(p => { p.usable = true; });
  config.key = 'secret';
  assert.equal(await active(), 'gemini');
  connected = { provider: 'openrouter', model: 'auto' };
  assert.equal(await active(), 'openrouter');
  assert.equal((await a.answer({ id: 'own' }, ask)).answer, 'byom');
  await a.selectProvider(user, { mode: 'cli', provider: 'codex' });
  assert.equal((await a.answer(user, ask)).answer, 'codex');
  assert.equal((await a.answer(user, ask)).ownModel, true);
  await assert.rejects(a.answer(user, ask), { status: 429 });
  assert.equal(calls, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM assistant_usage').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM assistant_token_events WHERE byo=1').get().n, priorEvents + 3);
  healthy[1].usable = false;
  await assert.rejects(a.answer(user, ask), { status: 503 });
  await a.selectProvider(user, { mode: 'byom' });
  connected = null;
  await assert.rejects(a.answer(user, ask), { status: 503 });
  config.key = '';
  assert.equal((await a.answer({ id: 'auto' }, ask)).answer, 'claude');
  const preference = () => db.prepare('SELECT * FROM assistant_preferences WHERE user_id=?').get(user.id);
  const saved = preference();
  assert.equal(saved.mode, 'byom');
  for (const selection of [{ mode: 'langchain' }, { mode: 'byom' }, { mode: 'cli', provider: healthy[1].id }]) {
    await assert.rejects(a.selectProvider(user, selection), { status: 409, code: 'PROVIDER_UNAVAILABLE' });
    assert.deepEqual(preference(), saved);
  }
  config.key = 'secret';
  await a.selectProvider(user, { mode: 'langchain', effort: 'high' });
  assert.equal(preference().effort, null);
  config.key = '';
  await assert.rejects(createAssistant(db, { ...options, invoke: null }).answer(user, ask), { status: 503 });
  const explicit = { id: 'shared' };
  await assert.rejects(a.selectProvider(explicit, { mode: 'langchain', effort: 'invalid' }), { status: 400 });
  config.key = 'secret';
  await a.selectProvider(explicit, { mode: 'langchain', effort: 'high' });
  assert.equal(db.prepare('SELECT effort FROM assistant_preferences WHERE user_id=?').get(explicit.id).effort, null);
  assert.equal((await a.answer(explicit, ask)).answer, 'shared');
} finally { db.close(); }
console.log('PASS: offline CLI shims, health, lockdown, timeout, cleanup, mode routing and quotas.');
