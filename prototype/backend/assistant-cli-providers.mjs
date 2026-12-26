import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { stripVTControlCharacters as clean } from 'node:util';

export function isLocalCliEnabled(env = process.env) {
  if (env.PLAYBOOK_LOCAL_CLI_PROVIDERS === 'false') return false;
  if (env.PLAYBOOK_LOCAL_CLI_PROVIDERS === 'true') return true;
  return env.NODE_ENV !== 'production';
}

const efforts = ['low', 'medium', 'high'];
export const CLI_PROVIDERS = [
  {
    id: 'claude', label: 'Claude Code', cli: 'claude', efforts, loginHint: 'claude auth login',
    models: [
      { id: 'claude-opus-5-6', label: 'Opus 5.6' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ],
  },
  {
    id: 'codex', label: 'Codex CLI', cli: 'codex', efforts, loginHint: 'codex login',
    models: [
      { id: '', label: 'Default model' },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    ],
  },
  {
    id: 'agy', label: 'Antigravity (AGY)', cli: 'agy', efforts, loginHint: 'agy login',
    models: [
      { id: 'gemini-4-neon', label: 'Gemini Neon' },
      { id: 'gemini-4-carbon', label: 'Gemini Carbon' },
      { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen' },
    ],
  },
];

function fail(status, message) {
  throw Object.assign(new Error(message), { status, safe: true });
}

export function validateCli({ provider, model, effort }) {
  const entry = CLI_PROVIDERS.find(p => p.id === provider);
  if (!entry) fail(400, 'Choose a supported CLI provider.');
  if (effort !== undefined && !efforts.includes(effort)) fail(400, 'Invalid reasoning effort.');
  if (!(provider === 'codex' && model === '') &&
      (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(model)))
    fail(400, 'Invalid CLI model name.');
  return entry;
}

const resolved = new Map();
let healthCaches = new WeakMap();
export function clearCliCache() {
  resolved.clear();
  healthCaches = new WeakMap();
}

// Never execute a batch or PowerShell script. Extract only its quoted npm entry point.
function findCli(name, pathValue, windows) {
  for (const raw of pathValue.split(windows ? ';' : ':')) {
    const dir = raw.replace(/^"|"$/g, '');
    if (!isAbsolute(dir)) continue;
    for (const ext of windows ? ['.exe', '.cmd', '.bat', '.ps1'] : ['']) {
      const path = join(dir, name + ext);
      try {
        if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
        if (!windows) accessSync(path, constants.X_OK);
        if (!ext || ext === '.exe') return { command: path, prefixArgs: [], path };
        const shim = readFileSync(path, 'utf8');
        const script = shim.match(/"(?:%dp0%|\$basedir)[\\/]([^"\r\n]+\.[cm]?js)"/i);
        const native = shim.match(/"%dp0%[\\/](?!node\.exe")([^"\r\n]+\.exe)"/i);
        if (!script && !native) continue;
        const parts = (script || native)[1].split(/[\\/]/);
        if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':'))) continue;
        const target = resolve(dir, ...parts);
        const rel = relative(resolve(dir), target);
        if (rel.startsWith('..') || isAbsolute(rel) || !statSync(target, { throwIfNoEntry: false })?.isFile()) continue;
        if (!script) return { command: target, prefixArgs: [], path };
        const node = join(dir, 'node.exe');
        const sibling = statSync(node, { throwIfNoEntry: false });
        if (sibling && !sibling.isFile()) continue;
        return { command: sibling ? node : process.execPath, prefixArgs: [target], path };
      } catch {
        // Inaccessible PATH entry.
      }
    }
  }
  return null;
}

function pathValue(env = process.env) {
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
  return key ? env[key] ?? '' : '';
}

export function resolveCli(name, { env = process.env, platform = process.platform } = {}) {
  if (!CLI_PROVIDERS.some(p => p.cli === name)) return null;
  const path = pathValue(env);
  const key = JSON.stringify([name, path, platform]);
  if (!resolved.has(key)) resolved.set(key, findCli(name, path, platform === 'win32'));
  return resolved.get(key);
}

export function spawnCli(cli, args, { spawn: launch = spawn, ...opts } = {}) {
  return launch(cli.command, [...cli.prefixArgs, ...args], { ...opts, shell: false, windowsHide: true });
}

