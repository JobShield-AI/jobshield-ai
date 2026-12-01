/**
 * JobShield AI — background service worker (Manifest V3)
 *
 * 架构决策（v2）：
 *   - SW 现在承担「自动扫描」这一件后台工作：内容脚本发布 JSAI_JOB_DETECTED 后，
 *     若用户开启 autoScan，SW 直接调用共享的 analyzeJob()，把结果写入 session 存储，
 *     并向页面推送徽章、向侧栏广播结果。这样即使侧栏没打开，也会在打开职位时完成分析。
 *   - SW 仍然不持有任何长期变量：设置读 storage.local，缓存读 storage.session，
 *     请求间的「同一职位不重复扫」用 session 里的轻量锁实现（60 秒有效）。
 *   - 手动 Analyze / Write proposal 仍由侧栏直接发请求，不经过 SW 中转。
 *   - 不在 SW 里注册 setInterval；MV3 定时任务应用 chrome.alarms（本插件不需要）。
 */
import { jobSignature } from './sidepanel/constants.js';
import { getSettings, saveSettings, setLastAnalysis, claimAutoScan, releaseAutoScan } from './sidepanel/store.js';
import { analyzeJob } from './sidepanel/ai.js';

/** 首次安装时写入默认值（normalize 会保留用户已有的 key / profile）。 */
async function applyDefaults() {
  await saveSettings({});
}

let fallbackRegistered = false;

/**
 * 把 action 点击绑定为「打开侧栏」。
 * openPanelOnActionClick 自 Chrome 116 起可用；更老的版本回退到 action.onClicked + sidePanel.open。
 */
async function bindActionToSidePanel() {
  let bound = false;
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      bound = true;
    } catch (err) {
      console.warn('[JobShield] setPanelBehavior 不可用，使用 action.onClicked 回退：', err);
    }
  }
  if (!bound && !fallbackRegistered) {
    fallbackRegistered = true;
    chrome.action.onClicked.addListener((tab) => {
      const opts = tab && typeof tab.windowId === 'number'
        ? { windowId: tab.windowId }
        : { tabId: tab && tab.id };
      chrome.sidePanel.open(opts).catch((e) =>
        console.warn('[JobShield] sidePanel.open 失败：', e)
      );
    });
  }
  return bound;
}

/** 给页面推消息；内容脚本未注入时静默失败，不影响主流程。 */
async function pageMessage(tabId, payload) {
  if (typeof tabId !== 'number') return;
  try { await chrome.tabs.sendMessage(tabId, payload); }
  catch (e) { /* 页面不可注入或上下文失效，正常情况 */ }
}

/** 广播给扩展页（侧栏）；没有接收方时静默失败。 */
function broadcast(payload) {
  try {
    const p = chrome.runtime.sendMessage(payload);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* noop */ }
}

/** 自动扫描一次职位：去重 → 隐藏旧徽章 → 分析 → 缓存 + 推徽章 + 广播结果。 */
async function autoScanJob(payload, tabId) {
  if (!payload || !payload.found) return;
  const settings = await getSettings();
  if (!settings.autoScan) return;

  const sig = jobSignature(payload);
  if (!(await claimAutoScan(sig, Date.now()))) return;

  await pageMessage(tabId, { type: 'JSAI_HIDE_BADGE' });
  try {
    const analysis = await analyzeJob({ settings, job: payload });
    await setLastAnalysis({ sig, job: payload, analysis, at: Date.now() });
    await pageMessage(tabId, {
      type: 'JSAI_SHOW_BADGE',
      payload: { score: analysis.trustScore, verdict: analysis.verdict, sig }
    });
    broadcast({ type: 'JSAI_ANALYSIS_READY', payload: { sig, analysis } });
  } catch (e) {
    await releaseAutoScan().catch(() => {});
    const message = e && e.message ? e.message : 'Auto-scan failed.';
    await pageMessage(tabId, {
      type: 'JSAI_SHOW_BADGE',
      payload: { score: null, verdict: 'Scan failed', tone: 'warn', sig }
    });
    broadcast({ type: 'JSAI_ANALYSIS_ERROR', payload: { sig, message } });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  applyDefaults().catch((e) => console.warn('[JobShield] 初始化默认值失败：', e));
  bindActionToSidePanel();
});
chrome.runtime.onStartup.addListener(() => {
  bindActionToSidePanel();
});
bindActionToSidePanel();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return undefined;

  if (msg.type === 'JSAI_OPEN_PANEL') {
    const tabId = (sender && sender.tab && sender.tab.id) || msg.tabId;
    const opts = typeof tabId === 'number'
      ? { tabId }
      : { windowId: sender && sender.tab && sender.tab.windowId };
    chrome.sidePanel
      .open(opts)
      .then(() => {
        // 让已打开的侧栏滚到结果卡片（新侧栏收到时会自动恢复缓存结果）
        broadcast({ type: 'JSAI_FOCUS_RESULT' });
        sendResponse({ ok: true });
      })
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true; // 异步 sendResponse，保持通道开启
  }

  if (msg.type === 'JSAI_JOB_DETECTED') {
    const tabId = sender && sender.tab && sender.tab.id;
    // 不返回 true：内容脚本只广播，不需要响应；异步逻辑自行完成。
    autoScanJob(msg.payload, tabId).catch((e) =>
      console.warn('[JobShield] auto-scan failed:', e)
    );
    return undefined;
  }

  return undefined;
});
