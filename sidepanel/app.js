/**
 * JobShield AI — 侧栏编排器（ES module，运行在受信任的扩展页）
 *
 * 消息架构（普通消息总线，模块职责清晰，无需事件总线）：
 *   content/bridge.js  ←── chrome.tabs.sendMessage ──  sidepanel（拉取，保证打开即最新）
 *   content/probe.js   ── chrome.runtime.sendMessage ──▶ sidepanel + background（推送，覆盖 SPA 路由）
 *   background.js      ── 自动扫描 + JSAI_ANALYSIS_READY ──▶ sidepanel；JSAI_SHOW_BADGE ──▶ content/badge.js
 *
 * 「任意网页」支持：9 个内置平台由 manifest 声明式注入；自定义白名单/其它页面在侧栏打开后
 * 用 activeTab + chrome.scripting 按需注入探针（files 顺序 = 依赖顺序）。
 * 受限页面（chrome://、应用商店、PDF）注入会失败 —— 回退到手动粘贴，永远可用。
 */
import {
  PROVIDERS, TONES, SETTINGS_KEY, getProvider, defaultModelFor,
  jobSignature, hostnameOf
} from './constants.js';
import {
  getSettings, saveSettings, clearAll, getLastScan, setLastScan,
  getLastAnalysis, setLastAnalysis, maskKey, hasProfile, isSupportedHost
} from './store.js';
import { analyzeJob, generateProposal } from './ai.js';
import {
  AIError, testConnection, ensureCustomEndpointPermission, normalizeOpenAIEndpoint
} from './providers.js';
import {
  drawShareCard, buildShareText, downloadCanvas, copyCanvasToClipboard, safeFilename
} from './share.js';
import * as UI from './ui.js';

const $ = UI.$;
// files 顺序即依赖顺序：selectors → extractor → bridge(订阅者) → badge(订阅者) → probe(发布者)
const PROBE_FILES = [
  'content/selectors.js',
  'content/extractor.js',
  'content/bridge.js',
  'content/badge.js',
  'content/probe.js'
];

const state = {
  settings: null,
  job: null,
  analysis: null,
  proposal: '',
  remoteAnalysis: null, // SW 自动扫描结果：{ sig, analysis }
  tabId: null,
  scanSeq: 0,
  controllers: { analyze: null, proposal: null },
  clearArmed: false
};

/* ─────────────────────────── 工具 ─────────────────────────── */

function withTimeout(promise, ms) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

function shortTitle(job) {
  const t = (job && job.title) || 'job posting';
  return t.length > 46 ? t.slice(0, 46) + '…' : t;
}

function sameJob(a, b) {
  if (!a || !b) return false;
  return a.url === b.url && a.title === b.title && a.descriptionChars === b.descriptionChars;
}

function abortAll() {
  ['analyze', 'proposal'].forEach((k) => {
    if (state.controllers[k]) {
      try { state.controllers[k].abort(); } catch (e) { /* noop */ }
      state.controllers[k] = null;
    }
  });
}

/** 任一请求进行中时禁用两个按钮；结束后统一恢复，避免并发重复扣配额。 */
function syncButtons() {
  const busy = !!(state.controllers.analyze || state.controllers.proposal);
  const a = $('analyzeBtn');
  const p = $('proposalBtn');
  if (a) a.disabled = busy;
  if (p) p.disabled = busy;
  UI.setLive(busy ? 'Working' : 'Ready', busy ? 'busy' : 'ok');
}

