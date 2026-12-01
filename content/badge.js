/**
 * JobShield AI — 页面内浮动信任徽章（订阅者）
 *
 * 架构决策：
 *   1. 用 Shadow DOM 承载徽章，隔绝站点 CSS，也避免插件样式污染页面。
 *   2. 只订阅消息，不主动扫描：SW 分析完成后发 JSAI_SHOW_BADGE，新职位发 JSAI_HIDE_BADGE。
 *      这样徽章永远和侧栏里的结果一致，不存在两套分数。
 *   3. 位置锚定在职位标题右侧；会先算出页头（header / [role=banner] / sticky nav）底边，
 *      徽章永远放在该底边之下，绝不遮挡页面导航或标题栏。随滚动/缩放重定位。
 *   4. 徽章带 × 关闭按钮；关闭状态按职位签名 sig 记入 storage.session，
 *      同一职位的重扫不会再次弹出，换职位则自动恢复。
 *   5. 点击徽章只发一条 JSAI_OPEN_PANEL 给 SW，由 SW 打开侧栏 —— 内容脚本不碰页面行为。
 *
 * 本文件运行在 content script 的 ISOLATED 世界，不支持 ESM，使用 IIFE + JSAI 命名空间。
 */
(function (global) {
  'use strict';
  var NS = (global.JSAI = global.JSAI || {});
  if (NS.__badgeBooted) return;
  NS.__badgeBooted = true;

  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;

  var HOST_ID = 'jsai-trust-badge';
  var DISMISS_KEY = 'jsai.badge.dismissedSig';
  var host = null;
  var shadow = null;
  var anchor = null;
  var dismissedSig = null;

  var CSS = [
    ':host{position:fixed;z-index:2147483000;top:12px;right:12px;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;',
    'line-height:1;pointer-events:none;}',
    '.badge{display:inline-flex;align-items:center;gap:4px;pointer-events:auto;}',
    '.pill{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;',
    'padding:7px 11px;border-radius:999px;cursor:pointer;',
    'font-size:11.5px;font-weight:650;letter-spacing:.1px;color:#eef3ff;',
    'background:rgba(14,22,38,.9);border:1px solid rgba(150,178,224,.28);',
    'box-shadow:0 6px 20px rgba(0,0,0,.35),0 1px 0 rgba(255,255,255,.08) inset;',
    'backdrop-filter:blur(14px) saturate(160%);transition:transform .16s,filter .16s,border-color .16s;}',
    '.pill:hover{transform:translateY(-1px);filter:brightness(1.12);}',
    '.pill:active{transform:translateY(0) scale(.98);}',
    '.pill.good{color:#7ff0bf;border-color:rgba(61,220,151,.42);}',
    '.pill.warn{color:#ffd27a;border-color:rgba(245,185,66,.45);}',
    '.pill.bad{color:#ff9aa8;border-color:rgba(251,113,133,.45);}',
    '.pill .dot{width:6px;height:6px;border-radius:50%;background:currentColor;',
    'box-shadow:0 0 8px currentColor;flex:0 0 6px;}',
    '.dismiss{width:18px;height:18px;flex:0 0 18px;display:grid;place-items:center;',
    'padding:0;border-radius:50%;cursor:pointer;color:#cfdcf5;font-size:15px;line-height:1;',
    'background:rgba(14,22,38,.9);border:1px solid rgba(150,178,224,.28);',
    'box-shadow:0 4px 14px rgba(0,0,0,.3);transition:filter .16s,color .16s;}',
    '.dismiss:hover{color:#fff;filter:brightness(1.25);}',
    '@media (prefers-reduced-motion:reduce){.pill,.dismiss{transition:none;}}'
  ].join('');

  /** 从站点适配层拿标题选择器；只取语义钩子，哈希类名一律不碰。 */
  function titleSelectors() {
    var list = [];
    var adapters = NS.adapters || [];
    for (var i = 0; i < adapters.length; i++) {
      var f = adapters[i].fields || {};
      list = list.concat(f.title || []);
    }
    var generic = NS.genericSelectors || {};
    list = list.concat(generic.title || []);
    list.push('h1');
    return list;
  }

  function findAnchor() {
    var sels = titleSelectors();
    for (var i = 0; i < sels.length; i++) {
      var nodes;
      try { nodes = document.querySelectorAll(sels[i]); } catch (e) { continue; }
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (!n || (host && (n === host || host.contains(n)))) continue;
        if (n.closest && n.closest('#' + HOST_ID)) continue;
        var rect = n.getBoundingClientRect ? n.getBoundingClientRect() : null;
        if (!rect || (!rect.width && !rect.height)) continue;
        var text = (n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim();
        if (text.length >= 4) return n;
      }
    }
    return null;
  }

  /**
   * 页头底边：只认页面顶部的或 sticky/fixed 的 header/banner/nav。
   * 大容器（>320px 高）不算页头，避免把整个侧栏误判为导航区。
   */
  function headerBottom() {
    var nodes;
    try {
      nodes = document.querySelectorAll(
        'header,[role="banner"],nav,[class*="header"],[id*="header"],[class*="navbar"],[id*="navbar"]'
      );
    } catch (e) { return 0; }
    var bottom = 0;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n || (n.closest && n.closest('#' + HOST_ID))) continue;
      var r = n.getBoundingClientRect ? n.getBoundingClientRect() : null;
      if (!r || !r.width || !r.height || r.height > 320 || r.bottom < 0) continue;
      var st = window.getComputedStyle ? window.getComputedStyle(n) : null;
      var sticky = !!st && /^(fixed|sticky)$/.test(st.position);
      if (r.top > 8 && !sticky) continue;
      bottom = Math.max(bottom, r.bottom);
    }
    return Math.min(bottom + 6, Math.max(0, window.innerHeight - 44));
  }

  function place() {
    if (!host) return;
    host.style.visibility = 'hidden';
    var w = host.getBoundingClientRect().width || 145;
    var h = host.getBoundingClientRect().height || 30;
    var safeTop = headerBottom();
    anchor = findAnchor();
    var left = Math.max(8, window.innerWidth - w - 14);
    var top = Math.max(12, safeTop);
    if (anchor) {
      var r = anchor.getBoundingClientRect();
      var beside = r.right + 10;
      var titleTop = Math.max(r.top, safeTop);
      if (beside + w < window.innerWidth - 8 && titleTop < window.innerHeight - h - 8) {
        left = beside;
        top = titleTop;
      } else {
        left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
        top = Math.max(r.bottom + 8, safeTop);
      }
    }
    var maxTop = Math.max(6, window.innerHeight - h - 8);
    host.style.left = Math.round(left) + 'px';
    host.style.top = Math.round(Math.min(Math.max(6, top), maxTop)) + 'px';
    host.style.right = 'auto';
    host.style.visibility = 'visible';
  }

  function ensureHost() {
    if (host && host.isConnected) return host;
    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('aria-live', 'polite');
    try {
      shadow = host.attachShadow({ mode: 'open' });
      var style = document.createElement('style');
      style.textContent = CSS;
      shadow.appendChild(style);
    } catch (e) {
      shadow = null; // 极少数老浏览器不支持 shadow DOM，直接挂在宿主上
    }
    (document.body || document.documentElement).appendChild(host);
    var target = shadow || host;
    while (target.childNodes.length > (shadow ? 1 : 0)) target.removeChild(target.lastChild);

    if (!window.__jsaiBadgeListeners) {
      window.__jsaiBadgeListeners = true;
      window.addEventListener('scroll', place, true);
      window.addEventListener('resize', place, { passive: true });
    }
    return host;
  }

  function hide() {
    anchor = null;
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    shadow = null;
  }

  function labelFor(data) {
    // 注意：Number(null) === 0，必须先把 null / 空值判掉，否则失败会被显示成「0% High Risk」
    if (data.score == null || data.score === '') return { text: '⚠️ Scan failed', tone: 'warn' };
    var score = Number(data.score);
    if (!Number.isFinite(score)) return { text: '⚠️ Scan failed', tone: 'warn' };
    score = Math.max(0, Math.min(100, Math.round(score)));
    if (score >= 75) return { text: '🛡️ ' + score + '% Safe', tone: 'good' };
    if (score >= 45) return { text: '⚠️ ' + score + '% Caution', tone: 'warn' };
    return { text: '⚠️ ' + score + '% High Risk', tone: 'bad' };
  }

  function rememberDismiss(sig) {
    dismissedSig = sig || null;
    try {
      if (chrome.storage && chrome.storage.session && chrome.storage.session.set) {
        var patch = {};
        patch[DISMISS_KEY] = dismissedSig || '';
        var p = chrome.storage.session.set(patch);
        if (p && typeof p.catch === 'function') p.catch(function () { /* noop */ });
      }
    } catch (e) { /* 非扩展环境，保留内存状态即可 */ }
  }

  function wasDismissed(sig) {
    if (!sig) return false;
    if (dismissedSig === sig) return true;
    try {
      if (chrome.storage && chrome.storage.session && chrome.storage.session.get) {
        var p = chrome.storage.session.get(DISMISS_KEY);
        if (p && typeof p.then === 'function') {
          return p.then(function (obj) {
            dismissedSig = obj[DISMISS_KEY] || null;
            return dismissedSig === sig;
          }).catch(function () { return false; });
        }
      }
    } catch (e) { /* noop */ }
    return false;
  }

  function show(data) {
    var d = data || {};
    return Promise.resolve(wasDismissed(d.sig)).then(function (dismissed) {
      if (dismissed) { hide(); return; }
      ensureHost();
      var target = shadow || host;
      while (target.childNodes.length > (shadow ? 1 : 0)) target.removeChild(target.lastChild);

      var wrap = document.createElement('div');
      wrap.className = 'badge';

      var label = labelFor(d);
      var tone = /^(good|warn|bad)$/.test(d.tone) ? d.tone : label.tone;
      var pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'pill ' + tone;
      pill.textContent = label.text;
      pill.title = 'Open JobShield AI report' + (d.verdict ? ' · ' + d.verdict : '');
      pill.addEventListener('click', function (ev) {
        ev.preventDefault();
        try {
          var p = chrome.runtime.sendMessage({ type: 'JSAI_OPEN_PANEL' });
          if (p && typeof p.catch === 'function') p.catch(function () { /* noop */ });
        } catch (e) { /* 扩展上下文失效，静默 */ }
      });

      var dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'dismiss';
      dismiss.textContent = '×';
      dismiss.title = 'Dismiss this badge';
      dismiss.setAttribute('aria-label', 'Dismiss JobShield badge');
      dismiss.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        rememberDismiss(d.sig);
        hide();
      });

      wrap.appendChild(pill);
      wrap.appendChild(dismiss);
      target.appendChild(wrap);
      place();
    });
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg || typeof msg !== 'object') return undefined;
    if (msg.type === 'JSAI_SHOW_BADGE') {
      show(msg.payload || {}).catch(function () { /* noop */ });
      return undefined;
    }
    if (msg.type === 'JSAI_HIDE_BADGE') { hide(); return undefined; }
    return undefined;
  });

  /** 诊断出口：只返回是否挂载，不返回任何页面内容。 */
  NS.badgeDiagnostics = function () {
    return {
      mounted: !!(host && host.isConnected),
      anchored: !!anchor,
      headerBottom: headerBottom(),
      dismissedSig: dismissedSig || ''
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