function execute(cli, args, timeoutMs, opts, input) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32';
    const { signal, ...options } = opts;
    signal?.throwIfAborted();
    const child = spawnCli(cli, args, { ...options, detached: !windows, stdio: ['pipe', 'pipe', 'pipe'] });
    let settled = false;
    const stop = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      let killed = false;
      const killChild = () => {
        if (killed) return;
        killed = true;
        try { child.kill('SIGKILL'); } catch {}
      };
      const finish = () => {
        clearTimeout(fallback);
        child.off('exit', finish);
        child.off('close', finish);
        killChild();
        reject(error);
      };
      child.once('exit', finish);
      child.once('close', finish);
      const fallback = setTimeout(finish, 500);
      fallback.unref?.();
      if (Number.isInteger(child.pid)) {
        if (windows) {
          // Keep the parent alive until taskkill has enumerated its descendants.
          try {
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'],
              { shell: false, windowsHide: true, stdio: 'ignore' });
            killer.once('error', killChild);
            killer.once('close', killChild);
            killer.unref();
            return;
          } catch {}
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        }
      }
      killChild();
    };
    const timer = setTimeout(() => stop(Object.assign(new Error('CLI timeout'), {
      name: 'TimeoutError',
    })), timeoutMs);
    const abort = () => stop(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    timer.unref?.();
    const output = { stdout: '', stderr: '' };
    for (const [stream, limit] of [['stdout', 2 * 1024 * 1024], ['stderr', 65536]]) {
      let size = 0;
      child[stream].setEncoding('utf8');
      child[stream].on('data', chunk => {
        if (settled) return;
        size += Buffer.byteLength(chunk);
        if (size > limit) stop(new Error('CLI output limit exceeded'));
        else output[stream] += chunk;
      });
    }
    const finish = (error, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve({ code, ...output });
    };
    child.on('error', error => finish(error));
    child.on('close', code => finish(null, code));
    child.stdin.on('error', () => {}); // May close early on an authentication failure.
    child.stdin.end(input);
  });
}

export function runCli(cli, args, timeoutMs = 10000, env) {
  return execute(cli, args, timeoutMs, { env });
}

// Probes and calls use the signed-in plan, including on a same-computer server.
function cliEnv(env = process.env) {
  const copy = { ...env };
  for (const key of Object.keys(copy))
    if (/^(OPENAI_API_KEY|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|CODEX_API_KEY)$/i.test(key))
      delete copy[key];
  return copy;
}

async function probe(entry, deps) {
  const { id, loginHint } = entry;
  const info = { ...entry, installed: false, version: null, auth: 'unknown', authDetail: null,
    usable: false, hint: 'Install ' + entry.label };
  try {
    const cli = (deps.resolve || resolveCli)(entry.cli, deps);
    if (!cli) return info;
    Object.assign(info, { installed: true, auth: 'unauthenticated', hint: 'Sign in: ' + loginHint });
    const run = args => (deps.run || runCli)(cli, args, 10000, cliEnv(deps.env));
    const version = await run(['--version']);
    info.version = clean(version.stdout || version.stderr || '').match(/\bv?\d+(?:\.\d+)+(?:-[\w.-]+)?/)?.[0] || null;
    const status = await run(id === 'claude' ? ['auth', 'status'] : id === 'codex' ? ['login', 'status'] : ['models']);
    const out = clean([status.stdout, status.stderr].join('\n')).trim();
    if (status.code !== 0) return info;
    if (id === 'claude') {
      const { loggedIn, authMethod, subscriptionType, planTier, apiProvider } = JSON.parse(clean(status.stdout));
      if (loggedIn !== true) return info;
      // Only known account descriptors may leave the host.
      const labels = [authMethod, subscriptionType, planTier, apiProvider].filter(value =>
        typeof value === 'string' && /^(claude\.ai|oauth|pro|max|team|enterprise|free|firstParty|bedrock|vertex|api_key|max_5x|max_20x)$/i.test(value));
      info.authDetail = [...new Set(labels)].join(' ') || 'Claude account';
    } else if (id === 'codex') {
      if (!/logged in/i.test(out) || /not logged in/i.test(out)) return info;
      info.authDetail = /ChatGPT/i.test(out) ? 'ChatGPT' : 'Codex account';
    } else {
      if (!out || /please sign in|not logged in|not authenticated|sign in to view/i.test(out)) return info;
      info.authDetail = 'Antigravity account';
    }
    return { ...info, usable: true, auth: 'authenticated', hint: null };
  } catch {
    return info;
  }
}

const defaults = {};
export async function checkCliProvider(id, deps = defaults) {
  const entry = CLI_PROVIDERS.find(p => p.id === id);
  if (!entry) fail(400, 'Unknown CLI provider.');
  if (!isLocalCliEnabled(deps.env)) fail(403, 'Local CLI providers are disabled.');
  if (!healthCaches.has(deps)) healthCaches.set(deps, new Map());
  const cache = healthCaches.get(deps);
  const now = (deps.now || Date.now)();
  const key = JSON.stringify([id, pathValue(deps.env), deps.platform ?? process.platform]);
  if (!(cache.get(key)?.until > now))
    cache.set(key, { until: now + 30000, result: probe(entry, deps) });
  return structuredClone(await cache.get(key).result);
}

export function checkAllCliProviders(deps = defaults) {
  if (!isLocalCliEnabled(deps.env)) return Promise.resolve([]);
  return Promise.all(CLI_PROVIDERS.map(p => checkCliProvider(p.id, deps)));
}