function nowLabel() {
  try { return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  catch (e) { return ''; }
}

/** 给当前标签推消息；页面不可注入或上下文失效时静默失败。 */
function tabMessage(tabId, payload) {
  if (typeof tabId !== 'number') return;
  try {
    const p = chrome.tabs.sendMessage(tabId, payload);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* noop */ }
}

function hideBadge() { tabMessage(state.tabId, { type: 'JSAI_HIDE_BADGE' }); }

function publishBadge(analysis) {
  if (!analysis) return;
  tabMessage(state.tabId, {
    type: 'JSAI_SHOW_BADGE',
    payload: {
      score: analysis.trustScore, verdict: analysis.verdict,
      sig: jobSignature(state.job)
    }
  });
}

/** 手动粘贴时构造与 extractor.js 同构的数据对象（不依赖 content 世界）。 */
function buildManualJob(text, host) {
  const clean = String(text || '').replace(/\u00a0/g, ' ').trim().slice(0, 14000);
  const m = clean.slice(0, 2500).match(/(?:US\$|\$|€|£)\s?\d[\d,]*(?:\.\d+)?[^\n]{0,40}/);
  return {
    schema: 'jsai.job.v1',
    found: clean.length > 0,
    confidence: clean.length > 180 ? 'high' : 'low',
    site: { id: 'manual', label: 'Pasted text' },
    url: '', host: host || '', capturedAt: new Date().toISOString(), source: 'manual',
    title: clean.split('\n')[0].slice(0, 120) || 'Pasted job posting',
    company: '', location: '', budget: m ? m[0].trim() : '',
    employmentType: '', datePosted: '', validThrough: '', skills: [],
    description: clean, descriptionChars: clean.length,
    diagnostics: { jsonld: false, selectorHits: 0, urlLooksLikeJob: false, truncated: clean.length >= 14000 }
  };
}

/* ─────────────────────────── 扫描 ─────────────────────────── */

async function requestExtract(tabId) {
  try {
    const res = await withTimeout(
      chrome.tabs.sendMessage(tabId, { type: 'JSAI_REQUEST_EXTRACT' }),
      2500
    );
    return res && res.payload ? res.payload : null;
  } catch (e) { return null; }
}

async function injectProbe(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: PROBE_FILES });
    await new Promise((r) => setTimeout(r, 120));
    return true;
  } catch (e) { return false; }
}

async function scanTab(opts) {
  const options = opts || {};
  const seq = ++state.scanSeq;
  let tabs;
  try { tabs = await chrome.tabs.query({ active: true, currentWindow: true }); }
  catch (e) { return; }
  const tab = tabs && tabs[0];
  if (!tab || typeof tab.id !== 'number') return;
  state.tabId = tab.id;

  // 自定义白名单站点没有声明式注入，打开面板时按需补注入（activeTab 授权）
  const host = hostnameOf(tab.url);
  if (!isSupportedHost(host, state.settings) && options.allowInject === false) return;

  let job = null;
  if (!options.forceInject) job = await requestExtract(tab.id);
  if (!job) {
    const injected = await injectProbe(tab.id);
    if (injected) job = await requestExtract(tab.id);
  }
  if (seq !== state.scanSeq) return; // 丢弃过期结果（切标签竞态）

  if (job && job.found) {
    applyJob(job, { silent: options.silent !== false });
  } else if (!options.silent) {
    UI.renderSource(null);
    UI.toast('Couldn\'t read this tab automatically. Paste the job text manually instead.', 'warn', 5200);
  }
}

let scanTimer = null;
function scheduleScan() {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => scanTab({ silent: true }), 420);
}

/** SW 的分析结果可能早于职位推送到达；两边都先存起来，等对方就绪再渲染。 */
function maybeRenderRemoteAnalysis() {
  const r = state.remoteAnalysis;
  if (!r || !state.job || !state.job.found) return;
  if (r.sig !== jobSignature(state.job)) return;
  state.analysis = r.analysis;
  const s = state.settings || {};
  const meta = [getProvider(s.provider).label + ' · ' + (s.model || ''),
    state.job.site && state.job.site.label, nowLabel()].filter(Boolean).join(' · ');
  UI.hideEmpty();
  UI.renderAnalysis(r.analysis, meta);
}

