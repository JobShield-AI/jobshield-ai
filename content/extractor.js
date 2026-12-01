/**
 * JobShield AI — 职位信息提取器（content script，ISOLATED 世界，不支持 ESM）
 *
 * 提取优先级（抗站点改版设计）：
 *   A. JSON-LD schema.org/JobPosting  ← 最稳定，完全绕开 DOM 类名（LinkedIn / Upwork 常输出）
 *   B. 站点适配层语义选择器          ← 只用 data-test / itemprop / aria / 稳定 BEM 语义类
 *   C. 通用启发式                    ← 任意网页都能拿到「最像正文的文本块」
 *   D. 手动粘贴                      ← 侧栏兜底，永远可用
 *
 * 合规：只读当前用户已在本机渲染出来的页面文本；不发请求、不读 Cookie、不碰凭据、
 *      不绕过登录/付费墙。提取结果只描述结构，不落地站点源。
 */
(function (global) {
  'use strict';
  var NS = (global.JSAI = global.JSAI || {});

  var MAX_DESC = 14000;   // 送进模型的描述上限，控制 token 成本
  var MIN_DESC = 180;     // 低于此长度认为「没抓到正文」

  /* ------------------------------ 文本工具 ------------------------------ */

  function normalize(text) {
    return String(text == null ? '' : text)
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** 纯字符串去标签：不把不可信 HTML 插入 DOM，避免扩展页脚本执行风险。 */
  function stripHtml(html) {
    var s = String(html == null ? '' : html);
    s = s.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|li|div|h[1-6]|tr)>/gi, '\n');
    s = s.replace(/<[^>]+>/g, ' ');
    s = s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(Number(d)); });
    return normalize(s);
  }

  function decodeEntities(s) {
    return String(s || '')
      .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  }

  /* --------------------------- A. JSON-LD --------------------------- */

  function findJobPosting(node, depth) {
    if (!node || typeof node !== 'object' || depth > 7) return null;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) {
        var hit = findJobPosting(node[i], depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    var t = node['@type'];
    var types = Array.isArray(t) ? t : [t];
    for (var k = 0; k < types.length; k++) {
      if (String(types[k] || '').toLowerCase() === 'jobposting') return node;
    }
    var keys = Object.keys(node);
    for (var j = 0; j < keys.length; j++) {
      var v = node[keys[j]];
      if (v && typeof v === 'object') {
        var found = findJobPosting(v, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  function orgName(v) {
    if (!v) return '';
    if (typeof v === 'string') return normalize(v);
    return normalize(v.name || v.legalName || '');
  }

  function salaryText(v) {
    if (!v) return '';
    if (typeof v === 'string' || typeof v === 'number') return normalize(v);
    var val = v.value || v;
    var cur = v.currency || '';
    var unit = v.unitText || (val && val.unitText) || '';
    var min = val && (val.minValue != null ? val.minValue : val.value);
    var max = val && val.maxValue;
    var parts = [];
    if (min != null) parts.push(String(min));
    if (max != null && max !== min) parts.push('–' + String(max));
    if (!parts.length) return '';
    var out = (cur ? cur + ' ' : '') + parts.join('');
    if (unit) out += ' / ' + String(unit).toLowerCase();
    return out;
  }

  function locationText(v) {
    if (!v) return '';
    if (typeof v === 'string') return normalize(v);
    var a = v.address || v;
    return normalize([a.addressLocality, a.addressRegion, a.addressCountry].filter(Boolean).join(', '));
  }

  function skillsFrom(v) {
    if (!v) return [];
    var arr = Array.isArray(v) ? v : [v];
    return arr.map(function (x) {
      return normalize(typeof x === 'string' ? x : (x && x.name) || '');
    }).filter(Boolean).slice(0, 20);
  }

  function readJsonLd() {
    var scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (var i = 0; i < scripts.length; i++) {
      var data;
      try { data = JSON.parse(scripts[i].textContent || ''); } catch (e) { continue; }
      var jp = findJobPosting(data, 0);
      if (!jp) continue;
      return {
        title: normalize(jp.title || ''),
        description: stripHtml(jp.description || jp.responsibilities || jp.qualifications || ''),
        company: orgName(jp.hiringOrganization),
        location: locationText(jp.jobLocation || jp.jobLocationType),
        budget: salaryText(jp.baseSalary),
        employmentType: normalize(jp.employmentType || ''),
        datePosted: normalize(jp.datePosted || ''),
        validThrough: normalize(jp.validThrough || ''),
        skills: skillsFrom(jp.skills || jp.occupationalCategory)
      };
    }
    return null;
  }

  /* ------------------------ B. 语义选择器 ------------------------ */

  /**
   * 按候选顺序取第一个满足最小长度的文本。
   * 返回 { text, selector }，并记录命中情况用于诊断（只记选择器，不记内容）。
   */
  function queryText(list, minLen, hits) {
    if (!Array.isArray(list)) return null;
    for (var i = 0; i < list.length; i++) {
      var sel = list[i];
      var nodes;
      try { nodes = document.querySelectorAll(sel); } catch (e) { continue; }
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        var raw = '';
        if (n.tagName === 'META') raw = n.getAttribute('content') || '';
        else if (n.tagName === 'TIME') raw = n.getAttribute('datetime') || n.textContent || '';
        else raw = n.innerText || n.textContent || '';
        var text = normalize(decodeEntities(raw));
        if (text.length >= (minLen || 1)) {
          if (hits) hits.push(sel);
          return { text: text, selector: sel };
        }
      }
    }
    return null;
  }

  function queryMany(list, limit, hits) {
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var nodes;
      try { nodes = document.querySelectorAll(list[i]); } catch (e) { continue; }
      for (var j = 0; j < nodes.length; j++) {
        var t = normalize(nodes[j].innerText || nodes[j].textContent || '');
        if (t && t.length < 60 && out.indexOf(t) === -1) out.push(t);
        if (out.length >= (limit || 12)) { if (hits) hits.push(list[i]); return out; }
      }
      if (out.length && hits) hits.push(list[i]);
    }
    return out;
  }

  /* ------------------------ C. 通用启发式 ------------------------ */

  /**
   * 在候选容器里挑「最像职位正文」的一块：
   * 打分 = 文本长度 − 链接文本占比惩罚 − 导航/页脚惩罚。
   * 这样即使站点全部类名改版，也能拿到可用正文。
   */
  function bestDescriptionBlock() {
    var candidates = [];
    var sels = [
      'article', 'main', '[role="main"]',
      '[class*="description"]', '[id*="description"]',
      '[class*="job-detail"]', '[id*="job-detail"]',
      '[class*="content"]', 'section'
    ];
    for (var i = 0; i < sels.length; i++) {
      var nodes;
      try { nodes = document.querySelectorAll(sels[i]); } catch (e) { continue; }
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (n.closest && n.closest('nav, footer, header, aside, script, style')) continue;
        candidates.push(n);
        if (candidates.length > 90) break;
      }
      if (candidates.length > 90) break;
    }
    var best = null;
    var bestScore = 0;
    for (var k = 0; k < candidates.length; k++) {
      var el = candidates[k];
      var text = normalize(el.innerText || el.textContent || '');
      if (text.length < MIN_DESC) continue;
      var linkChars = 0;
      var links = el.querySelectorAll ? el.querySelectorAll('a') : [];
      for (var m = 0; m < links.length; m++) linkChars += (links[m].innerText || '').length;
      var score = Math.min(text.length, 6000) - linkChars * 1.5;
      if (score > bestScore) { bestScore = score; best = text; }
    }
    return best || '';
  }

  /** 从正文里找预算/薪资片段（只读已经渲染在页面上的文本）。 */
  function findBudget(text) {
    if (!text) return '';
    var head = text.slice(0, 2500);
    var patterns = [
      /(?:US\$|\$|€|£|₹)\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\s?(?:-|–|to)\s?(?:US\$|\$|€|£|₹)?\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?/,
      /(?:US\$|\$|€|£|₹)\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\s?(?:\/\s?(?:hr|hour)|per\s?hour|an?\s?hour|hourly)/i,
      /(?:budget|salary|rate|pay|price|compensation)\s*[:\-]?\s*[^\n]{0,60}/i,
      /\b\d[\d,]*\s?[-–]\s?\d[\d,]*\s?(?:USD|EUR|GBP|\$)\b/i,
      /\bfixed[- ]price\b|\bhourly\b|\bper\s?hour\b/i
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = head.match(patterns[i]);
      if (m) return normalize(m[0]).slice(0, 90);
    }
    return '';
  }

  /* --------------------------- 主入口 --------------------------- */

  function extract() {
    var host = location.hostname || '';
    var adapter = NS.resolveAdapter ? NS.resolveAdapter(host) : null;
    var generic = NS.genericSelectors || {};
    var hits = [];
    var jsonld = readJsonLd();

    var fields = (adapter && adapter.fields) || generic;
    var merged = {
      title: (fields.title || []).concat(generic.title || []),
      description: (fields.description || []).concat(generic.description || []),
      budget: (fields.budget || []).concat(generic.budget || []),
      client: (fields.client || []).concat(generic.client || []),
      skills: (fields.skills || []).concat(generic.skills || [])
    };

    var titleHit = queryText(merged.title, 4, hits);
    var descHit = queryText(merged.description, MIN_DESC, hits);
    var budgetHit = queryText(merged.budget, 2, hits);
    var clientHit = queryText(merged.client, 2, hits);
    var skillHits = queryMany(merged.skills, 14, hits);

    var heuristic = descHit ? '' : bestDescriptionBlock();

    var title = (jsonld && jsonld.title) || (titleHit && titleHit.text) ||
      normalize(document.title || '').replace(/\s*[-|–]\s*[^-|–]{0,40}$/, '') || 'Untitled posting';
    var description = (jsonld && jsonld.description && jsonld.description.length > MIN_DESC
      ? jsonld.description
      : ((descHit && descHit.text) || heuristic || (jsonld && jsonld.description) || ''));
    description = normalize(description).slice(0, MAX_DESC);

    var budget = (jsonld && jsonld.budget) || (budgetHit && budgetHit.text) ||
      findBudget(description) || findBudget(normalize(document.body && document.body.innerText || '')) || '';
    var company = (jsonld && jsonld.company) || (clientHit && clientHit.text) || '';
    // 注意：变量名不能叫 location —— var 会提升到函数顶部并遮蔽全局 window.location，
    // 导致上面的 location.hostname / 下面的 location.href 全部读到 undefined。
    var jobLocation = (jsonld && jsonld.location) || '';
    var employmentType = (jsonld && jsonld.employmentType) || '';
    var datePosted = (jsonld && jsonld.datePosted) || '';
    var validThrough = (jsonld && jsonld.validThrough) || '';
    var skills = (jsonld && jsonld.skills && jsonld.skills.length) ? jsonld.skills : skillHits;

    var chars = description.length;
    var urlLooksLikeJob = adapter
      ? (adapter.urlHints || []).some(function (h) { return location.href.indexOf(h) !== -1; })
      : /(job|career|hiring|vacanc|gig|freelance|contract|brief)/i.test(location.pathname);

    var source = jsonld ? 'jsonld+dom' : (descHit ? 'dom' : (heuristic ? 'heuristic' : 'none'));
    var confidence = 'none';
    if (jsonld && chars > MIN_DESC) confidence = 'high';
    else if (chars > 600 && urlLooksLikeJob) confidence = 'high';
    else if (chars > MIN_DESC && (urlLooksLikeJob || descHit)) confidence = 'medium';
    else if (chars > 60) confidence = 'low';

    return {
      schema: 'jsai.job.v1',
      found: chars > 60,
      confidence: confidence,
      site: {
        id: adapter ? adapter.id : 'generic',
        label: adapter ? adapter.label : (host || 'This page')
      },
      url: location.href,
      host: host,
      capturedAt: new Date().toISOString(),
      source: source,
      title: title,
      company: company,
      location: jobLocation,
      budget: budget,
      employmentType: employmentType,
      datePosted: datePosted,
      validThrough: validThrough,
      skills: skills.slice(0, 20),
      description: description,
      descriptionChars: chars,
      // 诊断信息只含结构与计数，绝不含页面正文（合规要求）
      diagnostics: {
        jsonld: !!jsonld,
        selectorHits: hits.length,
        urlLooksLikeJob: urlLooksLikeJob,
        truncated: chars >= MAX_DESC
      }
    };
  }

  /** 手动粘贴时构造同构数据对象，让后续流程无需分支。 */
  function fromManualText(text, host) {
    var clean = normalize(text).slice(0, MAX_DESC);
    return {
      schema: 'jsai.job.v1',
      found: clean.length > 0,
      confidence: clean.length > MIN_DESC ? 'high' : 'low',
      site: { id: 'manual', label: 'Pasted text' },
      url: '',
      host: host || '',
      capturedAt: new Date().toISOString(),
      source: 'manual',
      title: clean.split('\n')[0].slice(0, 120) || 'Pasted job posting',
      company: '',
      location: '',
      budget: findBudget(clean),
      employmentType: '',
      datePosted: '',
      validThrough: '',
      skills: [],
      description: clean,
      descriptionChars: clean.length,
      diagnostics: { jsonld: false, selectorHits: 0, urlLooksLikeJob: false, truncated: clean.length >= MAX_DESC }
    };
  }

  NS.extract = extract;
  NS.fromManualText = fromManualText;
  NS.extractDiagnostics = function () {
    return NS.diagnoseSelectors ? NS.diagnoseSelectors() : { note: 'no adapter layer' };
  };
})(typeof window !== 'undefined' ? window : globalThis);
