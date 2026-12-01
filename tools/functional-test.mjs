#!/usr/bin/env node
/**
 * JobShield AI — functional check (no dependencies, no browser required)
 *
 *   node tools/functional-test.mjs
 *
 * 不是静态扫描：它真的调用 provider 解析器、响应解析器、设置迁移、ATS 兜底、
 * 分享文案清洗，并用 mock fetch 跑通 testConnection / analyzeJob 的调用链。
 * 覆盖不到的部分（DOM 注入、sidePanel.open）由 validate.mjs + 浏览器验收清单负责。
 */
import assert from 'node:assert/strict';
import {
  PROVIDERS, PROVIDER_IDS, OUTPUT_LANGUAGE_IDS, getProvider, defaultModelFor,
  jobSignature, hostnameOf
} from '../sidepanel/constants.js';
import {
  resolveConfig, normalizeOpenAIEndpoint, extractText, mapHttpError, scrubSecrets,
  testConnection, sanitizeJsonText, parseModelJson, unwrapJsonStringText
} from '../sidepanel/providers.js';
import {
  analyzeJob, generateProposal, proposalSystemPrompt, normalizeAnalysis, fallbackProfileMatch
} from '../sidepanel/ai.js';
import { normalizeSettings, normalizeDomainList, isSupportedHost } from '../sidepanel/store.js';
import { sanitizeShareText, buildShareText, safeFilename } from '../sidepanel/share.js';

let checks = 0;
let failures = 0;
function check(label, fn) {
  checks++;
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      return r.then(() => console.log('  PASS  ' + label)).catch((e) => {
        failures++;
        console.log('  FAIL  ' + label + '  → ' + (e && e.message ? e.message : e));
      });
    }
    console.log('  PASS  ' + label);
  } catch (e) {
    failures++;
    console.log('  FAIL  ' + label + '  → ' + (e && e.message ? e.message : e));
  }
  return undefined;
}
const sync = (label, fn) => check(label, fn);

console.log('\n== provider registry ==');
sync('all 5 providers registered in expected order', () => {
  assert.deepEqual(PROVIDER_IDS, ['gemini', 'nvidia', 'groq', 'openrouter', 'custom']);
  assert.equal(PROVIDERS.length, 5);
});
sync('unknown provider falls back to Gemini', () => {
  assert.equal(getProvider('does-not-exist').id, 'gemini');
  assert.equal(defaultModelFor('groq'), 'llama-3.3-70b-versatile');
});