/** 接收新职位：去重、清理旧结果、按需恢复远程分析结果。 */
function applyJob(job, opts) {
  const o = opts || {};
  if (!job || !job.found) return;
  if (sameJob(state.job, job)) {
    state.job = job;
    UI.renderSource(job);
    maybeRenderRemoteAnalysis();
    return;
  }

  abortAll();
  hideBadge();
  state.job = job;
  state.analysis = null;
  state.proposal = '';
  state.remoteAnalysis = null;
  UI.show($('resultSection'), false);
  UI.show($('proposalSection'), false);
  UI.show($('analyzeSkeleton'), false);
  UI.show($('proposalSkeleton'), false);
  UI.setBusy('analyze', false);
  UI.setBusy('proposal', false);
  UI.renderSource(job);
  setLastScan(job).catch(() => {});
  maybeRenderRemoteAnalysis();

  const hasKey = !!(state.settings && state.settings.apiKey);
  if (!state.analysis) UI.setKeyHint(hasKey, true);
  if (!o.silent) UI.toast('Job detected · ' + shortTitle(job), 'ok');
}

/* ─────────────────────────── 分析 / 提案 ─────────────────────────── */

function statusCycler(elementId, steps) {
  const el = $(elementId);
  let i = 0;
  const timer = setInterval(() => {
    i = (i + 1) % steps.length;
    if (el) el.textContent = steps[i];
  }, 1700);
  return () => clearInterval(timer);
}

async function runAnalyze() {
  const s = state.settings;
  if (!s || !s.apiKey) {
    UI.toast('Add an API key for your provider in Settings first.', 'warn');
    UI.openDrawer();
    return;
  }
  if (!state.job || !state.job.found) {
    UI.toast('No job posting found. Rescan the tab or paste the text manually.', 'warn', 4800);
    return;
  }

  if (state.controllers.analyze) {
    try { state.controllers.analyze.abort(); } catch (e) { /* noop */ }
  }
  const controller = new AbortController();
  state.controllers.analyze = controller;
  syncButtons();
  UI.hideEmpty();
  UI.show($('resultSection'), false);
  UI.setBusy('analyze', true, 'Reading the posting…');
  const stopCycler = statusCycler('analyzeStatus', [
    'Reading the posting…', 'Checking scam & ghost-job signals…', 'Calibrating the trust score…'
  ]);

  try {
    const result = await analyzeJob({ settings: s, job: state.job, signal: controller.signal });
    if (controller.signal.aborted) return;
    state.analysis = result;
    const meta = [getProvider(s.provider).label + ' · ' + (s.model || ''),
      state.job.site && state.job.site.label, nowLabel()].filter(Boolean).join(' · ');
    UI.renderAnalysis(result, meta);
    UI.hideEmpty();
    publishBadge(result);
    setLastAnalysis({ sig: jobSignature(state.job), job: state.job, analysis: result, at: Date.now() })
      .catch(() => {});
    UI.toast('Trust score ready: ' + result.trustScore + '%', result.trustScore >= 75 ? 'ok' : 'warn');
    ($('scrollArea') || document.body).scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    if (controller.signal.aborted || (e instanceof AIError && e.code === 'ABORTED')) {
      UI.toast('Analysis cancelled.', '');
      UI.setKeyHint(true, true);
    } else {
      UI.toast(e && e.message ? e.message : 'Analysis failed.', 'err', 6500);
      UI.setKeyHint(true, true);
    }
  } finally {
    stopCycler();
    state.controllers.analyze = null;
    UI.setBusy('analyze', false);
    syncButtons();
  }
}

async function runProposal() {
  const s = state.settings;
  if (!s || !s.apiKey) {
    UI.toast('Add an API key for your provider in Settings first.', 'warn');
    UI.openDrawer();
    return;
  }
  if (!state.job || !state.job.found) {
    UI.toast('No job posting found. Rescan the tab or paste the text manually.', 'warn', 4800);
    return;
  }

  if (state.controllers.proposal) {
    try { state.controllers.proposal.abort(); } catch (e) { /* noop */ }
  }
  const controller = new AbortController();
  state.controllers.proposal = controller;
  syncButtons();
  UI.hideEmpty();
  UI.show($('proposalSection'), false);
  UI.setBusy('proposal', true, 'Writing your proposal…');
  const stopCycler = statusCycler('proposalStatus', [
    'Writing your proposal…', 'Matching your skills to the brief…', 'Polishing the tone…'
  ]);

  try {
    const text = await generateProposal({
      settings: s, job: state.job, tone: s.tone || 'professional',
      outputLanguage: s.outputLanguage || 'auto', signal: controller.signal
    });
    if (controller.signal.aborted) return;
    state.proposal = text;
    UI.renderProposal(text, hasProfile(s));
    UI.hideEmpty();
    UI.toast('Proposal ready (' + UI.toneLabel(s.tone) + ' · ' +
      UI.outputLanguageLabel(s.outputLanguage) + ').', 'ok');
    const card = $('proposalSection');
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    if (controller.signal.aborted || (e instanceof AIError && e.code === 'ABORTED')) {
      UI.toast('Proposal generation cancelled.', '');
    } else {
      UI.toast(e && e.message ? e.message : 'Proposal generation failed.', 'err', 6500);
    }
    if (!$('resultSection') || $('resultSection').hasAttribute('hidden')) UI.setKeyHint(true, true);
  } finally {
    stopCycler();
    state.controllers.proposal = null;
    UI.setBusy('proposal', false);
    syncButtons();
  }
}

