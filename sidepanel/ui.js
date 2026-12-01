/**
 * JobShield AI — 渲染层
 *
 * 安全约定（重要）：职位正文、AI 输出都属于不可信文本。
 * 所有动态内容一律用 textContent / createElement 写入，绝不拼 innerHTML，
 * 避免扩展页里的 XSS。CSS 类名只从白名单常量里取。
 */
import { TONES, OUTPUT_LANGUAGES } from './constants.js';

export const $ = (id) => document.getElementById(id);

/* ─────────────────────────── 通用小工具 ─────────────────────────── */

export function show(el, visible) {
  if (!el) return;
  if (visible) el.removeAttribute('hidden');
  else el.setAttribute('hidden', '');
}

export function setLive(text, kind) {
  const dot = $('liveDot');
  const label = $('liveText');
  if (label) label.textContent = text;
  if (!dot) return;
  dot.classList.remove('is-busy', 'is-off');
  if (kind === 'busy') dot.classList.add('is-busy');
  else if (kind === 'off') dot.classList.add('is-off');
}

export function toast(message, kind, duration) {
  const region = $('toastRegion');
  if (!region) return;
  const node = document.createElement('div');
  node.className = 'toast ' + (kind || '');
  const dot = document.createElement('i');
  const text = document.createElement('span');
  text.textContent = String(message);
  node.appendChild(dot);
  node.appendChild(text);
  region.appendChild(node);
  const ms = duration || (kind === 'err' ? 6000 : 3600);
  // 每条 toast 各自持有定时器；共享定时器会导致旧 toast 永不消失
  window.setTimeout(() => {
    node.classList.add('is-out');
    window.setTimeout(() => node.remove(), 260);
  }, ms);
  // 最多保留 3 条，避免刷屏
  while (region.children.length > 3) region.removeChild(region.firstChild);
}

export function animateNumber(el, to, ms) {
  if (!el) return;
  const duration = ms || 900;
  const start = performance.now();
  const from = 0;
  function step(now) {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(from + (to - from) * eased));
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/** 剪贴板：优先 async API，失败回退到临时 textarea。 */
export async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* 继续回退 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}

/* ─────────────────────────── 来源卡片 ─────────────────────────── */

function setText(id, value, fallback) {
  const el = $(id);
  if (el) el.textContent = value ? String(value) : (fallback || '—');
}

export function renderSource(job) {
  const has = !!(job && job.found);

  const site = $('siteBadge');
  if (site) site.textContent = has ? (job.site && job.site.label ? job.site.label : 'This page') : '—';

  const conf = $('confidenceBadge');
  if (conf) {
    conf.className = 'badge';
    if (has) {
      const c = job.confidence || 'low';
      conf.textContent = c + ' confidence';
      conf.classList.add(c === 'high' ? 'is-high' : c === 'medium' ? 'is-medium' : 'is-low');
    } else {
      conf.textContent = 'no posting found';
    }
  }

  setText('sourceTag', has ? (job.source || 'dom') : '—');
  setText('sourceLabel', has ? (job.host || job.site?.label || 'page') : 'Nothing extracted yet');

  const title = $('jobTitle');
  if (title) title.textContent = has ? (job.title || 'Untitled posting') : 'No job posting detected yet';
  const company = $('companyLine');
  if (company) {
    company.textContent = has
      ? [job.company || 'Client not listed', job.location].filter(Boolean).join(' · ')
      : 'Open a job page, then hit Rescan — or paste the text manually.';
  }

  setText('budgetLine', has ? job.budget : '', '—');
  setText('locationLine', has ? job.location : '', '—');
  setText('typeLine', has ? job.employmentType : '', '—');
  setText('charsLine', has ? (job.descriptionChars || 0).toLocaleString() + ' chars' : '', '—');

  const row = $('skillsRow');
  if (row) {
    row.replaceChildren();
    if (has && Array.isArray(job.skills) && job.skills.length) {
      job.skills.slice(0, 12).forEach((s) => {
        const chip = document.createElement('span');
        chip.className = 'skill-chip';
        chip.textContent = s;
        row.appendChild(chip);
      });
      row.removeAttribute('hidden');
    } else {
      row.setAttribute('hidden', '');
    }
  }

  const preview = $('rawPreview');
  if (preview) preview.textContent = has ? (job.description || '(no text captured)') : '';
}

