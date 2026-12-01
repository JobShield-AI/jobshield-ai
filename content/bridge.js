/**
 * JobShield AI — 消息桥（订阅者，必须先于 probe.js 加载）
 *
 * 隐式调用纪律：manifest 的 content_scripts.js 数组顺序 = 依赖顺序。
 * 订阅者（本文件）先注册，probe.js 之后才发布初始扫描事件，
 * 否则「启动瞬间的事件无订阅者接住」这类隐性 bug 就会出现。
 *
 * 本文件不主动扫描，只负责：
 *   1. 响应侧栏的 JSAI_REQUEST_EXTRACT（拉取模式，保证侧栏打开时一定拿到最新数据）
 *   2. 提供 NS.publish（推送模式，供 probe.js 在路由/DOM 变化时广播）
 */
(function (global) {
  'use strict';
  var NS = (global.JSAI = global.JSAI || {});
  if (NS.__bridgeBooted) return; // 防止按需注入时重复注册监听器
  NS.__bridgeBooted = true;

  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return undefined;

    if (msg.type === 'JSAI_REQUEST_EXTRACT') {
      var payload;
      try {
        payload = NS.extract ? NS.extract() : null;
      } catch (e) {
        payload = {
          schema: 'jsai.job.v1', found: false, confidence: 'none',
          site: { id: 'error', label: 'Extraction failed' },
          url: location.href, host: location.hostname,
          capturedAt: new Date().toISOString(), source: 'error',
          title: '', company: '', location: '', budget: '', employmentType: '',
          datePosted: '', validThrough: '', skills: [], description: '',
          descriptionChars: 0,
          diagnostics: { jsonld: false, selectorHits: 0, urlLooksLikeJob: false, truncated: false, error: String(e) }
        };
      }
      sendResponse({ type: 'JSAI_EXTRACT_RESULT', payload: payload });
      return true; // 保持通道（同步返回也安全，明确声明便于将来改异步）
    }

    if (msg.type === 'JSAI_DIAGNOSE') {
      // 只输出结构计数与选择器命中，绝不输出页面正文
      var d = NS.extractDiagnostics ? NS.extractDiagnostics() : {};
      var job = NS.extract ? NS.extract() : {};
      sendResponse({
        type: 'JSAI_DIAGNOSE_RESULT',
        data: {
          adapter: d,
          source: job.source,
          confidence: job.confidence,
          descriptionChars: job.descriptionChars,
          diagnostics: job.diagnostics
        }
      });
      return true;
    }

    return undefined;
  });

  /** 推送：sidepanel 通过 chrome.runtime.onMessage 接收。无接收方时静默失败。 */
  NS.publish = function (payload) {
    try {
      var p = chrome.runtime.sendMessage({ type: 'JSAI_JOB_DETECTED', payload: payload });
      if (p && typeof p.catch === 'function') p.catch(function () { /* 侧栏未打开，正常情况 */ });
    } catch (e) { /* 扩展上下文失效（重载/卸载），静默 */ }
  };
})(typeof window !== 'undefined' ? window : globalThis);