/* ─────────────────────────── 分享卡片 ─────────────────────────── */

function openShare() {
  if (!state.analysis) {
    UI.toast('Run Analyze first, then share the report.', 'warn');
    return;
  }
  const canvas = $('shareCanvas');
  drawShareCard(canvas, { job: state.job, analysis: state.analysis });
  UI.show($('shareBackdrop'), true);
  UI.show($('shareModal'), true);
}

function closeShare() {
  UI.show($('shareBackdrop'), false);
  UI.show($('shareModal'), false);
}

/* ─────────────────────────── 设置抽屉 ─────────────────────────── */

function fillProviderSelect() {
  const sel = $('providerSelect');
  if (!sel) return;
  sel.replaceChildren();
  PROVIDERS.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.label + ' — ' + p.hint;
    sel.appendChild(opt);
  });
}

function fillModelOptions(providerId) {
  const list = $('modelOptions');
  if (!list) return;
  list.replaceChildren();
  const p = getProvider(providerId);
  p.models.forEach((id) => {
    const opt = document.createElement('option');
    opt.value = id;
    opt.label = id;
    list.appendChild(opt);
  });
}

/** 切换 provider 时同步表单文案与自定义端点可见性，不改动已保存设置。 */
function applyProviderUI(providerId) {
  const p = getProvider(providerId);
  if ($('providerHint')) $('providerHint').textContent = p.hint;
  if ($('apiKeyLabel')) $('apiKeyLabel').textContent = p.keyLabel;
  if ($('keyRequiredTag')) {
    UI.show($('keyRequiredTag'), p.needsKey);
    $('keyRequiredTag').textContent = 'required';
  }
  if ($('apiKeyInput')) $('apiKeyInput').placeholder = p.keyPlaceholder;
  if ($('aiStudioLink')) {
    if (p.keyUrl) {
      $('aiStudioLink').href = p.keyUrl;
      $('aiStudioLink').textContent = p.keyUrlLabel;
      UI.show($('aiStudioLink'), true);
    } else {
      UI.show($('aiStudioLink'), false);
    }
  }
  UI.show($('customEndpointField'), p.id === 'custom');
  fillModelOptions(p.id);
  const status = $('connectionStatus');
  if (status) { status.textContent = ''; status.className = 'connection-status'; }
}

function fillSettingsForm() {
  const s = state.settings || {};
  if ($('providerSelect')) $('providerSelect').value = s.provider || PROVIDERS[0].id;
  applyProviderUI(s.provider || PROVIDERS[0].id);
  if ($('modelInput')) $('modelInput').value = s.model || defaultModelFor(s.provider);
  if ($('apiKeyInput')) $('apiKeyInput').value = (s.keys && s.keys[s.provider]) || '';
  if ($('customBaseUrlInput')) $('customBaseUrlInput').value = s.customBaseUrl || '';
  if ($('bioInput')) $('bioInput').value = s.bio || '';
  if ($('skillsInput')) $('skillsInput').value = s.skills || '';
  if ($('autoScanToggle')) $('autoScanToggle').checked = s.autoScan === true;
  if ($('customSitesInput')) $('customSitesInput').value = (s.customSites || []).join(', ');
  const hint = $('savedKeyHint');
  if (hint) {
    const key = (s.keys && s.keys[s.provider]) || '';
    if (key) {
      hint.textContent = 'Saved: ' + maskKey(key);
      hint.removeAttribute('hidden');
    } else {
      hint.setAttribute('hidden', '');
    }
  }
  const status = $('drawerStatus');
  if (status) status.textContent = '';
}

