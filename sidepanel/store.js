/**
 * JobShield AI — 存储封装
 *
 * 存储选型（遵循 MV3 存储策略）：
 *   - 设置 / 各 provider 的 API Key / 个人简介 / 自定义站点 → chrome.storage.local（扩展源）
 *   - 最近一次扫描与分析结果 / 自动扫描锁 → chrome.storage.session（SW 回收也不丢，重启浏览器清空）
 *   - 绝不使用 localStorage / 站点 IndexedDB（会落在站点源下，站点 JS 可读、清站点数据即丢）
 *
 * 隐私说明：API Key 以明文存在本机扩展存储中，未加密。README 已提示用户使用专属配额 key。
 */
import {
  SETTINGS_KEY, LAST_SCAN_KEY, LAST_ANALYSIS_KEY, AUTO_SCAN_LOCK_KEY,
  MODEL_DEFAULT, BUILTIN_HOSTS, OUTPUT_LANGUAGE_IDS, defaultModelFor, getProvider
} from './constants.js';

/**
 * 自定义站点白名单归一化：接受数组或逗号/换行分隔字符串，
 * 去掉协议、路径、www.、端口，只保留合法 hostname。
 */
export function normalizeDomainList(raw) {
  const items = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[\s,;]+/);
  const out = [];
  items.forEach((item) => {
    let s = String(item || '').trim().toLowerCase();
    if (!s) return;
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    s = s.replace(/[/?#:].*$/, '');
    s = s.replace(/^www\./, '');
    s = s.replace(/^\.+|\.+$/g, '');
    if (!s) return;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(s)) return;
    if (out.indexOf(s) === -1) out.push(s);
  });
  return out.slice(0, 30);
}

/** 导出给功能测试与 UI 使用的规范化函数（纯函数，不碰 chrome）。 */
export function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const provider = getProvider(s.provider);
  const keys = {};
  if (s.keys && typeof s.keys === 'object') {
    Object.keys(s.keys).forEach((k) => { keys[k] = String(s.keys[k] || '').trim(); });
  }
  // 旧版只有一个 apiKey：迁移到当前 provider 的 keys 槽位
  if (s.apiKey && !keys[provider.id]) keys[provider.id] = String(s.apiKey).trim();

  const model = String(s.model || '').trim() || provider.models[0] || MODEL_DEFAULT;
  return {
    provider: provider.id,
    model,
    apiKey: keys[provider.id] || '',
    keys,
    customBaseUrl: String(s.customBaseUrl || '').trim(),
    bio: String(s.bio || '').trim(),
    skills: String(s.skills || '').trim(),
    tone: ['professional', 'friendly', 'bold'].indexOf(s.tone) >= 0 ? s.tone : 'professional',
    // 提案输出语言；旧设置没有该字段时回退到 auto（跟随职位语言）
    outputLanguage: OUTPUT_LANGUAGE_IDS.indexOf(s.outputLanguage) >= 0 ? s.outputLanguage : 'auto',
    // autoAnalyze 是旧字段名；升级后第一次读取时平滑迁移，一旦写回就以 autoScan 为准
    autoScan: s.autoScan === true || (s.autoScan == null && s.autoAnalyze === true),
    customSites: normalizeDomainList(s.customSites)
  };
}

export async function getSettings() {
  const obj = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(obj[SETTINGS_KEY]);
}

/** 局部更新并返回合并后的完整设置。切换 provider 时同步换默认模型、迁移 key。 */
export async function saveSettings(patch) {
  const current = await getSettings();
  const p = patch || {};
  const nextRaw = Object.assign({}, current, p);

  if (p.provider && p.provider !== current.provider && !p.model) {
    nextRaw.model = defaultModelFor(p.provider);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'apiKey')) {
    const keys = Object.assign({}, current.keys);
    keys[nextRaw.provider] = String(p.apiKey || '').trim();
    nextRaw.keys = keys;
  }
  const next = normalizeSettings(nextRaw);
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function clearAll() {
  await chrome.storage.local.remove(SETTINGS_KEY);
  await chrome.storage.session.remove([LAST_SCAN_KEY, LAST_ANALYSIS_KEY, AUTO_SCAN_LOCK_KEY]);
}

/** 只缓存结构化的职位数据，不缓存页面原文之外的 anything。 */
export async function getLastScan() {
  const obj = await chrome.storage.session.get(LAST_SCAN_KEY);
  return obj[LAST_SCAN_KEY] || null;
}

export async function setLastScan(job) {
  if (!job) return;
  await chrome.storage.session.set({ [LAST_SCAN_KEY]: job });
}

/** SW 自动扫描的分析结果：含 jobSig，侧栏打开后可据此恢复现场。 */
export async function getLastAnalysis() {
  const obj = await chrome.storage.session.get(LAST_ANALYSIS_KEY);
  return obj[LAST_ANALYSIS_KEY] || null;
}

export async function setLastAnalysis(record) {
  if (!record) return;
  await chrome.storage.session.set({ [LAST_ANALYSIS_KEY]: record });
}

/** 自动扫描轻量锁，避免 SW 在同一职位上重复扣配额。 */
export async function claimAutoScan(sig, now) {
  const obj = await chrome.storage.session.get(AUTO_SCAN_LOCK_KEY);
  const lock = obj[AUTO_SCAN_LOCK_KEY];
  if (lock && lock.sig === sig && now - lock.at < 60000) return false;
  await chrome.storage.session.set({ [AUTO_SCAN_LOCK_KEY]: { sig, at: now } });
  return true;
}

/** 失败时释放锁，用户补上 key 再打开同一职位可以立刻重试。 */
export async function releaseAutoScan() {
  await chrome.storage.session.remove(AUTO_SCAN_LOCK_KEY);
}

/** hostname 是否属于内置平台或用户自定义白名单（支持子域匹配）。 */
export function isSupportedHost(hostname, settings) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  const list = BUILTIN_HOSTS.concat((settings && settings.customSites) || []);
  return list.some((site) => h === site || h.slice(-(site.length + 1)) === '.' + site);
}

/** 用于在 UI 中展示 key 的遮罩形式，绝不把完整 key 打进日志。 */
export function maskKey(key) {
  const k = String(key || '');
  if (!k) return '';
  if (k.length <= 10) return k.slice(0, 2) + '••••';
  return k.slice(0, 4) + '••••••••' + k.slice(-4);
}

export function hasProfile(settings) {
  return !!(settings && (settings.bio || settings.skills));
}
