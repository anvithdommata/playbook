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
  usageLine,
  statusFromProviders,
  assistantStatusText,
  messageMeta,
  cliStatusMeta,
  cliHintText,
  renderDrawerSwitcher,
  isProviderUnavailableError,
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
  byom: {
    connected: { provider: 'openrouter', label: 'OpenRouter', model: 'openrouter/auto', hint: '…1234', source: 'oauth' },
    available: true,
    providers: { openrouter: { label: 'OpenRouter', defaultModel: 'openrouter/auto', keyHint: 'sk-or-' } },
  },
  langchain: { configured: true, model: 'gemini-3.1-flash-lite', thinking: 'low' },
};

// 1. usageLine across null, CLI (named & Codex default), BYOM, and LangChain (with & without used tokens)
assert.equal(usageLine(null), 'Fantasy football only');
assert.equal(usageLine(undefined), 'Fantasy football only');

const cliStatus = statusFromProviders(sampleProviders);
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

const byomStatus = statusFromProviders({
  ...sampleProviders,
  active: { mode: 'byom', provider: 'openrouter', model: 'openrouter/auto', effort: 'low' },
});
assert.equal(
  usageLine(byomStatus),
  'Fantasy football only · using your OpenRouter model (openrouter/auto) · not counted against Playbook limits',
);
// Legacy ownModel shape without explicit mode
assert.equal(
  usageLine({ ownModel: true, provider: 'Anthropic', model: 'claude-haiku-5-5' }),
  'Fantasy football only · using your Anthropic model (claude-haiku-5-5) · not counted against Playbook limits',
);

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

const lcWithUsage = {
  ...lcLimitsOnly,
  tokens: {
    share: 20,
    fiveHour: { limit: 50000, used: 12000, remaining: 38000 },
    week: { limit: 500000, used: 40000, remaining: 460000 },
  },
};
assert.equal(
  usageLine(lcWithUsage),
  'Fantasy football only · LangChain backup (gemini-3.1-flash-lite) · 38,000 of 50,000 tokens left this 5 hours · 460,000 this week',
);

// 2. messageMeta accuracy (CLI including Codex empty model, BYOM, LangChain, local tool)
assert.match(
  messageMeta({ provider: 'Codex CLI', model: '', ownModel: true, thinking: 'medium', usage: { inputTokens: 100, outputTokens: 50 }, source: { week: 8 } }, { mode: 'cli', provider: 'codex', effort: 'medium' }),
  /Codex CLI · Default model · medium effort · local CLI · 150 tokens · saved week 8 forecasts/,
);
assert.match(
  messageMeta({ provider: 'OpenRouter', model: 'openrouter/auto', ownModel: true, usage: { inputTokens: 200, outputTokens: 100 }, source: { week: 8 } }, { mode: 'byom' }),
  /Your OpenRouter model · openrouter\/auto · 300 tokens · saved week 8 forecasts/,
);
assert.match(
  messageMeta({ provider: 'Playbook (Gemini)', model: 'gemini-3.1-flash-lite', ownModel: false, usage: { inputTokens: 80, outputTokens: 20 }, source: { week: 8 } }, { mode: 'langchain' }),
  /LangChain backup · gemini-3\.1-flash-lite · 100 tokens · saved week 8 forecasts/,
);
assert.match(
  messageMeta({ model: null, mode: 'trending' }),
  /Playbook trending · no AI tokens used/,
);
// S8: explicit request-time provider snapshot & server response precedence (never misattribute Gemini/LangChain as local CLI)
const geminiReplyWithStaleCliActive = messageMeta(
  { provider: 'Playbook (Gemini)', model: 'gemini-3.1-flash-lite', ownModel: false, usage: { inputTokens: 80, outputTokens: 20 }, source: { week: 8 } },
  { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'high' },
);
assert.match(geminiReplyWithStaleCliActive, /LangChain backup · gemini-3\.1-flash-lite · 100 tokens · saved week 8 forecasts/);
assert.ok(!geminiReplyWithStaleCliActive.includes('local CLI'), 'Gemini/LangChain reply must not be misattributed as local CLI');