/** 从当前表单读取值（尚未保存），用于 Save 和 Test connection。 */
function collectFormSettings() {
  const provider = $('providerSelect') ? $('providerSelect').value : PROVIDERS[0].id;
  return {
    provider,
    model: $('modelInput') ? $('modelInput').value.trim() : defaultModelFor(provider),
    apiKey: $('apiKeyInput') ? $('apiKeyInput').value.trim() : '',
    customBaseUrl: $('customBaseUrlInput') ? $('customBaseUrlInput').value.trim() : '',
    bio: $('bioInput') ? $('bioInput').value.trim() : '',
    skills: $('skillsInput') ? $('skillsInput').value.trim() : '',
    autoScan: $('autoScanToggle') ? $('autoScanToggle').checked : false,
    customSites: $('customSitesInput') ? $('customSitesInput').value : ''
  };
}

async function saveForm() {
  if (!state.settings) return;
  const next = await saveSettings(collectFormSettings());
  state.settings = next;
  fillSettingsForm();
  const status = $('drawerStatus');
  if (status) {
    status.textContent = 'Saved ✓';
    setTimeout(() => { if (status.textContent === 'Saved ✓') status.textContent = ''; }, 2600);
  }
  UI.toast('Settings saved locally.', 'ok');
  if (!state.analysis && $('resultSection') && $('resultSection').hasAttribute('hidden')) {
    UI.setKeyHint(!!next.apiKey, !!(state.job && state.job.found));
  }
}