async function argumentsFor({ provider, model, effort }, system, timeoutMs, dir) {
  if (provider === 'codex') {
    const disabled = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use',
      'computer_use', 'image_generation', 'multi_agent', 'in_app_browser'];
    return [
      'exec', '--json', '--skip-git-repo-check', '--ignore-user-config',
      '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
      '-c', 'developer_instructions=' + JSON.stringify(system),
      '-c', 'model_reasoning_effort=' + JSON.stringify(effort || 'low'),
      ...disabled.flatMap(flag => ['--disable', flag]), ...(model ? ['-m', model] : []), '-',
    ];
  }
  const options = ['--model', model, ...(effort ? ['--effort', effort] : [])];
  if (provider === 'agy') return [
    '-p', '--output-format', 'json', '--disable-slash-commands', '--sandbox', '--mode', 'plan',
    '--print-timeout', Math.max(1, Math.ceil(timeoutMs / 1000)) + 's', ...options,
  ];
  const mcp = join(dir, 'mcp.json'), prompt = join(dir, 'system-prompt.md');
  await writeFile(mcp, '{"mcpServers":{}}', { mode: 0o600 });
  await writeFile(prompt, system, { mode: 0o600 });
  return [
    '-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--mcp-config', mcp,
    '--permission-mode', 'dontAsk', '--setting-sources', '', '--system-prompt-file', prompt, ...options,
  ];
}

function parseOutput(entry, { code, stdout, stderr }) {
  const raw = clean(stdout).trim();
  let events;
  try {
    const parsed = JSON.parse(raw);
    events = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    events = raw.split(/\r?\n/).map(line => {
      try { return JSON.parse(line); } catch { return null; }
    });
  }
  events = events.filter(e => e && typeof e === 'object' && !Array.isArray(e));
  const failed = events.some(e => e?.is_error || e?.error || ['error', 'turn.failed'].includes(e?.type));
  if (code !== 0 || failed) {
    const diagnostics = stderr + '\n' + raw;
    if (/rate.limit|quota|too many requests|\b429\b/i.test(diagnostics))
      fail(429, entry.label + ' reached its usage limit. Try again later.');
    if (/auth|sign in|login|log in|logged in|\b40[13]\b/i.test(diagnostics))
      fail(503, 'Sign in: ' + entry.loginHint);
    fail(502, entry.label + ' could not complete the request. Check the selected model.');
  }
  let text = '', usage = {};
  for (const e of events) {
    if (entry.id === 'codex') {
      if (e.type === 'item.completed' && e.item?.type === 'agent_message' &&
          typeof e.item.text === 'string' && e.item.text) text = e.item.text;
      if (e.type === 'turn.completed') usage = e.usage || {};
    } else {
      const value = entry.id === 'claude' ? e.result :
        e.result ?? e.response ?? e.text ?? e.output ?? e.content ?? e.message?.content;
      if (typeof value === 'string') text = value;
      if (entry.id === 'agy' && Array.isArray(value)) {
        const blocks = value.filter(b => b?.type === 'text' && b.thought !== true && typeof b.text === 'string');
        if (blocks.length) text = blocks.map(b => b.text).join('\n');
      }
      if (e.usage) usage = e.usage;
    }
  }
  if (entry.id !== 'codex' && (!events.length || typeof events[0]?.answer === 'string' ||
      typeof events[0]?.clarify === 'string' || events[0]?.offTopic === true)) text = raw;
  if (typeof text !== 'string' || !text.trim()) fail(502, entry.label + ' returned no answer.');
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return { text: text.trim(), usage: {
    input_tokens: count(usage.input_tokens ?? usage.prompt_tokens ?? usage.inputTokens),
    output_tokens: count(usage.output_tokens ?? usage.completion_tokens ?? usage.outputTokens),
  } };
}

export async function callCliProvider(selection, { system, user, signal, timeoutMs = 45000 }, deps = defaults) {
  const entry = validateCli(selection);
  if (!isLocalCliEnabled(deps.env)) fail(403, 'Local CLI providers are disabled.');
  const cli = (deps.resolve || resolveCli)(entry.cli, deps);
  if (!cli) fail(503, 'Install ' + entry.label + ' and refresh providers.');
  const dir = await (deps.mkdtemp || mkdtemp)(join(tmpdir(), 'playbook-cli-'));
  try {
    const args = await argumentsFor(selection, system, timeoutMs, dir);
    const input = entry.id === 'agy' ? 'System instructions:\n' + system + '\n\n' + user : user;
    const output = await execute(cli, args, timeoutMs, {
      cwd: dir, signal, env: cliEnv(deps.env), spawn: deps.spawn,
    }, input);
    return parseOutput(entry, output);
  } catch (error) {
    if (error?.name !== 'TimeoutError') throw error;
    throw Object.assign(new Error(entry.label + ' did not respond within ' + Math.round(timeoutMs / 1000) +
      ' seconds. You can retry manually; no automatic retry or model switch was made.'),
      { name: 'TimeoutError', status: 504, safe: true });
  } finally {
    await (deps.rm || rm)(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}

export function createCliProviders(deps = defaults) {
  return {
    get enabled() { return isLocalCliEnabled(deps.env); },
    checkAll: () => checkAllCliProviders(deps),
    clearCache: clearCliCache,
    call: (selection, request) => callCliProvider(selection, request, deps),
  };
}
