/**
 * JobShield AI — 多 provider AI 适配层
 *
 * 架构决策：
 *   1. Gemini 用原生 generateContent；NVIDIA NIM / Groq / OpenRouter / 自定义端点
 *      共用一套 OpenAI-compatible chat/completions 适配器。新增 provider 只需在
 *      constants.js 的 PROVIDERS 里加一条记录，本文件与调用方零改动。
 *   2. 本模块是纯逻辑（仅 fetch，不碰 DOM），因此 sidepanel 与 background service worker
 *      可以 import 同一份实现 —— 自动扫描与手动分析不会出现两套行为。
 *   3. 任何错误文案都经过 scrubSecrets()，绝不把 API Key（含 URL query 里的）回显给用户或日志。
 *   4. 自定义端点支持本地 Ollama（无需 key）；跨域请求需要用户手势授予 optional host permission。
 */
import { getProvider, MODEL_DEFAULT } from './constants.js';

export class AIError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AIError';
    this.code = code || 'UNKNOWN';
  }
}

/** 兼容旧调用方导入名；新代码统一用 AIError。 */
export const GeminiError = AIError;

/* ─────────────────────────── 工具 ─────────────────────────── */

/** 把可能包含 key 的文本清洗干净，错误信息绝不回显凭据。 */
export function scrubSecrets(text, secrets) {
  let out = String(text == null ? '' : text);
  const list = (Array.isArray(secrets) ? secrets : [secrets]).filter(
    (s) => typeof s === 'string' && s.length >= 4
  );
  list.forEach((s) => { out = out.split(s).join('[redacted]'); });
  // URL 里 ?key=xxx 形式（Gemini）也一并遮掉
  out = out.replace(/([?&](?:key|api[_-]?key|token)=)([^&\s"']+)/gi, '$1[redacted]');
  return out;
}

/**
 * 自定义 Base URL 归一化：
 *   localhost:11434/v1 → http://localhost:11434/v1/chat/completions
 *   https://my.proxy/openai → https://my.proxy/openai/chat/completions
 * 已写全 /chat/completions 的不再追加。
 */
export function normalizeOpenAIEndpoint(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  const scheme = s.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (scheme) {
    // 显式写了协议就只接受 http/https；否则 ftp://x 会被误当成主机名
    if (scheme[1].toLowerCase() !== 'http' && scheme[1].toLowerCase() !== 'https') return '';
  } else {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(s);
    s = (local ? 'http://' : 'https://') + s;
  }
  let u;
  try { u = new URL(s); } catch (e) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  u.search = '';
  u.hash = '';
  // 注意：给 URL.pathname 赋空串会被规范化回 '/'；必须先算好完整路径再一次性赋值。
  let p = u.pathname.replace(/\/+$/, '');
  if (!/\/chat\/completions$/i.test(p)) p += '/chat/completions';
  u.pathname = p || '/';
  return u.toString();
}

/**
 * 模型 JSON 清洗：所有 provider 共用（Gemini 也经常自发套 ```json 代码围栏）。
 * 按用户要求：剥离 markdown 围栏 → 取第一个 { 到最后一个 } → 安全 JSON.parse。
 * 额外做一次「字符串外尾随逗号」修复，覆盖模型常见的 {"a":1,} 写法。
 * 不使用 eval / Function，任何失败都返回 null 交给上层重试。
 */
export function sanitizeJsonText(raw) {
  let t = String(raw == null ? '' : raw).trim();
  if (!t) return '';
  // 围栏可能出现在任意位置（前面还可能有 "Here is the report:"）。
  t = t.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '');
  // JSON 字符串里不允许裸控制字符，模型偶尔会带进来。
  t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first >= 0 && last > first) t = t.slice(first, last + 1);
  return t.trim();
}

/** 只删除字符串字面量之外的尾随逗号，避免误改正文里的 ", }"。 */
function dropTrailingCommas(s) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '}' || s[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/** 解析模型输出；失败返回 null（调用方负责重试/报错）。 */
export function parseModelJson(raw) {
  const cleaned = sanitizeJsonText(raw);
  if (!cleaned) return null;
  try { return JSON.parse(cleaned); } catch (e) { /* 继续修复 */ }
  const repaired = dropTrailingCommas(cleaned);
  if (repaired !== cleaned) {
    try { return JSON.parse(repaired); } catch (e) { /* noop */ }
  }
  return null;
}

/* ─────────────────────────── 请求装配 ─────────────────────────── */

/**
 * 把当前设置解析成一次可用的请求描述（纯函数，便于单测）。
 * 返回 { provider, family, model, apiKey, url, headers, body, needsKey }。
 */
export function resolveConfig(settings, prompt, opts) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const o = opts || {};
  const provider = getProvider(s.provider);
  const jsonMode = o.jsonMode === true;
  const system = String(o.system || '').trim();
  const temperature = typeof o.temperature === 'number' ? o.temperature : 0.4;
  const maxOutputTokens = o.maxOutputTokens || 2048;
  const apiKey = String(s.apiKey || '').trim();
  const model = String(s.model || '').trim() || provider.models[0] || MODEL_DEFAULT;

  if (provider.needsKey && !apiKey) {
    throw new AIError('Add your ' + provider.label + ' API key in Settings first.', 'NO_KEY');
  }

  if (provider.family === 'gemini') {
    const url = provider.endpoint + '/' + encodeURIComponent(model) +
      ':generateContent?key=' + encodeURIComponent(apiKey);
    const generationConfig = {
      temperature,
      maxOutputTokens,
      topP: 0.92,
      // 原生 JSON 输出：Gemini 2.x 支持；避免模型在正文外套 ```json 围栏或解释性文字。
      responseMimeType: 'application/json'
    };
    const body = {
      contents: [{ role: 'user', parts: [{ text: String(prompt || '') }] }],
      generationConfig
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    return {
      provider, family: 'gemini', model, apiKey, url,
      headers: { 'Content-Type': 'application/json' },
      body,
      needsKey: provider.needsKey
    };
  }

  // OpenAI-compatible family
  const endpoint = provider.id === 'custom'
    ? normalizeOpenAIEndpoint(s.customBaseUrl)
    : provider.endpoint;
  if (!endpoint) {
    throw new AIError('Enter a valid custom Base URL in Settings (e.g. http://localhost:11434/v1).', 'NO_ENDPOINT');
  }
  if (!model) {
    throw new AIError('Enter a Model ID for your custom endpoint in Settings.', 'NO_MODEL');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;

  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: String(prompt || '') });
  const body = {
    model,
    messages,
    temperature,
    max_tokens: maxOutputTokens
  };
  if (jsonMode) body.response_format = { type: 'json_object' };

  return {
    provider, family: 'openai', model, apiKey, url: endpoint, headers, body,
    needsKey: provider.needsKey
  };
}

/** 从两种响应结构里取出纯文本；空响应也视为错误。 */
export function extractText(family, data) {
  let text = '';
  if (family === 'gemini') {
    const parts = data && data.candidates && data.candidates[0] &&
      data.candidates[0].content && data.candidates[0].content.parts;
    if (Array.isArray(parts)) {
      text = parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
    }
    if (!text && data && typeof data.text === 'string') text = data.text;
  } else {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const content = choice && (choice.message ? choice.message.content : choice.text);
    if (typeof content === 'string') text = content;
    else if (Array.isArray(content)) {
      text = content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
    }
  }
  if (!String(text).trim()) {
    throw new AIError('The model returned no text. Try a shorter job description or another model.', 'EMPTY');
  }
  return String(text).trim();
}

/**
 * Gemini 开启原生 JSON 输出后，纯文本提案会返回 JSON 字符串（带引号和转义换行）。
 * 仅在非 JSON 模式解包，避免提案正文出现 " 和 \n 字面量。
 */
export function unwrapJsonStringText(text) {
  const t = String(text == null ? '' : text).trim();
  if (t.length < 2 || t.charAt(0) !== '"' || t.charAt(t.length - 1) !== '"') return t;
  try {
    const v = JSON.parse(t);
    return typeof v === 'string' ? v : t;
  } catch (e) { return t; }
}

/** HTTP 状态码 → 可读错误。detail 已 scrub，不含 key。 */
export function mapHttpError(status, provider, detail) {
  const name = provider && provider.label ? provider.label : 'The provider';
  const d = String(detail || '').slice(0, 160);
  const low = d.toLowerCase();
  if (status === 400 && /response_format|json_object|json mode|json format/i.test(low)) {
    return new AIError('This model does not support forced JSON mode.', 'NO_JSON_MODE');
  }
  if (status === 400 || status === 401 || /api[ _-]?key|unauthori[sz]ed|invalid.*key|authentication/i.test(low)) {
    return new AIError(name + ' rejected the API key. Re-check it in Settings.', 'BAD_KEY');
  }
  if (status === 403) return new AIError('Access denied by ' + name + '. Check the key permissions.', 'FORBIDDEN');
  if (status === 404) return new AIError('Model or endpoint not found. Check the model ID / Base URL in Settings.', 'BAD_MODEL');
  if (status === 429) return new AIError('Rate limit or free-tier quota reached. Wait a moment or switch provider.', 'RATE_LIMIT');
  if (status >= 500) return new AIError(name + ' is temporarily unavailable. Try again shortly.', 'UPSTREAM');
  return new AIError(name + ' request failed (' + status + '). ' + d, 'HTTP_' + status);
}

async function readErrorDetail(response) {
  try {
    const err = await response.json();
    if (err && err.error) {
      if (typeof err.error === 'string') return scrubSecrets(err.error);
      if (err.error.message) return scrubSecrets(err.error.message);
    }
    if (err && err.message) return scrubSecrets(err.message);
  } catch (e) { /* non-JSON error body */ }
  try { return scrubSecrets((await response.text()).slice(0, 160)); }
  catch (e) { return ''; }
}

/* ─────────────────────────── 对外调用 ─────────────────────────── */

/**
 * 统一 AI 调用。analyzeJob / generateProposal / testConnection 都走这里。
 * jsonMode 在 OpenAI-compatible provider 上遇到 400(response_format) 会自动去掉该字段重试一次。
 */
export async function callAI({ settings, prompt, system, jsonMode, maxOutputTokens, temperature, signal }) {
  const config = resolveConfig(settings, prompt, { system, jsonMode, maxOutputTokens, temperature });
  const secrets = [config.apiKey];

  async function send(body) {
    return fetch(config.url, {
      method: 'POST',
      headers: config.headers,
      body: JSON.stringify(body),
      signal
    });
  }

  let response;
  try {
    response = await send(config.body);
  } catch (e) {
    if (e && e.name === 'AbortError') throw new AIError('Cancelled.', 'ABORTED');
    throw new AIError(
      'Network error — check your connection and that ' + config.provider.label + ' is reachable.',
      'NETWORK'
    );
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    const err = mapHttpError(response.status, config.provider, detail);
    if (err.code === 'NO_JSON_MODE' && jsonMode && config.family === 'openai') {
      // 部分 OpenAI-compatible 模型不支持 response_format：去掉后重试一次。
      const fallback = Object.assign({}, config.body);
      delete fallback.response_format;
      try { response = await send(fallback); }
      catch (e) {
        if (e && e.name === 'AbortError') throw new AIError('Cancelled.', 'ABORTED');
        throw new AIError('Network error — check your connection.', 'NETWORK');
      }
      if (!response.ok) {
        throw mapHttpError(response.status, config.provider, await readErrorDetail(response));
      }
    } else {
      throw err;
    }
  }

  let data;
  try { data = await response.json(); }
  catch (e) { throw new AIError(config.provider.label + ' returned a malformed response.', 'BAD_RESPONSE'); }
  const text = extractText(config.family, data);
  return !jsonMode && config.family === 'gemini' ? unwrapJsonStringText(text) : text;
}

/** Settings 里的 Test Connection：发一个最小请求，返回 provider/model/耗时。 */
export async function testConnection(settings) {
  const started = Date.now();
  const text = await callAI({
    settings,
    prompt: 'Reply with exactly: OK',
    jsonMode: false,
    maxOutputTokens: 32,
    temperature: 0
  });
  const config = resolveConfig(settings, 'ping', {});
  return {
    ok: true,
    provider: config.provider.label,
    model: config.model,
    latencyMs: Date.now() - started,
    sample: scrubSecrets(String(text).slice(0, 40), [config.apiKey])
  };
}

/**
 * 自定义端点跨域请求前申请 host permission（必须在用户手势的调用链里）。
 * optional_host_permissions 只声明全部 https / http 源范围，未授权时不会自动放行。
 */
export async function ensureCustomEndpointPermission(settings) {
  const provider = getProvider(settings && settings.provider);
  if (provider.id !== 'custom') return true;
  const endpoint = normalizeOpenAIEndpoint(settings && settings.customBaseUrl);
  if (!endpoint) return false;
  if (typeof chrome === 'undefined' || !chrome.permissions) return true;
  const origin = new URL(endpoint).origin + '/*';
  try {
    if (await chrome.permissions.contains({ origins: [origin] })) return true;
    return await chrome.permissions.request({ origins: [origin] });
  } catch (e) {
    return false;
  }
}
