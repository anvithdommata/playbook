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
};

const noneHostedProviders = {
  localCliEnabled: false,
  active: { mode: 'none', provider: null, model: null, effort: null },
  cliProviders: [],
};

// 1. statusFromProviders & usageLine across null, none, unknown, and CLI
assert.equal(usageLine(null), 'Fantasy football only');
assert.equal(usageLine(undefined), 'Fantasy football only');

const cliStatus = statusFromProviders(sampleProviders);
assert.equal(cliStatus.mode, 'cli');
assert.equal(cliStatus.ownModel, true);
assert.equal(
  usageLine(cliStatus),
  'Fantasy football only · Claude Code (Opus 5.6, high effort) · local CLI',
);
assert.match(assistantStatusText(cliStatus), /Claude Code · Opus 5\.6 · high effort \(local CLI\)/);

const codexDefaultStatus = statusFromProviders({
  ...sampleProviders,
  active: { mode: 'cli', provider: 'codex', model: '', effort: 'low' },
});
assert.equal(
  usageLine(codexDefaultStatus),
  'Fantasy football only · Codex CLI (Default model, low effort) · local CLI',
);

// mode 'none' sets configured=false, ownModel=false, all provider/model/thinking/tokens null
const noneLocalStatus = statusFromProviders(noneLocalProviders);
assert.equal(noneLocalStatus.mode, 'none');
assert.equal(noneLocalStatus.localCliEnabled, true);
assert.equal(noneLocalStatus.configured, false);
assert.equal(noneLocalStatus.ownModel, false);
assert.equal(noneLocalStatus.provider, null);
assert.equal(noneLocalStatus.model, null);
assert.equal(noneLocalStatus.thinking, null);
assert.equal(noneLocalStatus.tokens, null);
assert.equal(assistantStatusText(noneLocalStatus), 'Connect your AI to use the assistant.');
assert.equal(
  usageLine(noneLocalStatus),
  'Fantasy football only · free local answers work · connect your AI in Account for full analysis',
);

const noneHostedStatus = statusFromProviders(noneHostedProviders);
assert.equal(noneHostedStatus.mode, 'none');
assert.equal(noneHostedStatus.localCliEnabled, false);
assert.equal(noneHostedStatus.configured, false);
assert.equal(noneHostedStatus.ownModel, false);
assert.equal(noneHostedStatus.provider, null);
assert.equal(noneHostedStatus.model, null);
assert.equal(noneHostedStatus.thinking, null);
assert.equal(noneHostedStatus.tokens, null);
assert.equal(
  assistantStatusText(noneHostedStatus),
  'AI analysis isn’t available on the hosted site yet · free local answers work.',
);
assert.equal(
  usageLine(noneHostedStatus),
  "Fantasy football only · free local answers work · AI analysis isn't available on the hosted site yet",
);

// Retired and unknown modes must resolve to none.
for (const badActive of [{}, { mode: '' }, { mode: 'byom' }, { mode: 'mystery' }, { mode: 'langchain' }]) {
  const s = statusFromProviders({ ...sampleProviders, active: badActive });
  assert.equal(s.mode, 'none', `unknown/missing mode ${JSON.stringify(badActive)} must become 'none'`);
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

// 2. messageMeta accuracy (CLI including Codex empty model, local tool)
assert.match(
  messageMeta({ provider: 'Codex CLI', model: '', ownModel: true, thinking: 'medium', usage: { inputTokens: 100, outputTokens: 50 }, source: { week: 8 } }, { mode: 'cli', provider: 'codex', effort: 'medium' }),
  /Codex CLI · Default model · medium effort · local CLI · 150 tokens · saved week 8 forecasts/,
);
assert.match(
  messageMeta({ model: null, mode: 'trending' }),
  /Playbook trending · no AI tokens used/,
);
// S8: explicit request-time provider snapshot & server response precedence
const codexReplyWithStaleCliActive = messageMeta(
  { provider: 'Codex CLI', model: '', thinking:'low', ownModel: true, usage: { inputTokens: 80, outputTokens: 20 }, source: { week: 8 } },
  { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'high' },
);
assert.match(codexReplyWithStaleCliActive, /Codex CLI · Default model · low effort · local CLI · 100 tokens · saved week 8 forecasts/);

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

// 6. Mode 'none' + hosted (localCliEnabled: false)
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

const readyDrawer = renderDrawerSwitcher({ phase: 'ready', data: sampleProviders });
assert.ok(readyDrawer.includes('id="asw-provider"'));
assert.ok(readyDrawer.includes('id="asw-model"'));
assert.ok(readyDrawer.includes('id="asw-effort"'));
assert.ok(/value="cli:agy"[^>]*disabled/.test(readyDrawer), 'unusable agy option must be disabled');
assert.ok(readyDrawer.includes('Sign in: agy login'));
assert.ok(readyDrawer.includes('data-asw-refresh'));
assert.ok(!readyDrawer.includes('BYOM'));

const retired = { ...sampleProviders, active: { mode: 'none' } };
assert.match(renderDrawerSwitcher({ phase:'ready', data:retired }), /Choose a provider/);
assert.match(renderAccountModelPanel({ phase:'ready', data:retired }), /Choose a provider/);
assert.match(assistantStatusText(statusFromProviders(retired)), /Choose a provider/);
assert.doesNotMatch(readyDrawer, /LangChain|API backup/);
const readyAccountCliActive = renderAccountModelPanel({ phase: 'ready', data: sampleProviders, status: cliStatus });
assert.ok(readyAccountCliActive.includes('Local CLI providers'));
assert.ok(readyAccountCliActive.includes('Re-check CLIs'));
assert.ok(readyAccountCliActive.includes('v2.1.348'));
assert.ok(readyAccountCliActive.includes('Sign in: agy login'));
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

assert.equal(isProviderUnavailableError({ status: 409, code: 'PROVIDER_UNAVAILABLE' }), true);
assert.equal(isProviderUnavailableError({ status: 409, code: 'NO_AI_CONNECTED' }), false);
assert.equal(isProviderUnavailableError({ status: 409, code: 'CONFLICT_LOCKED' }), false);
assert.equal(isNoAiConnectedError({ code: 'NO_AI_CONNECTED' }, 409), true);
assert.equal(isNoAiConnectedError({ code: 'PROVIDER_UNAVAILABLE' }, 409), false);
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

console.log('PASS: assistant switcher unit tests (mode none local/hosted, CLI, retired preference, Connect your AI, 409 NO_AI_CONNECTED, XSS escaping, zero BYOM/OpenRouter).');
