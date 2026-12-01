/**
 * JobShield AI — 探针（发布者，必须在 bridge.js 之后加载）
 *
 * 解决的真实问题：Upwork / LinkedIn / Fiverr 都是 SPA，点开另一个职位不会整页刷新，
 * 只在 document_idle 抓一次会永远停在第一个职位。这里用三重触发：
 *   1. 初始扫描（页面加载完成）
 *   2. URL 轮询（1.2s 检查 location.href，覆盖 pushState 路由，无需改写页面 history 对象）
 *   3. MutationObserver（防抖 900ms，覆盖详情懒加载 / 无限滚动 / 客户端渲染）
 *   另有 popstate / hashchange 立即触发。
 *
 * 用「签名」去重：只有 标题 + 正文长度 + URL 变化时才广播，避免刷屏。
 */
(function (global) {
  'use strict';
  var NS = (global.JSAI = global.JSAI || {});
  if (NS.__probeBooted) return;
  NS.__probeBooted = true;

  var POLL_MS = 1200;
  var DEBOUNCE_MS = 900;
  var lastUrl = location.href;
  var lastSig = '';
  var debounceTimer = null;

  function signature(job) {
    return [job.url || '', job.title || '', job.descriptionChars || 0].join('\u0001');
  }

  function scan(reason) {
    if (!NS.extract || !NS.publish) return;
    var job;
    try { job = NS.extract(); } catch (e) { return; }
    if (!job.found) return;                 // 没抓到正文不广播，交由侧栏走手动粘贴兜底
    var sig = signature(job);
    if (sig === lastSig) return;
    lastSig = sig;
    job.trigger = reason || 'scan';
    NS.publish(job);
  }

  function debounced(reason) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () { scan(reason); }, DEBOUNCE_MS);
  }

  // 1) 初始扫描：document_idle 之后稍等，等客户端渲染把正文填进来
  setTimeout(function () { scan('init'); }, 350);

  // 2) SPA 路由变更：轮询 location.href，比改写 history.pushState 更稳（且不污染页面主世界）
  setInterval(function () {
    if (document.visibilityState === 'hidden') return;
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      debounced('route');
    }
  }, POLL_MS);

  window.addEventListener('popstate', function () { lastUrl = location.href; debounced('popstate'); });
  window.addEventListener('hashchange', function () { lastUrl = location.href; debounced('hashchange'); });

  // 3) DOM 变化：职位详情常在点开后异步注入
  if (typeof MutationObserver !== 'undefined' && document.body) {
    var observer = new MutationObserver(function (records) {
      if (!records || !records.length) return;
      // 只关心节点增删（文本微调不触发重扫），降低开销
      var structural = false;
      for (var i = 0; i < records.length; i++) {
        if (records[i].type === 'childList' && records[i].addedNodes.length) { structural = true; break; }
      }
      if (structural) debounced('dom');
    });
    try {
      observer.observe(document.body, { childList: true, subtree: true });
    } catch (e) { /* 极少数页面 body 被替换，忽略 */ }
  }

  // 从后台标签切回时补一次
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') debounced('visible');
  });
})(typeof window !== 'undefined' ? window : globalThis);