console.log('\n== request assembly ==');
sync('Gemini uses native generateContent with key in query', () => {
  const c = resolveConfig({ provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'AIzaSECRET123' },
    'hello', { jsonMode: true, temperature: 0.2, maxOutputTokens: 100 });
  assert.equal(c.family, 'gemini');
  assert.ok(c.url.includes(':generateContent?key=AIzaSECRET123'));
  assert.equal(c.body.generationConfig.responseMimeType, 'application/json');
  assert.equal(c.body.generationConfig.maxOutputTokens, 100);
  // v2.0.1: 即使 jsonMode=false（例如 Test connection），Gemini 也强制原生 JSON 输出
  const plain = resolveConfig({ provider: 'gemini', apiKey: 'AIzaSECRET123' }, 'hello', {});
  assert.equal(plain.body.generationConfig.responseMimeType, 'application/json');
});
sync('system prompt is placed in the provider-native field', () => {
  const g = resolveConfig({ provider: 'gemini', apiKey: 'AIzaSECRET123' }, 'job text',
    { system: 'Analyse any language; keys in English.' });
  assert.equal(g.body.systemInstruction.parts[0].text, 'Analyse any language; keys in English.');
  const o = resolveConfig({ provider: 'groq', apiKey: 'gsk_TEST123' }, 'job text',
    { system: 'Analyse any language; keys in English.' });
  assert.equal(o.body.messages[0].role, 'system');
  assert.equal(o.body.messages[0].content, 'Analyse any language; keys in English.');
  assert.equal(o.body.messages[1].role, 'user');
});
for (const id of ['nvidia', 'groq', 'openrouter']) {
  sync(id + ' builds OpenAI-compatible Bearer request', () => {
    const p = getProvider(id);
    const c = resolveConfig({ provider: id, model: p.models[0], apiKey: 'sk-SECRET123' },
      'hello', { jsonMode: true, temperature: 0.4, maxOutputTokens: 1024 });
    assert.equal(c.family, 'openai');
    assert.equal(c.url, p.endpoint);
    assert.equal(c.headers.Authorization, 'Bearer sk-SECRET123');
    assert.equal(c.body.model, p.models[0]);
    assert.deepEqual(c.body.response_format, { type: 'json_object' });
  });
}
sync('custom endpoint appends /chat/completions and allows blank key', () => {
  const c = resolveConfig({
    provider: 'custom', model: 'llama3.2', apiKey: '', customBaseUrl: 'localhost:11434/v1'
  }, 'hello', {});
  assert.equal(c.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(c.headers.Authorization, undefined);
  assert.equal(c.body.model, 'llama3.2');
});
sync('missing key rejected for hosted providers only', () => {
  assert.throws(() => resolveConfig({ provider: 'gemini', apiKey: '' }, 'x', {}), /Add your Google Gemini API key/);
  assert.doesNotThrow(() => resolveConfig({ provider: 'custom', model: 'm', customBaseUrl: 'http://localhost:11434' }, 'x', {}));
});
sync('endpoint normalisation handles all common forms', () => {
  assert.equal(normalizeOpenAIEndpoint('https://api.example.com/v1/'), 'https://api.example.com/v1/chat/completions');
  assert.equal(normalizeOpenAIEndpoint('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1/chat/completions');
  assert.equal(normalizeOpenAIEndpoint('127.0.0.1:11434'), 'http://127.0.0.1:11434/chat/completions');
  assert.equal(normalizeOpenAIEndpoint('ftp://nope'), '');
});

console.log('\n== response parsing & errors ==');
sync('Gemini response text extracted', () => {
  assert.equal(extractText('gemini', { candidates: [{ content: { parts: [{ text: 'A' }, { text: 'B' }] } }] }), 'AB');
});
sync('OpenAI response text extracted (string and part array)', () => {
  assert.equal(extractText('openai', { choices: [{ message: { content: 'hello' } }] }), 'hello');
  assert.equal(extractText('openai', { choices: [{ message: { content: [{ text: 'hi' }] } }] }), 'hi');
});
sync('empty response is an error', () => {
  assert.throws(() => extractText('openai', { choices: [{ message: { content: '' } }] }), /no text/);
});
sync('HTTP errors mapped to stable codes', () => {
  assert.equal(mapHttpError(429, getProvider('groq'), 'quota').code, 'RATE_LIMIT');
  assert.equal(mapHttpError(401, getProvider('groq'), 'bad key').code, 'BAD_KEY');
  assert.equal(mapHttpError(400, getProvider('groq'), 'response_format unsupported').code, 'NO_JSON_MODE');
  assert.equal(mapHttpError(503, getProvider('groq'), 'down').code, 'UPSTREAM');
});
sync('secrets scrubbed from error text', () => {
  assert.equal(scrubSecrets('key AIzaSECRET123 failed', ['AIzaSECRET123']), 'key [redacted] failed');
  assert.ok(!scrubSecrets('https://x?key=AIzaSECRET123&a=1', []).includes('AIzaSECRET123'));
});
sync('JSON sanitizer strips markdown fences and surrounding prose', () => {
  const raw = 'Here is the analysis:\n```json\n{"trustScore": 82, "verdict": "Looks solid"}\n```\nHope this helps.';
  assert.deepEqual(parseModelJson(raw), { trustScore: 82, verdict: 'Looks solid' });
  assert.equal(sanitizeJsonText(raw), '{"trustScore": 82, "verdict": "Looks solid"}');
});
sync('JSON sanitizer extracts first brace to last brace', () => {
  assert.deepEqual(parseModelJson('Analysis: {"a":1} — end of report.'), { a: 1 });
  assert.equal(parseModelJson('{"a":1} trailing {"b":2}'), null); // 两个对象不是合法 JSON，不做危险猜测
});
sync('JSON sanitizer repairs string-external trailing commas safely', () => {
  assert.deepEqual(parseModelJson('{"a":1,"b":[2,3,],}'), { a: 1, b: [2, 3] });
  // 字符串里的 ", }" 不能被误删
  assert.deepEqual(parseModelJson('{"detail":"Use , } literally"}'), { detail: 'Use , } literally' });
});
sync('JSON sanitizer rejects genuinely invalid payloads', () => {
  assert.equal(parseModelJson('not json at all'), null);
  assert.equal(parseModelJson(''), null);
});
sync('Gemini JSON string response unwrapped in plain-text mode', () => {
  assert.equal(unwrapJsonStringText('"Hi team,\\nHere is my plan."'), 'Hi team,\nHere is my plan.');
  assert.equal(unwrapJsonStringText('{"trustScore":82}'), '{"trustScore":82}');
});

console.log('\n== settings migration ==');
sync('legacy apiKey + autoAnalyze migrate to new schema', () => {
  const s = normalizeSettings({ provider: 'gemini', apiKey: 'AIzaOLD123', autoAnalyze: true });
  assert.equal(s.apiKey, 'AIzaOLD123');
  assert.equal(s.keys.gemini, 'AIzaOLD123');
  assert.equal(s.autoScan, true);
  assert.deepEqual(s.customSites, []);
});
sync('output language defaults to auto and survives round-trip', () => {
  assert.equal(normalizeSettings({}).outputLanguage, 'auto');
  assert.equal(normalizeSettings({ outputLanguage: 'ja' }).outputLanguage, 'ja');
  assert.equal(normalizeSettings({ outputLanguage: 'klingon' }).outputLanguage, 'auto');
  assert.deepEqual(OUTPUT_LANGUAGE_IDS, ['auto', 'en', 'ja', 'es', 'fr', 'de']);
});
sync('per-provider keys are preserved independently', () => {
  const s = normalizeSettings({ provider: 'groq', keys: { gemini: 'AIzaA', groq: 'gsk_B' } });
  assert.equal(s.apiKey, 'gsk_B');
  assert.equal(s.keys.gemini, 'AIzaA');
});
sync('custom site domains normalised and deduped', () => {
  assert.deepEqual(normalizeDomainList('https://WWW.Example.com/jobs, example.com\nhttps://remote.io'),
    ['example.com', 'remote.io']);
});
sync('supported host matching covers built-ins, subdomains and whitelist', () => {
  const s = normalizeSettings({ customSites: ['myboards.dev'] });
  assert.equal(isSupportedHost('www.indeed.com', s), true);
  assert.equal(isSupportedHost('jobs.myboards.dev', s), true);
  assert.equal(isSupportedHost('unrelated.test', s), false);
});
sync('job signature stable across contexts', () => {
  const job = { url: 'https://x/job/1', title: 'Dev', descriptionChars: 900 };
  assert.equal(jobSignature(job), jobSignature({ ...job, description: 'ignored' }));
  assert.equal(hostnameOf('https://www.upwork.com/jobs/x'), 'www.upwork.com');
});

console.log('\n== ATS profile match ==');
sync('fallback finds missing skills from posting', () => {
  const r = fallbackProfileMatch(
    { title: 'Developer', skills: ['React', 'Figma'], description: 'Build React dashboards with Figma and Kubernetes.' },
    { skills: 'React, TypeScript', bio: 'Frontend developer' }
  );
  assert.ok(r.missingKeywords.includes('Figma'));
  assert.ok(r.score > 0 && r.score < 100);
});
sync('empty profile yields zero match', () => {
  assert.deepEqual(fallbackProfileMatch({ skills: ['React'] }, {}), { score: 0, missingKeywords: [] });
});
sync('analysis normalisation keeps model profileMatch and clamps values', () => {
  const a = normalizeAnalysis({
    trustScore: 140, signals: { scam: 90 }, redFlags: [{ title: 'Fee' }],
    profileMatch: { score: 88, missingKeywords: ['Kubernetes', 'Kubernetes', 'Go'] }
  }, { settings: { skills: 'React' }, job: { skills: ['React'] } });
  assert.equal(a.trustScore, 100);
  assert.equal(a.signals.scam, 90);
  assert.deepEqual(a.profileMatch.missingKeywords, ['Kubernetes', 'Go']);
  assert.equal(a.profileMatch.hasProfile, true);
});
sync('analysis falls back when model omits profileMatch', () => {
  const a = normalizeAnalysis({ trustScore: 70 }, {
    settings: { skills: 'React' }, job: { skills: ['React', 'Figma'] }
  });
  assert.equal(a.profileMatch.score > 0, true);
  assert.ok(a.profileMatch.missingKeywords.length > 0);
});

console.log('\n== multilingual prompts ==');
sync('analysis system prompt accepts any language but keeps English JSON keys', () => {
  // 通过 mock 捕获请求体，验证规则真的进入 system 字段而不是只写在注释里
  return (async () => {
    const original = globalThis.fetch;
    let captured = null;
    globalThis.fetch = async (url, opts) => {
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({
        choices: [{ message: { content: '{"trustScore":70,"verdict":"注意が必要"}' } }]
      }) };
    };
    try {
      await analyzeJob({
        settings: { provider: 'groq', apiKey: 'gsk_TEST123' },
        job: { title: '日本語の仕事', description: '業務内容を説明します。' }
      });
      const system = captured.messages.find((m) => m.role === 'system').content;
      assert.ok(system.includes('ANY language'));
      assert.ok(system.includes('Japanese'));
      assert.ok(system.includes('EXACTLY in English'));
      assert.ok(system.includes('"trustScore"'));
    } finally { globalThis.fetch = original; }
  })();
});
sync('proposal output language selector drives the system prompt', () => {
  const ja = proposalSystemPrompt('professional', 'ja');
  assert.ok(ja.includes('native-level Japanese'));
  const auto = proposalSystemPrompt('professional', 'auto');
  assert.ok(auto.includes('Detect the language of the job posting'));
  assert.ok(proposalSystemPrompt('bold', 'de').includes('native-level German'));
});

console.log('\n== share card text ==');
sync('sensitive strings redacted', () => {
  const s = sanitizeShareText('Email me at jane.doe@example.com or +1 415 555 0132, see https://evil.test/x');
  assert.ok(s.includes('[email hidden]'));
  assert.ok(s.includes('[number hidden]'));
  assert.ok(s.includes('[link hidden]'));
});
sync('share text includes red flags and watermark, never profile or key', () => {
  const text = buildShareText({
    job: { title: 'Designer', site: { label: 'Upwork' } },
    analysis: { trustScore: 35, verdict: 'High risk', redFlags: [{ title: 'Upfront fee', detail: 'Pay jane@example.com' }] }
  });
  assert.ok(text.includes('Protected by JobShield AI'));
  assert.ok(text.includes('Upfront fee'));
  assert.ok(!text.includes('jane@example.com'));
  assert.ok(!text.includes('AIzaSECRET123'));
});
sync('filename is filesystem safe', () => {
  assert.equal(safeFilename('Senior Dev / Remote?'), 'jobshield-report-senior-dev-remote.png');
});

console.log('\n== mocked network calls ==');
await check('testConnection succeeds against mocked OpenAI-compatible response', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'OK' } }] }) };
  };
  try {
    const res = await testConnection({ provider: 'groq', model: 'llama-3.3-70b-versatile', apiKey: 'gsk_TEST123' });
    assert.equal(res.ok, true);
    assert.equal(res.provider, 'Groq');
    assert.equal(res.model, 'llama-3.3-70b-versatile');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, getProvider('groq').endpoint);
  } finally { globalThis.fetch = original; }
});
await check('analyzeJob parses JSON from mocked Gemini response', async () => {
  const original = globalThis.fetch;
  const payload = {
    trustScore: 82, verdict: 'Looks solid', summary: 'Specific scope.', signals: {},
    redFlags: [], greenFlags: [], recommendation: '',
    profileMatch: { score: 60, missingKeywords: ['Docker'] }
  };
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] })
  });
  try {
    const a = await analyzeJob({
      settings: { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'AIzaTEST123', skills: 'React' },
      job: { title: 'Dev', skills: ['React', 'Docker'], description: 'Build things.' }
    });
    assert.equal(a.trustScore, 82);
    assert.deepEqual(a.profileMatch.missingKeywords, ['Docker']);
  } finally { globalThis.fetch = original; }
});
await check('fenced JSON from OpenAI-compatible model is parsed on first attempt', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return {
      ok: true, status: 200,
      json: async () => ({ choices: [{ message: {
        content: '```json\n{"trustScore": 28, "verdict": "High risk", "redFlags": [{"title": "Upfront fee"}]}\n```'
      } }] })
    };
  };
  try {
    const a = await analyzeJob({
      settings: { provider: 'groq', model: 'llama-3.3-70b-versatile', apiKey: 'gsk_TEST123' },
      job: { title: 'Dev', description: 'Pay first.' }
    });
    assert.equal(a.trustScore, 28);
    assert.equal(a.redFlags[0].title, 'Upfront fee');
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
await check('Gemini JSON-encoded proposal is unwrapped to plain text', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, opts) => {
    captured = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify('こんにちは。\nご提案します。') }] } }]
    }) };
  };
  try {
    const text = await generateProposal({
      settings: { provider: 'gemini', apiKey: 'AIzaTEST123' },
      job: { title: 'デザイナー', description: '日本語の案件です。' },
      tone: 'professional', outputLanguage: 'ja'
    });
    assert.equal(text, 'こんにちは。\nご提案します。');
    assert.ok(!text.includes('\\n'));
    assert.ok(captured.systemInstruction.parts[0].text.includes('native-level Japanese'));
  } finally { globalThis.fetch = original; }
});
await check('invalid JSON twice rejects with BAD_JSON', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text: 'not json at all' }] } }] })
  });
  try {
    await assert.rejects(
      analyzeJob({
        settings: { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'AIzaTEST123' },
        job: { title: 'Dev', description: 'x' }
      }),
      (e) => e.code === 'BAD_JSON'
    );
  } finally { globalThis.fetch = original; }
});

console.log('\n== result ==');
console.log(`  ${checks - failures}/${checks} functional checks passed`);
if (failures) { console.error(`  ${failures} failure(s)\n`); process.exit(1); }
console.log('  All functional checks passed.\n');
