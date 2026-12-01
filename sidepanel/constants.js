/**
 * JobShield AI — 跨上下文共享常量
 * 同时被 background.js（service worker）与 sidepanel/*.js（扩展页）import。
 * 只放纯数据与纯函数，不引用 DOM / window，保证在 SW 和 Node 测试里都能安全加载。
 *
 * 架构决策：把「_provider 定义」也放进本文件，是因为 SW 的自动扫描与侧栏手动分析
 * 必须走完全相同的 provider / model 解析逻辑，否则两处行为会漂移。
 */

export const MODEL_DEFAULT = 'gemini-2.5-flash';
export const SETTINGS_KEY = 'jsai.settings';
export const LAST_SCAN_KEY = 'jsai.lastScan';
export const LAST_ANALYSIS_KEY = 'jsai.lastAnalysis';
export const AUTO_SCAN_LOCK_KEY = 'jsai.autoScanLock';

export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
export const AI_STUDIO_URL = 'https://aistudio.google.com/app/apikey';

/**
 * 多 provider 注册表。
 * family='gemini' 走原生 generateContent；family='openai' 共用 chat/completions 适配器。
 * 自定义端点属于 openai family，但 endpoint/model/key 由用户填写，可留空 key（Ollama）。
 */
export const PROVIDERS = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    hint: 'Free tier · recommended',
    family: 'gemini',
    endpoint: GEMINI_ENDPOINT,
    needsKey: true,
    keyLabel: 'Gemini API key',
    keyPlaceholder: 'AIza…',
    keyUrl: AI_STUDIO_URL,
    keyUrlLabel: 'Google AI Studio',
    models: [
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemini-2.5-pro'
    ]
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    hint: 'Free tier friendly',
    family: 'openai',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    needsKey: true,
    keyLabel: 'NVIDIA NIM API key',
    keyPlaceholder: 'nvapi-…',
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    keyUrlLabel: 'NVIDIA build portal',
    models: [
      'meta/llama-3.3-70b-instruct',
      'meta/llama-3.1-405b-instruct',
      'qwen/qwen3-235b-a22b',
      'deepseek-ai/deepseek-r1'
    ]
  },
  {
    id: 'groq',
    label: 'Groq',
    hint: 'Ultra-fast free tier',
    family: 'openai',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    needsKey: true,
    keyLabel: 'Groq API key',
    keyPlaceholder: 'gsk_…',
    keyUrl: 'https://console.groq.com/keys',
    keyUrlLabel: 'Groq console',
    models: [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'openai/gpt-oss-120b'
    ]
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    hint: 'Many free models',
    family: 'openai',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    needsKey: true,
    keyLabel: 'OpenRouter API key',
    keyPlaceholder: 'sk-or-…',
    keyUrl: 'https://openrouter.ai/keys',
    keyUrlLabel: 'OpenRouter keys',
    models: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.0-flash-exp:free',
      'deepseek/deepseek-r1:free',
      'qwen/qwen3-235b-a22b:free'
    ]
  },
  {
    id: 'custom',
    label: 'Custom endpoint',
    hint: 'Ollama / any OpenAI-compatible API',
    family: 'openai',
    endpoint: '',
    needsKey: false, // 本地 Ollama 不需要 key；填了就按 Bearer 发送
    keyLabel: 'API key (optional)',
    keyPlaceholder: 'Leave blank for local Ollama',
    keyUrl: '',
    keyUrlLabel: '',
    models: []
  }
];

export const PROVIDER_IDS = PROVIDERS.map((p) => p.id);

/** 未命中时一律回退到 Gemini，避免存储里的脏值让插件直接坏掉。 */
export function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || PROVIDERS[0];
}

export function modelsForProvider(id) {
  return getProvider(id).models.slice();
}

export function defaultModelFor(id) {
  const p = getProvider(id);
  return p.models[0] || '';
}

/**
 * 内置站点主机清单。侧栏用它判断「是否值得主动注入探针」；
 * 真正的字段选择器仍然只在 content/selectors.js 里，保持单一适配层。
 */
export const BUILTIN_HOSTS = [
  'upwork.com',
  'linkedin.com',
  'fiverr.com',
  'indeed.com',
  'glassdoor.com',
  'freelancer.com',
  'wellfound.com',
  'angel.co',
  'toptal.com',
  'remoteok.com'
];

export const TONES = [
  { id: 'professional', label: 'Professional', hint: 'Measured and precise' },
  { id: 'friendly', label: 'Friendly & Direct', hint: 'Warm, short, human' },
  { id: 'bold', label: 'Bold & Confident', hint: 'Outcome-led, no hedging' }
];

/**
 * 提案输出语言。auto = 跟随职位原文语言（例如 JP 职位输出日文）。
 * 只存 id，不存展示文案，避免本地化文案变化污染用户设置。
 */
export const OUTPUT_LANGUAGES = [
  { id: 'auto', label: 'Auto (Match Job)', prompt: 'Detect the language of the job posting and write the proposal in that same language.' },
  { id: 'en', label: 'English', prompt: 'Write the proposal in natural, native-level English, regardless of the language of the job posting.' },
  { id: 'ja', label: 'Japanese', prompt: 'Write the proposal in natural, native-level Japanese (日本語), regardless of the language of the job posting.' },
  { id: 'es', label: 'Spanish', prompt: 'Write the proposal in natural, native-level Spanish (español), regardless of the language of the job posting.' },
  { id: 'fr', label: 'French', prompt: 'Write the proposal in natural, native-level French (français), regardless of the language of the job posting.' },
  { id: 'de', label: 'German', prompt: 'Write the proposal in natural, native-level German (Deutsch), regardless of the language of the job posting.' }
];

export const OUTPUT_LANGUAGE_IDS = OUTPUT_LANGUAGES.map((l) => l.id);

export function getOutputLanguage(id) {
  return OUTPUT_LANGUAGES.find((l) => l.id === id) || OUTPUT_LANGUAGES[0];
}

/**
 * 去重签名：自动扫描与侧栏必须算出同一个值，才能把 SW 的分析结果对上当前职位。
 * 只使用结构化字段，绝不含正文内容。
 */
export function jobSignature(job) {
  if (!job) return '';
  return [job.url || '', job.title || '', job.descriptionChars || 0].join('\u0001');
}

/** 从 URL 里取 hostname，失败返回空串（纯函数，便于测试与 SW 使用）。 */
export function hostnameOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); }
  catch (e) { return ''; }
}