/* ─────────────────────────── 分析结果 ─────────────────────────── */

function scoreKind(score) {
  return score >= 75 ? 'good' : score >= 45 ? 'warn' : 'bad';
}

function buildFlagList(listEl, items, kind) {
  if (!listEl) return;
  listEl.replaceChildren();
  if (!items || !items.length) {
    const p = document.createElement('li');
    p.className = 'flag-none';
    p.textContent = kind === 'red' ? 'No concrete red flags found in the visible text.' : 'No clear positives to highlight.';
    listEl.appendChild(p);
    return;
  }
  items.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'flag-item ' + kind;
    const dot = document.createElement('i');
    dot.className = 'dot';
    const box = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = item.title || '';
    box.appendChild(strong);
    if (item.detail) {
      const span = document.createElement('span');
      span.textContent = item.detail;
      box.appendChild(span);
    }
    li.appendChild(dot);
    li.appendChild(box);
    listEl.appendChild(li);
  });
}

/** ATS 匹配：分数条 + 最多 5 个缺失关键词；没有 profile 时给出明确提示。 */
export function renderProfileMatch(pm) {
  const block = $('matchBlock');
  if (!block) return;
  show(block, true);
  const has = !!(pm && pm.hasProfile);
  const score = has ? Math.max(0, Math.min(100, Math.round(Number(pm.score) || 0))) : 0;
  setText('matchScore', score + '%', '0%');
  const label = $('matchScore');
  if (label) label.style.color = score >= 75 ? 'var(--good)' : score >= 45 ? 'var(--warn)' : 'var(--bad)';
  const fill = $('matchFill');
  if (fill) {
    fill.style.width = '0%';
    requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = score + '%'; }));
  }
  const missing = has && Array.isArray(pm.missingKeywords) ? pm.missingKeywords.slice(0, 5) : [];
  show($('matchMissing'), missing.length > 0);
  show($('matchEmpty'), !has);
  const chips = $('matchChips');
  if (chips) {
    chips.replaceChildren();
    missing.forEach((k) => {
      const chip = document.createElement('span');
      chip.className = 'match-chip';
      chip.textContent = String(k);
      chips.appendChild(chip);
    });
  }
}

export function renderAnalysis(analysis, metaText) {
  if (!analysis) return;
  const score = analysis.trustScore;
  const kind = scoreKind(score);

  const ring = $('scoreRing');
  if (ring) {
    ring.style.setProperty('--ring-color', kind === 'good' ? 'var(--good)' : kind === 'warn' ? 'var(--warn)' : 'var(--bad)');
    ring.style.setProperty('--score', '0');
  }
  animateNumber($('scoreNumber'), score, 950);
  if (ring) {
    const start = performance.now();
    const dur = 1000;
    function tick(now) {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      ring.style.setProperty('--score', String(Math.round(score * eased)));
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  const fill = $('scoreBarFill');
  if (fill) {
    fill.style.width = '0%';
    requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = score + '%'; }));
  }

  const verdict = $('verdictPill');
  if (verdict) {
    verdict.textContent = analysis.verdict || 'Assessed';
    verdict.className = 'verdict-pill is-' + kind;
  }
  setText('summaryText', analysis.summary, '—');
  setText('resultMeta', metaText, '—');
  renderProfileMatch(analysis.profileMatch);

  const labels = {
    scam: 'Scam signals', ghostJob: 'Ghost job',
    vagueRequirements: 'Vague scope', clientRedFlags: 'Client risk'
  };
  const signals = $('signalList');
  if (signals) {
    Array.prototype.forEach.call(signals.querySelectorAll('.signal'), (row) => {
      const key = row.getAttribute('data-signal');
      const val = analysis.signals && typeof analysis.signals[key] === 'number' ? analysis.signals[key] : 0;
      const bar = row.querySelector('.signal-track i');
      const num = row.querySelector('.signal-num');
      if (bar) requestAnimationFrame(() => { bar.style.width = Math.max(0, Math.min(100, val)) + '%'; });
      if (num) num.textContent = String(val);
      const name = row.querySelector('.signal-name');
      if (name) name.textContent = labels[key] || key;
    });
  }

  buildFlagList($('redFlagsList'), analysis.redFlags, 'red');
  buildFlagList($('greenFlagsList'), analysis.greenFlags, 'green');
  const redCount = $('redCount');
  const greenCount = $('greenCount');
  if (redCount) redCount.textContent = String((analysis.redFlags || []).length);
  if (greenCount) greenCount.textContent = String((analysis.greenFlags || []).length);

  const recBox = $('recommendationBox');
  if (recBox) {
    const hasRec = !!analysis.recommendation;
    show(recBox, hasRec);
    if (hasRec) setText('recommendationText', analysis.recommendation, '');
  }
  show($('resultSection'), true);
}