async function runConnectionTest() {
  const btn = $('testConnectionBtn');
  const status = $('connectionStatus');
  const form = collectFormSettings();
  const temp = Object.assign({}, state.settings, {
    provider: form.provider,
    model: form.model || defaultModelFor(form.provider),
    apiKey: form.apiKey,
    customBaseUrl: form.customBaseUrl
  });
  if (btn) btn.disabled = true;
  if (status) { status.className = 'connection-status'; status.textContent = 'Testing…'; }
  try {
    if (form.provider === 'custom' && !normalizeOpenAIEndpoint(form.customBaseUrl)) {
      throw new AIError('Enter a valid custom Base URL first.', 'NO_ENDPOINT');
    }
    const granted = await ensureCustomEndpointPermission(temp);
    if (!granted) throw new AIError('Host permission was not granted for that endpoint.', 'NO_PERMISSION');
    const res = await testConnection(temp);
    if (status) {
      status.textContent = 'Connected · ' + res.provider + ' · ' + res.model + ' · ' + res.latencyMs + 'ms';
      status.className = 'connection-status is-ok';
    }
    UI.toast('Connection OK (' + res.latencyMs + 'ms).', 'ok');
  } catch (e) {
    const msg = e && e.message ? e.message : 'Connection failed.';
    if (status) { status.textContent = msg.slice(0, 110); status.className = 'connection-status is-err'; }
    UI.toast(msg, 'err', 6000);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ─────────────────────────── 事件绑定 ─────────────────────────── */

function toggleCollapse(btnId, panelId) {
  const btn = $(btnId);
  const panel = $(panelId);
  if (!btn || !panel) return;
  btn.addEventListener('click', () => {
    const opening = panel.hasAttribute('hidden');
    UI.show(panel, opening);
    btn.setAttribute('aria-expanded', opening ? 'true' : 'false');
    if (opening && panelId === 'manualPanel' && $('manualText')) $('manualText').focus();
  });
}

function wireEvents() {
  $('analyzeBtn').addEventListener('click', () => runAnalyze());
  $('proposalBtn').addEventListener('click', () => runProposal());
  $('regenBtn').addEventListener('click', () => runProposal());
  $('rescanBtn').addEventListener('click', () => {
    UI.toast('Re-scanning this tab…', '', 1800);
    scanTab({ forceInject: false, silent: false });
  });

  $('cancelAnalyzeBtn').addEventListener('click', () => {
    if (state.controllers.analyze) state.controllers.analyze.abort();
  });
  $('cancelProposalBtn').addEventListener('click', () => {
    if (state.controllers.proposal) state.controllers.proposal.abort();
  });

  $('copyBtn').addEventListener('click', async () => {
    if (!state.proposal) { UI.toast('Generate a proposal first.', 'warn'); return; }
    const ok = await UI.copyText(state.proposal);
    UI.toast(ok ? 'Proposal copied to clipboard.' : 'Copy failed — select the text manually.', ok ? 'ok' : 'err');
  });

  // Share card
  $('shareBtn').addEventListener('click', openShare);
  $('shareCloseBtn').addEventListener('click', closeShare);
  $('shareBackdrop').addEventListener('click', closeShare);
  $('shareDownloadBtn').addEventListener('click', () => {
    const ok = downloadCanvas($('shareCanvas'), safeFilename(state.job && state.job.title));
    UI.toast(ok ? 'Report card downloaded.' : 'Download is not supported here.', ok ? 'ok' : 'err');
  });
  $('shareCopyImageBtn').addEventListener('click', async () => {
    const ok = await copyCanvasToClipboard($('shareCanvas'));
    if (ok) UI.toast('Report image copied — paste it into your post.', 'ok');
    else {
      const textOk = await UI.copyText(buildShareText({ job: state.job, analysis: state.analysis }));
      UI.toast(textOk ? 'Image copy unavailable — copied text instead.' : 'Copy failed.', textOk ? 'ok' : 'err');
    }
  });
  $('shareCopyTextBtn').addEventListener('click', async () => {
    const ok = await UI.copyText(buildShareText({ job: state.job, analysis: state.analysis }));
    UI.toast(ok ? 'Report text copied.' : 'Copy failed.', ok ? 'ok' : 'err');
  });

  // Tone selector
  $('toneGroup').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('.seg');
    if (!btn) return;
    const tone = btn.getAttribute('data-tone');
    if (!TONES.some((t) => t.id === tone)) return;
    UI.setTone(tone);
    state.settings = await saveSettings({ tone });
  });

  // Output language selector (Auto follows the job posting's language)
  $('languageSelect').addEventListener('change', async (ev) => {
    const id = ev.target.value;
    state.settings = await saveSettings({ outputLanguage: id });
    UI.setOutputLanguage(state.settings.outputLanguage);
    UI.toast('Proposal language: ' + UI.outputLanguageLabel(state.settings.outputLanguage) + '.', 'ok', 2400);
  });

  // Drawer
  $('settingsBtn').addEventListener('click', () => { fillSettingsForm(); UI.openDrawer(); });
  $('closeDrawerBtn').addEventListener('click', UI.closeDrawer);
  $('drawerBackdrop').addEventListener('click', UI.closeDrawer);
  $('saveSettingsBtn').addEventListener('click', () => saveForm().catch((e) => UI.toast('Save failed: ' + e.message, 'err')));
  $('testConnectionBtn').addEventListener('click', () => runConnectionTest().catch((e) => {
    const status = $('connectionStatus');
    if (status) { status.textContent = e && e.message ? e.message : 'Connection failed.'; status.className = 'connection-status is-err'; }
  }));

  $('providerSelect').addEventListener('change', (ev) => {
    const id = ev.target.value;
    applyProviderUI(id);
    const p = getProvider(id);
    if ($('modelInput')) $('modelInput').value = p.models[0] || '';
    if ($('apiKeyInput')) $('apiKeyInput').value = (state.settings && state.settings.keys && state.settings.keys[id]) || '';
    const hint = $('savedKeyHint');
    if (hint) hint.setAttribute('hidden', '');
  });

  $('toggleKeyBtn').addEventListener('click', () => {
    const input = $('apiKeyInput');
    const btn = $('toggleKeyBtn');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.textContent = showing ? 'Show' : 'Hide';
    btn.setAttribute('aria-label', showing ? 'Show key' : 'Hide key');
  });

  // 两步确认清除数据，避免误触
  $('clearDataBtn').addEventListener('click', async () => {
    const btn = $('clearDataBtn');
    if (!state.clearArmed) {
      state.clearArmed = true;
      btn.textContent = 'Click again to confirm';
      setTimeout(() => { state.clearArmed = false; btn.textContent = 'Clear data'; }, 4000);
      return;
    }
    state.clearArmed = false;
    btn.textContent = 'Clear data';
    await clearAll();
    state.settings = await getSettings();
    state.job = null; state.analysis = null; state.proposal = ''; state.remoteAnalysis = null;
    UI.show($('resultSection'), false);
    UI.show($('proposalSection'), false);
    fillSettingsForm();
    UI.setTone(state.settings.tone);
    UI.setOutputLanguage(state.settings.outputLanguage);
    UI.setKeyHint(false, false);
    hideBadge();
    UI.toast('All local data cleared.', 'ok');
  });

  // Manual paste / raw preview
  toggleCollapse('manualToggle', 'manualPanel');
  toggleCollapse('detailsToggle', 'detailsPanel');
  $('manualClearBtn').addEventListener('click', () => { $('manualText').value = ''; $('manualText').focus(); });
  $('manualApplyBtn').addEventListener('click', () => {
    const text = $('manualText').value.trim();
    if (!text) { UI.toast('Paste a job description first.', 'warn'); return; }
    applyJob(buildManualJob(text, state.job && state.job.host), { silent: false });
    UI.toast('Using your pasted text.', 'ok');
    UI.show($('manualPanel'), false);
    $('manualToggle').setAttribute('aria-expanded', 'false');
  });
  $('manualText').addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') $('manualApplyBtn').click();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (!$('shareModal').hasAttribute('hidden')) closeShare();
    else if (!$('drawer').hasAttribute('hidden')) UI.closeDrawer();
  });

  // 内容脚本推送（SPA 路由 / DOM 变化）
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'JSAI_JOB_DETECTED' && msg.payload) {
      const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
      if (senderTabId !== null && state.tabId !== null && senderTabId !== state.tabId) return;
      if (senderTabId !== null) state.tabId = senderTabId;
      applyJob(msg.payload, { silent: false });
      return;
    }
    if (msg.type === 'JSAI_ANALYSIS_READY' && msg.payload) {
      state.remoteAnalysis = msg.payload;
      maybeRenderRemoteAnalysis();
      return;
    }
    if (msg.type === 'JSAI_ANALYSIS_ERROR' && msg.payload) {
      UI.toast('Auto-scan failed: ' + String(msg.payload.message || '').slice(0, 100), 'warn', 5000);
      return;
    }
    if (msg.type === 'JSAI_FOCUS_RESULT' && !$('resultSection').hasAttribute('hidden')) {
      const card = $('resultSection');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  chrome.tabs.onActivated.addListener(() => scheduleScan());
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab && tab.active) scheduleScan();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    getSettings().then((s) => {
      state.settings = s;
      UI.setTone(s.tone);
      UI.setOutputLanguage(s.outputLanguage);
    });
  });
}

/* ─────────────────────────── 启动 ─────────────────────────── */

async function init() {
  state.settings = await getSettings();
  fillProviderSelect();
  fillSettingsForm();
  UI.setTone(state.settings.tone);
  UI.fillOutputLanguages(state.settings.outputLanguage);
  wireEvents();

  const cached = await getLastScan();
  if (cached && cached.found) {
    state.job = cached;
    UI.renderSource(cached);
  }
  const cachedAnalysis = await getLastAnalysis();
  if (cachedAnalysis && cachedAnalysis.sig) {
    state.remoteAnalysis = cachedAnalysis;
    maybeRenderRemoteAnalysis();
  }
  UI.setKeyHint(!!state.settings.apiKey, !!(cached && cached.found));

  await scanTab({ silent: true });
  if (!state.settings.apiKey) {
    UI.toast('Welcome! Choose a provider and add its API key in Settings to get started.', '', 6000);
  }
}

init().catch((e) => {
  console.error('[JobShield] init failed:', e);
  UI.toast('Initialisation failed: ' + (e && e.message ? e.message : e), 'err', 8000);
});