const explicitServerModeMeta = messageMeta(
  { mode: 'cli', provider: 'Claude Code', model: 'claude-sonnet-5-5', effort: 'medium', ownModel: true, usage: { inputTokens: 40, outputTokens: 60 } },
  { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' },
);
assert.match(explicitServerModeMeta, /Claude Code · claude-sonnet-5-5 · medium effort · local CLI · 100 tokens/);

const explicitLangchainModeMeta = messageMeta(
  { mode: 'langchain', provider: 'Playbook (Gemini)', model: 'gemini-3.1-flash-lite', usage: { inputTokens: 50, outputTokens: 50 } },
  { mode: 'cli', provider: 'claude', effort: 'high' },
);
assert.match(explicitLangchainModeMeta, /LangChain backup · gemini-3\.1-flash-lite · 100 tokens/);
assert.ok(!explicitLangchainModeMeta.includes('local CLI'));

// S8: backend returns mode='own_model' + ownModel=true for BOTH CLI and BYOM; even with null active snapshot, CLI providers must attribute as local CLI with effort (never "Your Claude Code model")
const cliOwnModelNullSnapshot = messageMeta(
  { mode: 'own_model', ownModel: true, provider: 'Claude Code', model: 'claude-opus-5-6', thinking: 'low', usage: { inputTokens: 40, outputTokens: 20 }, source: { week: 8 } },
  null,
);
assert.match(cliOwnModelNullSnapshot, /Claude Code · claude-opus-5-6 · low effort · local CLI · 60 tokens · saved week 8 forecasts/);
assert.ok(!cliOwnModelNullSnapshot.includes('Your Claude Code model'));

const byomOwnModelNullSnapshot = messageMeta(
  { mode: 'own_model', ownModel: true, provider: 'Anthropic', model: 'claude-sonnet-4', usage: { inputTokens: 40, outputTokens: 20 }, source: { week: 8 } },
  null,
);
assert.match(byomOwnModelNullSnapshot, /Your Anthropic model · claude-sonnet-4 · 60 tokens · saved week 8 forecasts/);
assert.ok(!byomOwnModelNullSnapshot.includes('local CLI'));

// 3. cliStatusMeta & cliHintText
assert.equal(cliStatusMeta({ installed: false }).label, 'Not installed');
assert.equal(cliStatusMeta({ installed: true, usable: true, auth: 'authenticated' }).label, 'Ready');
assert.equal(cliStatusMeta({ installed: true, usable: false, auth: 'unauthenticated' }).label, 'Sign in required');
assert.equal(cliStatusMeta({ installed: true, usable: false, auth: 'unknown' }).label, 'Unknown');
assert.equal(cliHintText(sampleProviders.cliProviders[2]), 'Sign in: agy login');
assert.equal(cliHintText({ installed: false, label: 'Codex CLI' }), 'Install Codex CLI');

// 4. Drawer switcher rendering & branches
const signedOutDrawer = renderDrawerSwitcher({ phase: 'signed-out' });
assert.ok(signedOutDrawer.includes('Sign in'));
assert.ok(!signedOutDrawer.includes('asw-provider'));

const loadingDrawer = renderDrawerSwitcher({ phase: 'loading' });
assert.ok(loadingDrawer.includes('pb-shimmer-text'));

const readyDrawer = renderDrawerSwitcher({ phase: 'ready', data: sampleProviders });
assert.ok(readyDrawer.includes('id="asw-provider"'));
assert.ok(readyDrawer.includes('id="asw-model"'));
assert.ok(readyDrawer.includes('id="asw-effort"'));
assert.ok(readyDrawer.includes('value="cli:agy"  disabled') || /value="cli:agy"[^>]*disabled/.test(readyDrawer), 'unusable agy option must be disabled');
assert.ok(readyDrawer.includes('Sign in: agy login'));
assert.ok(readyDrawer.includes('BYOM · OpenRouter'));
assert.ok(readyDrawer.includes('LangChain (Gemini API backup)'));
assert.ok(readyDrawer.includes('data-asw-refresh'));

// Effort hidden cleanly when in langchain mode
const lcDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: { ...sampleProviders, active: { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' } },
});
assert.match(lcDrawer, /<label class="asw-field" hidden><span>Effort<\/span>/);

// S11 / Opus #3: localCliEnabled: false hides CLI options, Refresh button, and Account CLI section
const noLocalCliData = {
  ...sampleProviders,
  localCliEnabled: false,
  active: { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' },
};
const noLocalCliDrawer = renderDrawerSwitcher({ phase: 'ready', data: noLocalCliData });
assert.ok(!noLocalCliDrawer.includes('value="cli:'), 'drawer must not render CLI options when localCliEnabled is false');
assert.ok(!noLocalCliDrawer.includes('data-asw-refresh'), 'drawer must not render Refresh button when localCliEnabled is false');
const noLocalCliAccount = renderAccountModelPanel({ phase: 'ready', data: noLocalCliData, status: lcWithUsage });
assert.ok(!noLocalCliAccount.includes('Local CLI providers'), 'Account panel must omit CLI section when localCliEnabled is false');
assert.ok(!noLocalCliAccount.includes('data-am-cli-card'), 'Account panel must omit CLI cards when localCliEnabled is false');
assert.ok(!noLocalCliAccount.includes('data-am-refresh'), 'Account panel must omit Re-check CLIs button when localCliEnabled is false');

// S10 / Opus #2 / B2-007: active & inactive disconnected BYOM renders disabled BYOM option with reason
const disconnectedByomDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: {
    ...sampleProviders,
    active: { mode: 'byom', provider: 'openrouter', model: '', effort: 'low' },
    byom: { connected: null, available: true, providers: sampleProviders.byom.providers },
  },
});
assert.ok(
  disconnectedByomDrawer.includes('<option value="byom" selected disabled>BYOM — Not connected (connect in Account)</option>'),
  'active disconnected BYOM must render selected disabled placeholder option',
);
assert.ok(!disconnectedByomDrawer.includes('value="cli:claude" selected'), 'must not silently select first CLI when BYOM is active but disconnected');

const inactiveDisconnectedByomDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: {
    ...sampleProviders,
    active: { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'low' },
    byom: { connected: null, available: true, providers: sampleProviders.byom.providers },
  },
});
assert.match(
  inactiveDisconnectedByomDrawer,
  /<option value="byom"\s+disabled>BYOM — Not connected \(connect in Account\)<\/option>/,
  'B2-007: drawer must include disabled BYOM option even when another provider is active',
);

const unavailableDisconnectedByomDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: {
    ...sampleProviders,
    active: { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'low' },
    byom: { connected: null, available: false, providers: sampleProviders.byom.providers },
  },
});
assert.match(
  unavailableDisconnectedByomDrawer,
  /<option value="byom"\s+disabled>BYOM — Credential key unavailable<\/option>/,
  'B2-007: drawer must show Credential key unavailable when BYOM is disconnected and credential key is missing',
);

// Opus #3: active selected CLI that is !usable (model/effort dropdowns disabled, its own option present & selected)
const unusableActiveDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: {
    ...sampleProviders,
    active: { mode: 'cli', provider: 'agy', model: 'gemini-4-neon', effort: 'low' },
  },
});
assert.match(unusableActiveDrawer, /<option value="cli:agy" selected[^>]*>Antigravity \(AGY\) — Sign in required<\/option>/);
assert.match(unusableActiveDrawer, /<select id="asw-model" data-asw-model disabled>/);
assert.match(unusableActiveDrawer, /<select id="asw-effort" data-asw-effort disabled>/);

// Opus #3: drawer Codex model dropdown selecting value="" ("Default model")
const codexDefaultDrawer = renderDrawerSwitcher({
  phase: 'ready',
  data: {
    ...sampleProviders,
    active: { mode: 'cli', provider: 'codex', model: '', effort: 'low' },
  },
});
assert.ok(
  codexDefaultDrawer.includes('<option value="" selected>Default model</option>'),
  'Codex empty model id must render selected Default model option',
);

// 5. Account panel rendering & shimmer-text (zero .op-skel)
const loadingAccount = renderAccountModelPanel({ phase: 'loading' });
assert.ok(loadingAccount.includes('pb-shimmer-text'));
assert.ok(!loadingAccount.includes('op-skel'));

const readyAccount = renderAccountModelPanel({ phase: 'ready', data: sampleProviders, status: lcWithUsage });
assert.ok(readyAccount.includes('Local CLI providers'));
assert.ok(readyAccount.includes('Re-check CLIs'));
assert.ok(readyAccount.includes('v2.1.348'));
assert.ok(readyAccount.includes('Sign in: agy login'));
assert.ok(readyAccount.includes('Use connected BYOM'));
assert.ok(readyAccount.includes('Use LangChain backup'));
assert.ok(!readyAccount.includes('can’t be connected'), 'stale prose claiming subscriptions can never be used must be removed');
// Unusable agy button must be disabled
assert.match(readyAccount, /data-am-cli-use="agy"[^>]*disabled/);