/* ─────────────────────────── 提案 ─────────────────────────── */

export function renderProposal(text, hasProfile) {
  const body = $('proposalText');
  if (body) body.textContent = String(text || '');
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  setText('wordCount', words + ' words · ' + (text || '').length + ' chars', '—');
  show($('proposalSection'), true);
  show($('profileHint'), !hasProfile);
}

/* ─────────────────────────── 其它 UI 状态 ─────────────────────────── */

export function setTone(tone) {
  const group = $('toneGroup');
  if (!group) return;
  Array.prototype.forEach.call(group.querySelectorAll('.seg'), (btn) => {
    const active = btn.getAttribute('data-tone') === tone;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

export function toneLabel(tone) {
  const t = TONES.find((x) => x.id === tone);
  return t ? t.label : 'Professional';
}

/** 输出语言下拉：选项来自共享常量，DOM 写入只用 createElement/textContent。 */
export function fillOutputLanguages(current) {
  const sel = $('languageSelect');
  if (!sel) return;
  sel.replaceChildren();
  OUTPUT_LANGUAGES.forEach((lang) => {
    const opt = document.createElement('option');
    opt.value = lang.id;
    opt.textContent = lang.label;
    sel.appendChild(opt);
  });
  sel.value = OUTPUT_LANGUAGES.some((l) => l.id === current) ? current : 'auto';
}

export function setOutputLanguage(id) {
  const sel = $('languageSelect');
  if (sel) sel.value = OUTPUT_LANGUAGES.some((l) => l.id === id) ? id : 'auto';
}

export function outputLanguageLabel(id) {
  const lang = OUTPUT_LANGUAGES.find((x) => x.id === id);
  return lang ? lang.label : 'Auto (Match Job)';
}

export function setBusy(which, busy, statusText) {
  const skeleton = which === 'analyze' ? $('analyzeSkeleton') : $('proposalSkeleton');
  const status = which === 'analyze' ? $('analyzeStatus') : $('proposalStatus');
  const analyzeBtn = $('analyzeBtn');
  const proposalBtn = $('proposalBtn');
  show(skeleton, busy);
  if (status && statusText) status.textContent = statusText;
  if (analyzeBtn) analyzeBtn.disabled = busy;
  if (proposalBtn) proposalBtn.disabled = busy;
  if (busy) setLive('Working', 'busy');
  else setLive('Ready', 'ok');
}

export function setKeyHint(hasKey, hasJob) {
  const hint = $('keyHint');
  if (!hint) return;
  if (!hasKey) {
    hint.textContent = 'Add an API key for your provider in Settings to begin.';
    hint.style.color = 'var(--warn)';
  } else if (!hasJob) {
    hint.textContent = 'Open a job page and hit Rescan, or paste the posting text manually.';
    hint.style.color = 'var(--dim)';
  } else {
    hint.textContent = 'Ready. Hit Analyze to score this posting.';
    hint.style.color = 'var(--good)';
  }
  show($('emptyState'), true);
}

export function hideEmpty() { show($('emptyState'), false); }

export function openDrawer() {
  show($('drawerBackdrop'), true);
  show($('drawer'), true);
  const input = $('apiKeyInput');
  if (input) window.setTimeout(() => input.focus(), 120);
}
export function closeDrawer() {
  show($('drawerBackdrop'), false);
  show($('drawer'), false);
}
