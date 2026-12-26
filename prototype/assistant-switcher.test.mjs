import assert from 'node:assert/strict';

// Minimal DOM stub so assistant-ui.js & assistant-connect.js can be imported cleanly in Node.
globalThis.document = {
  documentElement: { dataset: {} },
  addEventListener() {},
  dispatchEvent() {},
  getElementById() { return null; },
  querySelector() { return null; },
};

const {
  CONNECT_AI_LOCAL_BODY,
  CONNECT_AI_HOSTED_BODY,
  CONNECT_AI_LOCAL_COPY,
  CONNECT_AI_HOSTED_COPY,
  usageLine,
  statusFromProviders,
  assistantStatusText,
  messageMeta,
  cliStatusMeta,
  cliHintText,
  renderDrawerSwitcher,
  isProviderUnavailableError,
  isNoAiConnectedError,
  unavailableProviderReason,
} = await import('./dist/assistant-ui.js');

const { renderAccountModelPanel } = await import('./dist/assistant-connect.js');

const sampleProviders = {
  localCliEnabled: true,
  active: { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'high' },
  cliProviders: [
    {
      id: 'claude',
      label: 'Claude Code',
      cli: 'claude',
      efforts: ['low', 'medium', 'high'],
      loginHint: 'claude auth login',
      models: [
        { id: 'claude-opus-5-6', label: 'Opus 5.6' },
        { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      ],
      installed: true,
      version: '2.1.348',
      auth: 'authenticated',
      authDetail: 'claude.ai pro firstParty',
      usable: true,
      hint: null,
    },
    {
      id: 'codex',
      label: 'Codex CLI',
      cli: 'codex',
      efforts: ['low', 'medium', 'high'],
      loginHint: 'codex login',
      models: [
        { id: '', label: 'Default model' },
        { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
      ],
      installed: true,
      version: '0.114.0',
      auth: 'authenticated',
      authDetail: 'ChatGPT',
      usable: true,
      hint: null,
    },
    {
      id: 'agy',
      label: 'Antigravity (AGY)',
      cli: 'agy',
      efforts: ['low', 'medium', 'high'],
      loginHint: 'agy login',
      models: [{ id: 'gemini-4-neon', label: 'Gemini Neon' }],
      installed: true,
      version: '1.4.2',
      auth: 'unauthenticated',
      authDetail: null,
      usable: false,
      hint: 'Sign in: agy login',
    },
  ],
  langchain: { available: true, configured: true, model: 'gemini-3.1-flash-lite', thinking: 'low' },
};

const noneLocalProviders = {
  localCliEnabled: true,
  active: { mode: 'none', provider: null, model: null, effort: null },
  cliProviders: [
    {
      id: 'claude',
      label: 'Claude Code',
      cli: 'claude',
      efforts: ['low', 'medium', 'high'],
      loginHint: 'claude auth login',
      models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }],
      installed: true,
      version: '2.1.348',
      auth: 'unauthenticated',
      authDetail: null,
      usable: false,
      hint: 'Sign in: claude auth login',
    },
    {
      id: 'codex',
      label: 'Codex CLI',
      cli: 'codex',
      efforts: ['low', 'medium', 'high'],
      loginHint: 'codex login',
      models: [{ id: '', label: 'Default model' }],
      installed: false,
      version: null,
      auth: 'uninstalled',
      authDetail: null,
      usable: false,
      hint: 'Install Codex CLI',
    },
    {
      id: 'agy',
      label: 'Antigravity (AGY)',
      cli: 'agy',
      efforts: ['low', 'medium', 'high'],
      loginHint: 'agy login',
      models: [{ id: 'gemini-4-neon', label: 'Gemini Neon' }],
      installed: true,
      version: '1.4.2',
      auth: 'unauthenticated',
      authDetail: null,
      usable: false,
      hint: 'Sign in: agy login',
    },
  ],
  langchain: { available: false, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
};

const noneHostedProviders = {
  localCliEnabled: false,
  active: { mode: 'none', provider: null, model: null, effort: null },
  cliProviders: [],
  langchain: { available: false, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
};

// 1. statusFromProviders & usageLine across null, none, unknown, CLI, and LangChain
assert.equal(usageLine(null), 'Fantasy football only');
assert.equal(usageLine(undefined), 'Fantasy football only');

const lcWithUsage = {
  mode: 'langchain',
  model: 'gemini-3.1-flash-lite',
  ownModel: false,
  configured: true,
  minuteRequestLimit: 10,
  globalDailyRequestLimit: 1000,
  maxConcurrent: 2,
  maxOutputTokens: 1200,
  dailyRequestLimit: 50,
  tokens: {
    share: 20,
    fiveHour: { limit: 50000, used: 12000, remaining: 38000 },
    week: { limit: 500000, used: 40000, remaining: 460000 },
  },
};

// Switching from langchain -> cli clears old limit/token numbers & sets ownModel=true
const cliStatus = statusFromProviders(sampleProviders, lcWithUsage);
assert.equal(cliStatus.mode, 'cli');
assert.equal(cliStatus.ownModel, true);
assert.equal(cliStatus.tokens, null, 'switching to CLI must clear old LangChain tokens');
assert.equal(cliStatus.minuteRequestLimit, null, 'switching to CLI must clear old minuteRequestLimit');
assert.equal(cliStatus.dailyRequestLimit, null, 'switching to CLI must clear old dailyRequestLimit');
assert.equal(
  usageLine(cliStatus),
  'Fantasy football only · Claude Code (Opus 5.6, high effort) · local CLI · not counted against Playbook limits',
);
assert.match(assistantStatusText(cliStatus), /Claude Code · Opus 5\.6 · high effort \(local CLI\)/);

const codexDefaultStatus = statusFromProviders({
  ...sampleProviders,
  active: { mode: 'cli', provider: 'codex', model: '', effort: 'low' },
});
assert.equal(
  usageLine(codexDefaultStatus),
  'Fantasy football only · Codex CLI (Default model, low effort) · local CLI · not counted against Playbook limits',
);

// mode 'none' sets configured=false, ownModel=false, all provider/model/thinking/tokens/limits null
const noneLocalStatus = statusFromProviders(noneLocalProviders, lcWithUsage);
assert.equal(noneLocalStatus.mode, 'none');
assert.equal(noneLocalStatus.localCliEnabled, true);
assert.equal(noneLocalStatus.configured, false);
assert.equal(noneLocalStatus.ownModel, false);
assert.equal(noneLocalStatus.provider, null);
assert.equal(noneLocalStatus.model, null);
assert.equal(noneLocalStatus.thinking, null);
assert.equal(noneLocalStatus.tokens, null);
assert.equal(noneLocalStatus.minuteRequestLimit, null);
assert.equal(noneLocalStatus.globalDailyRequestLimit, null);
assert.equal(noneLocalStatus.maxConcurrent, null);
assert.equal(noneLocalStatus.maxOutputTokens, null);
assert.equal(noneLocalStatus.dailyRequestLimit, null);
assert.equal(assistantStatusText(noneLocalStatus), 'Connect your AI to use the assistant.');
assert.equal(
  usageLine(noneLocalStatus),
  'Fantasy football only · free local answers work · connect your AI in Account for full analysis',
);

const noneHostedStatus = statusFromProviders(noneHostedProviders, lcWithUsage);
assert.equal(noneHostedStatus.mode, 'none');
assert.equal(noneHostedStatus.localCliEnabled, false);
assert.equal(noneHostedStatus.configured, false);
assert.equal(noneHostedStatus.ownModel, false);
assert.equal(noneHostedStatus.provider, null);
assert.equal(noneHostedStatus.model, null);
assert.equal(noneHostedStatus.thinking, null);
assert.equal(noneHostedStatus.tokens, null);
assert.equal(noneHostedStatus.minuteRequestLimit, null);
assert.equal(noneHostedStatus.globalDailyRequestLimit, null);
assert.equal(noneHostedStatus.maxConcurrent, null);
assert.equal(noneHostedStatus.maxOutputTokens, null);
assert.equal(noneHostedStatus.dailyRequestLimit, null);
assert.equal(
  assistantStatusText(noneHostedStatus),
  'AI analysis isn’t available on the hosted site yet · free local answers work.',
);
assert.equal(
  usageLine(noneHostedStatus),
  "Fantasy football only · free local answers work · AI analysis isn't available on the hosted site yet",
);

// Missing or unknown mode NEVER defaults to 'langchain' (must resolve to 'none', ownModel: false)
for (const badActive of [{}, { mode: '' }, { mode: 'byom' }, { mode: 'mystery' }]) {
  const s = statusFromProviders({ ...sampleProviders, active: badActive }, lcWithUsage);
  assert.equal(s.mode, 'none', `unknown/missing mode ${JSON.stringify(badActive)} must become 'none', never 'langchain'`);
  assert.equal(s.ownModel, false);
  assert.equal(s.configured, false);
  assert.equal(s.tokens, null);
}
assert.equal(usageLine({ mode: 'mystery' }), 'Fantasy football only');
assert.equal(assistantStatusText({ mode: 'mystery', localCliEnabled: true }), 'Connect your AI to use the assistant.');
assert.equal(
  assistantStatusText({ mode: 'mystery', localCliEnabled: false }),
  'AI analysis isn’t available on the hosted site yet · free local answers work.',
);

// LangChain mode with langchain.available: false resolves to 'none'
const unavailableLcActive = statusFromProviders({
  ...noneHostedProviders,
  active: { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' },
});
assert.equal(unavailableLcActive.mode, 'none');
assert.equal(unavailableLcActive.configured, false);

// LangChain usageLine with & without used counts
const lcLimitsOnly = {
  mode: 'langchain',
  model: 'gemini-3.1-flash-lite',
  ownModel: false,
  tokens: { share: 20, fiveHour: { limit: 50000 }, week: { limit: 500000 } },
};
assert.equal(
  usageLine(lcLimitsOnly),
  'Fantasy football only · LangChain backup (gemini-3.1-flash-lite) · 50,000 tokens per 5 hours, 500,000 per week',
);
assert.equal(
  usageLine(lcWithUsage),
  'Fantasy football only · LangChain backup (gemini-3.1-flash-lite) · 38,000 of 50,000 tokens left this 5 hours · 460,000 this week',
);

// 2. messageMeta accuracy (CLI including Codex empty model, LangChain, local tool)
assert.match(
  messageMeta({ provider: 'Codex CLI', model: '', ownModel: true, thinking: 'medium', usage: { inputTokens: 100, outputTokens: 50 }, source: { week: 8 } }, { mode: 'cli', provider: 'codex', effort: 'medium' }),
  /Codex CLI · Default model · medium effort · local CLI · 150 tokens · saved week 8 forecasts/,
);
assert.match(
  messageMeta({ provider: 'Playbook (Gemini)', model: 'gemini-3.1-flash-lite', ownModel: false, usage: { inputTokens: 80, outputTokens: 20 }, source: { week: 8 } }, { mode: 'langchain' }),
  /LangChain backup · gemini-3\.1-flash-lite · 100 tokens · saved week 8 forecasts/,
);
assert.match(
  messageMeta({ model: null, mode: 'trending' }),
  /Playbook trending · no AI tokens used/,
);
// S8: explicit request-time provider snapshot & server response precedence
const geminiReplyWithStaleCliActive = messageMeta(
  { provider: 'Playbook (Gemini)', model: 'gemini-3.1-flash-lite', ownModel: false, usage: { inputTokens: 80, outputTokens: 20 }, source: { week: 8 } },
  { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'high' },
);
assert.match(geminiReplyWithStaleCliActive, /LangChain backup · gemini-3\.1-flash-lite · 100 tokens · saved week 8 forecasts/);
assert.ok(!geminiReplyWithStaleCliActive.includes('local CLI'));

const cliOwnModelNullSnapshot = messageMeta(
  { mode: 'own_model', ownModel: true, provider: 'Claude Code', model: 'claude-opus-5-6', thinking: 'low', usage: { inputTokens: 40, outputTokens: 20 }, source: { week: 8 } },
  null,
);
assert.match(cliOwnModelNullSnapshot, /Claude Code · claude-opus-5-6 · low effort · local CLI · 60 tokens · saved week 8 forecasts/);

// 3. cliStatusMeta & cliHintText
assert.equal(cliStatusMeta({ installed: false }).label, 'Not installed');
assert.equal(cliStatusMeta({ installed: true, usable: true, auth: 'authenticated' }).label, 'Ready');
assert.equal(cliStatusMeta({ installed: true, usable: false, auth: 'unauthenticated' }).label, 'Sign in required');
assert.equal(cliStatusMeta({ installed: true, usable: false, auth: 'unknown' }).label, 'Unknown');
assert.equal(cliHintText(sampleProviders.cliProviders[2]), 'Sign in: agy login');
assert.equal(cliHintText({ installed: false, label: 'Codex CLI' }), 'Install Codex CLI');

// 4. Signed-out & loading branches (no API key / OpenRouter / BYOM mentions)
const signedOutDrawer = renderDrawerSwitcher({ phase: 'signed-out' });
assert.ok(signedOutDrawer.includes('Sign in'));
assert.ok(!signedOutDrawer.includes('asw-provider'));
assert.ok(!/BYOM|OpenRouter|API|connected model/i.test(signedOutDrawer));

const signedOutAccount = renderAccountModelPanel({ phase: 'signed-out' });
assert.ok(!/BYOM|OpenRouter|API|connected model/i.test(signedOutAccount));

const loadingDrawer = renderDrawerSwitcher({ phase: 'loading' });
assert.ok(loadingDrawer.includes('pb-shimmer-text'));

const loadingAccount = renderAccountModelPanel({ phase: 'loading' });
assert.ok(loadingAccount.includes('pb-shimmer-text'));
assert.ok(!loadingAccount.includes('op-skel'));

// 5. Mode 'none' + CLI available ("Connect your AI" local state)
const noneLocalAccount = renderAccountModelPanel({ phase: 'ready', data: noneLocalProviders, status: noneLocalStatus });
assert.ok(noneLocalAccount.includes('<h3>Connect your AI</h3>'), 'Account must render Connect your AI heading');
assert.ok(noneLocalAccount.includes(CONNECT_AI_LOCAL_BODY), 'Account must render local Connect your AI body');
assert.ok(!noneLocalAccount.includes(CONNECT_AI_LOCAL_COPY), 'Account card body must not repeat leading "Connect your AI." under the heading');
assert.ok(noneLocalAccount.includes('No AI connected'), 'Account active pill must say No AI connected');
assert.ok(noneLocalAccount.includes('Sign in: claude auth login'), 'Account must keep CLI sign-in hints');
assert.ok(noneLocalAccount.includes('data-am-refresh'), 'Account must render Re-check CLIs button');
assert.ok(!/LangChain|Gemini API backup|shared model|BYOM|OpenRouter|API key|GOOGLE_API_KEY|\.env/i.test(noneLocalAccount), 'Must hide Gemini backup when available:false and never mention BYOM/OpenRouter/API keys');
assert.ok(!noneLocalAccount.includes('data-am-use-langchain'), 'Must omit LangChain backup button when available:false');

const noneLocalDrawer = renderDrawerSwitcher({ phase: 'ready', data: noneLocalProviders });
assert.ok(noneLocalDrawer.includes(CONNECT_AI_LOCAL_COPY), 'Drawer must render local Connect your AI copy');
assert.ok(noneLocalDrawer.includes('data-asw-refresh'), 'Drawer must render Re-check button');
assert.ok(noneLocalDrawer.includes('href="#account"'), 'Local drawer must link to Account');
assert.ok(noneLocalDrawer.includes('Open Account'), 'Local drawer must keep Open Account button');
assert.ok(noneLocalDrawer.includes('Sign in: claude auth login'), 'Drawer must show CLI sign-in hints');
assert.ok(!noneLocalDrawer.includes('id="asw-provider"'), 'Drawer must not show dead select when nothing is usable');
assert.ok(!/LangChain|Gemini API backup|shared model|BYOM|OpenRouter|API key|\.env/i.test(noneLocalDrawer));

// 6. Mode 'none' + hosted (localCliEnabled: false, langchain.available: false)
const noneHostedAccount = renderAccountModelPanel({ phase: 'ready', data: noneHostedProviders, status: noneHostedStatus });
assert.ok(noneHostedAccount.includes('<h3>Connect your AI</h3>'), 'Hosted Account must render Connect your AI heading');
assert.ok(noneHostedAccount.includes(CONNECT_AI_HOSTED_BODY), 'Account must render hosted Connect your AI body');
assert.ok(!noneHostedAccount.includes(CONNECT_AI_HOSTED_COPY), 'Hosted Account card body must not repeat leading "Connect your AI." under the heading');
assert.ok(!noneHostedAccount.includes('data-am-refresh'), 'Hosted Account must not show dead Re-check button');
assert.ok(!noneHostedAccount.includes('Local CLI providers'), 'Hosted Account must omit Local CLI section');
assert.ok(!/LangChain|Gemini|BYOM|OpenRouter|API key|GOOGLE_API_KEY|\.env/i.test(noneHostedAccount));

const noneHostedDrawer = renderDrawerSwitcher({ phase: 'ready', data: noneHostedProviders });
assert.ok(noneHostedDrawer.includes(CONNECT_AI_HOSTED_COPY), 'Drawer must render hosted Connect your AI copy');
assert.ok(!noneHostedDrawer.includes('href="#account"'), 'Hosted drawer must NOT show Open Account link');
assert.ok(!noneHostedDrawer.includes('Open Account'), 'Hosted drawer must NOT render Open Account button');
assert.ok(!noneHostedDrawer.includes('data-asw-refresh'), 'Hosted drawer must not render dead Re-check button');
assert.ok(!noneHostedDrawer.includes('id="asw-provider"'), 'Hosted drawer must not render dead select');
assert.ok(!/LangChain|Gemini|BYOM|OpenRouter|API key|GOOGLE_API_KEY|\.env/i.test(noneHostedDrawer));

// Explicit guard: NO hosted text tells the user to connect in Account
for (const [label, text] of [
  ['hosted assistantStatusText', assistantStatusText(noneHostedStatus)],
  ['hosted usageLine', usageLine(noneHostedStatus)],
  ['CONNECT_AI_HOSTED_BODY', CONNECT_AI_HOSTED_BODY],
  ['CONNECT_AI_HOSTED_COPY', CONNECT_AI_HOSTED_COPY],
  ['hosted Account panel', noneHostedAccount],
  ['hosted Drawer switcher', noneHostedDrawer],
]) {
  assert.ok(
    !/connect[^.]*account|open account|in account|manage[^.]*account/i.test(text),
    `${label} must not tell hosted users to connect in Account: ${text}`,
  );
}

// 7. CLI active + langchain.available: false hides Gemini backup completely
const cliNoGemini = {
  ...sampleProviders,
  langchain: { available: false, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
};
const cliNoGeminiDrawer = renderDrawerSwitcher({ phase: 'ready', data: cliNoGemini });
assert.ok(cliNoGeminiDrawer.includes('id="asw-provider"'));
assert.ok(!cliNoGeminiDrawer.includes('value="langchain"'), 'Drawer must hide LangChain when langchain.available is false');
assert.ok(!cliNoGeminiDrawer.includes('LangChain'), 'Drawer must not mention LangChain when unavailable');
assert.ok(!cliNoGeminiDrawer.includes('BYOM'));

const cliNoGeminiAccount = renderAccountModelPanel({ phase: 'ready', data: cliNoGemini, status: cliStatus });
assert.ok(cliNoGeminiAccount.includes('Local CLI providers'));
assert.ok(!cliNoGeminiAccount.includes('data-am-use-langchain'), 'Account must hide LangChain when langchain.available is false');
assert.ok(!cliNoGeminiAccount.includes('LangChain'));
assert.ok(!/BYOM|OpenRouter|API key/i.test(cliNoGeminiAccount));

// 8. CLI active + langchain.available: true keeps LangChain backup + limits
const readyDrawer = renderDrawerSwitcher({ phase: 'ready', data: sampleProviders });
assert.ok(readyDrawer.includes('id="asw-provider"'));
assert.ok(readyDrawer.includes('id="asw-model"'));
assert.ok(readyDrawer.includes('id="asw-effort"'));
assert.ok(/value="cli:agy"[^>]*disabled/.test(readyDrawer), 'unusable agy option must be disabled');
assert.ok(readyDrawer.includes('Sign in: agy login'));
assert.ok(readyDrawer.includes('LangChain (Gemini API backup)'));
assert.ok(readyDrawer.includes('data-asw-refresh'));
assert.ok(!readyDrawer.includes('BYOM'));

const lcDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: { ...sampleProviders, active: { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' } },
});
assert.match(lcDrawer, /<label class="asw-field" hidden><span>Effort<\/span>/);

const readyAccountLcActive = renderAccountModelPanel({
  phase: 'ready',
  data: { ...sampleProviders, active: { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' } },
  status: lcWithUsage,
});
assert.ok(readyAccountLcActive.includes('Use LangChain backup') || readyAccountLcActive.includes('data-am-use-langchain'));
assert.ok(readyAccountLcActive.includes('38,000 of 50,000 left'), 'LangChain active Account panel must show token meters');

const readyAccountCliActive = renderAccountModelPanel({ phase: 'ready', data: sampleProviders, status: cliStatus });
assert.ok(readyAccountCliActive.includes('Local CLI providers'));
assert.ok(readyAccountCliActive.includes('Re-check CLIs'));
assert.ok(readyAccountCliActive.includes('v2.1.348'));
assert.ok(readyAccountCliActive.includes('Sign in: agy login'));
assert.ok(readyAccountCliActive.includes('Use LangChain backup'));
assert.ok(!readyAccountCliActive.includes('38,000 of 50,000'), 'CLI active Account panel must not show stale LangChain token meters');
assert.match(readyAccountCliActive, /data-am-cli-use="agy"[^>]*disabled/);

// Codex empty model id renders selected Default model option
const codexDefaultDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: { ...sampleProviders, active: { mode: 'cli', provider: 'codex', model: '', effort: 'low' } },
});
assert.ok(codexDefaultDrawer.includes('<option value="" selected>Default model</option>'));

// Unusable active CLI keeps option selected and disables model/effort
const unusableActiveDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: { ...sampleProviders, active: { mode: 'cli', provider: 'agy', model: 'gemini-4-neon', effort: 'low' } },
});
assert.match(unusableActiveDrawer, /<option value="cli:agy" selected[^>]*>Antigravity \(AGY\) — Sign in required<\/option>/);
assert.match(unusableActiveDrawer, /<select id="asw-model" data-asw-model disabled>/);
assert.match(unusableActiveDrawer, /<select id="asw-effort" data-asw-effort disabled>/);

// 9. B-001 unconfigured LangChain (when available: true) + 409 error helpers
const unconfiguredLcData = {
  ...sampleProviders,
  langchain: { available: true, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
};
const unconfiguredLcDrawer = renderDrawerSwitcher({ phase: 'ready', data: unconfiguredLcData });
assert.match(unconfiguredLcDrawer, /<option value="langchain"[^>]*disabled[^>]*>LangChain \(Gemini API backup\) — Not configured on this server<\/option>/);
const unconfiguredLcAccount = renderAccountModelPanel({ phase: 'ready', data: unconfiguredLcData, status: cliStatus });
assert.match(unconfiguredLcAccount, /data-am-use-langchain[^>]*disabled/);

assert.equal(isProviderUnavailableError({ status: 409, code: 'PROVIDER_UNAVAILABLE' }), true);
assert.equal(isProviderUnavailableError({ status: 409, code: 'NO_AI_CONNECTED' }), false);
assert.equal(isProviderUnavailableError({ status: 409, code: 'CONFLICT_LOCKED' }), false);
assert.equal(isNoAiConnectedError({ code: 'NO_AI_CONNECTED' }, 409), true);
assert.equal(isNoAiConnectedError({ code: 'PROVIDER_UNAVAILABLE' }, 409), false);
assert.match(unavailableProviderReason(unconfiguredLcData, { mode: 'langchain' }), /not configured/i);
assert.match(unavailableProviderReason(cliNoGemini, { mode: 'langchain' }), /not available/i);
assert.match(unavailableProviderReason(sampleProviders, { mode: 'byom' }), /not supported/i);
assert.match(unavailableProviderReason(sampleProviders, { mode: 'cli', provider: 'agy' }), /agy login/i);

// 10. XSS escaping
const xssProviders = {
  localCliEnabled: true,
  active: { mode: 'cli', provider: 'bad', model: '"><img src=x onerror=alert(1)>', effort: 'low' },
  cliProviders: [
    {
      id: 'bad',
      label: '<script>evilLabel()</script>',
      cli: 'bad',
      efforts: ['low'],
      loginHint: '<svg onload=alert(1)>',
      models: [{ id: '"><img src=x onerror=alert(1)>', label: '<b>BadModel</b>' }],
      installed: true,
      version: '1.0<script>v</script>',
      auth: 'unauthenticated',
      authDetail: '<script>d</script>',
      usable: false,
      hint: 'Sign in: <script>alert(2)</script>',
    },
  ],
  langchain: { available: true, configured: false, model: '<script>lc</script>', thinking: 'low' },
};
const xssDrawer = renderDrawerSwitcher({ phase: 'ready', data: xssProviders, error: '<script>err</script>' });
assert.ok(!xssDrawer.includes('<script>') && !xssDrawer.includes('<img '));
assert.ok(xssDrawer.includes('&lt;script&gt;evilLabel()&lt;/script&gt;'));
assert.ok(xssDrawer.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
assert.ok(xssDrawer.includes('&lt;script&gt;err&lt;/script&gt;'));

const xssAccount = renderAccountModelPanel({ phase: 'ready', data: xssProviders, note: '<script>note</script>', noteTone: 'is-error' });
assert.ok(!xssAccount.includes('<script>') && !xssAccount.includes('<img '));
assert.ok(xssAccount.includes('&lt;script&gt;evilLabel()&lt;/script&gt;'));
assert.ok(xssAccount.includes('&lt;script&gt;note&lt;/script&gt;'));

console.log('PASS: assistant switcher unit tests (mode none local/hosted, CLI, LangChain available/hidden, cleared limits, Connect your AI, 409 NO_AI_CONNECTED, XSS escaping, zero BYOM/OpenRouter).');