// 6. B-001: Unavailable LangChain / BYOM disabled with clear inline reason + 409 helper checks
{
  const unconfiguredLcData = {
    ...sampleProviders,
    langchain: { configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
  };
  const unconfiguredLcDrawer = renderDrawerSwitcher({ phase: 'ready', data: unconfiguredLcData });
  assert.match(
    unconfiguredLcDrawer,
    /<option value="langchain"[^>]*disabled[^>]*>LangChain \(Gemini API backup\) — Not configured on this server<\/option>/,
    'B-001: unconfigured LangChain option must be disabled with inline reason in drawer',
  );
  assert.ok(unconfiguredLcDrawer.includes('Not configured on this server'), 'B-001: drawer shows inline reason for unconfigured LangChain');
  const unconfiguredLcAccount = renderAccountModelPanel({ phase: 'ready', data: unconfiguredLcData, status: lcWithUsage });
  assert.match(unconfiguredLcAccount, /data-am-use-langchain[^>]*disabled/, 'B-001: unconfigured LangChain button must be disabled in Account');
  assert.ok(unconfiguredLcAccount.includes('Not configured on this server'), 'B-001: Account shows inline reason for unconfigured LangChain');

  // If unconfigured LangChain is somehow already active, keep selected + disabled
  const activeUnconfiguredLcDrawer = renderDrawerSwitcher({
    phase: 'ready',
    data: { ...unconfiguredLcData, active: { mode: 'langchain', provider: 'gemini', model: 'gemini-3.1-flash-lite', effort: 'low' } },
  });
  assert.match(
    activeUnconfiguredLcDrawer,
    /<option value="langchain" selected disabled>LangChain \(Gemini API backup\) — Not configured on this server<\/option>/,
    'B-001: active unconfigured LangChain must render selected disabled option',
  );

  // Connected BYOM with available: false -> disabled with Credential key unavailable
  const unavailableByomData = {
    ...sampleProviders,
    byom: { ...sampleProviders.byom, available: false },
  };
  const unavailableByomDrawer = renderDrawerSwitcher({ phase: 'ready', data: unavailableByomData });
  assert.match(
    unavailableByomDrawer,
    /<option value="byom"[^>]*disabled[^>]*>BYOM · OpenRouter — Credential key unavailable<\/option>/,
    'B-001: unavailable BYOM option must be disabled in drawer',
  );
  const unavailableByomAccount = renderAccountModelPanel({ phase: 'ready', data: unavailableByomData, status: lcWithUsage });
  assert.match(unavailableByomAccount, /data-am-use-byom[^>]*disabled/, 'B-001: unavailable BYOM button must be disabled in Account');
  assert.ok(unavailableByomAccount.includes('Credential key unavailable'), 'B-001: Account shows Credential key unavailable reason');

  // Helper checks
  assert.equal(isProviderUnavailableError({ status: 409, code: 'PROVIDER_UNAVAILABLE' }), true);
  assert.equal(isProviderUnavailableError({ status: 409 }), true);
  assert.equal(isProviderUnavailableError({ status: 409, code: 'CONFLICT_LOCKED' }), false);
  assert.equal(isProviderUnavailableError({ status: 500, code: 'UNAVAILABLE' }), false);
  assert.match(unavailableProviderReason(unconfiguredLcData, { mode: 'langchain' }), /not configured/i);
  assert.equal(unavailableProviderReason(sampleProviders, { mode: 'langchain' }), '');
  assert.match(unavailableProviderReason(unavailableByomData, { mode: 'byom' }), /credential key unavailable/i);
  assert.match(unavailableProviderReason(sampleProviders, { mode: 'cli', provider: 'agy' }), /agy login/i);
}

// 7. XSS escaping across provider, model, version, hint, authDetail, error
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
  byom: { connected: null, available: false, providers: {} },
  langchain: { configured: false, model: '<script>lc</script>', thinking: 'low' },
};
const xssDrawer = renderDrawerSwitcher({ phase: 'ready', data: xssProviders, error: '<script>err</script>' });
assert.ok(!xssDrawer.includes('<script>'), 'drawer switcher must escape <script>');
assert.ok(!xssDrawer.includes('<img '), 'drawer switcher must escape attribute breakout');
assert.ok(xssDrawer.includes('&lt;script&gt;evilLabel()&lt;/script&gt;'));
assert.ok(xssDrawer.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
assert.ok(xssDrawer.includes('&lt;script&gt;err&lt;/script&gt;'));

const xssAccount = renderAccountModelPanel({ phase: 'ready', data: xssProviders, note: '<script>note</script>', noteTone: 'is-error' });
assert.ok(!xssAccount.includes('<script>'), 'account panel must escape <script>');
assert.ok(!xssAccount.includes('<img '), 'account panel must escape attribute breakout');
assert.ok(xssAccount.includes('&lt;script&gt;evilLabel()&lt;/script&gt;'));
assert.ok(xssAccount.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
assert.ok(xssAccount.includes('&lt;script&gt;note&lt;/script&gt;'));

console.log('PASS: assistant switcher unit tests (usageLine CLI/BYOM/LangChain/null, messageMeta, drawer switcher, Account CLI panel, shimmer-text without op-skel, and XSS escaping).');
