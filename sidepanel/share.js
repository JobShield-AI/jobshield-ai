/**
 * JobShield AI — 可分享的红旗报告卡（HTML5 Canvas）
 *
 * 产品目标：让用户把「这个职位有风险」的advisory 卡片发到 LinkedIn / X / Reddit，
 * 带来自然传播。合规边界：
 *   - 卡片只含公开职位信息与模型给出的红旗，绝不写入用户 bio / skills / API Key。
 *   - 所有文本先过 sanitizeShareText()，遮掉邮箱、电话号码和链接。
 *   - 固定水印 “Protected by JobShield AI”，不提供关闭开关。
 *   - 不联网、不自动发布；下载/复制都由用户点击触发，文件只落本机。
 */
export const WATERMARK = 'Protected by JobShield AI';

/** 去掉个人身份信息与链接；用于画布绘制和纯文本复制两条路径。 */
export function sanitizeShareText(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email hidden]');
  s = s.replace(/(?:\+?\d[\d\s().-]{6,}\d)/g, '[number hidden]');
  s = s.replace(/https?:\/\/\S+/gi, '[link hidden]');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function scoreOf(analysis) {
  const n = Number(analysis && analysis.trustScore);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
}

function toneOf(score) {
  return score >= 75 ? 'good' : score >= 45 ? 'warn' : 'bad';
}

/** 纯文本版本：复制后可直接贴到帖子正文。 */
export function buildShareText({ job, analysis } = {}) {
  const j = job || {};
  const a = analysis || {};
  const score = scoreOf(a);
  const flags = (a.redFlags || []).slice(0, 4);
  const lines = [
    '🛡️ Job risk report — JobShield AI',
    '',
    'Job: ' + sanitizeShareText(j.title || 'Untitled posting'),
    'Platform: ' + sanitizeShareText((j.site && j.site.label) || j.host || 'Unknown'),
    'Trust Score: ' + score + '% — ' + sanitizeShareText(a.verdict || 'Advisory only'),
    ''
  ];
  if (a.profileMatch && a.profileMatch.hasProfile) {
    lines.push('Profile match: ' + Number(a.profileMatch.score || 0) + '%');
  }
  lines.push('Red flags:');
  if (flags.length) {
    flags.forEach((f, i) => {
      const title = sanitizeShareText(f.title || '');
      const detail = sanitizeShareText(f.detail || '');
      lines.push((i + 1) + '. ' + title + (detail ? ' — ' + detail : ''));
    });
  } else {
    lines.push('• No concrete red flags in the visible text.');
  }
  lines.push('');
  lines.push('Advisory only — based on text visible on the page, not a guarantee.');
  lines.push(WATERMARK);
  return lines.join('\n');
}

/* ─────────────────────── Canvas rendering ─────────────────────── */

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 按像素宽度折行，超出 maxLines 用省略号，避免不可信文本溢出卡片。 */
function wrapText(ctx, text, maxWidth, maxLines) {
  const words = sanitizeShareText(text).split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const candidate = line ? line + ' ' + words[i] : words[i];
    if (ctx.measureText(candidate).width <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = words[i];
      if (lines.length === maxLines - 1) break;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (ctx.measureText(last + '…').width > maxWidth && last.length > 1) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = last + '…';
  }
  return lines;
}

function drawShield(ctx, x, y, size, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 48, size / 48);
  ctx.beginPath();
  ctx.moveTo(24, 2);
  ctx.lineTo(43, 9);
  ctx.lineTo(43, 23);
  ctx.quadraticCurveTo(43, 38, 24, 46);
  ctx.quadraticCurveTo(5, 38, 5, 23);
  ctx.lineTo(5, 9);
  ctx.closePath();
  ctx.lineWidth = 3;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(15, 24);
  ctx.lineTo(22, 31);
  ctx.lineTo(34, 17);
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

/** 把分析结果画进 canvas；返回 false 表示环境不支持 canvas。 */
export function drawShareCard(canvas, { job, analysis } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  const W = 1080;
  const H = 1350;
  canvas.width = W;
  canvas.height = H;
  const j = job || {};
  const a = analysis || {};
  const score = scoreOf(a);
  const tone = toneOf(score);
  const color = tone === 'good' ? '#3ddc97' : tone === 'warn' ? '#f5b942' : '#fb7185';
  const PAD = 72;
  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';

  // 背景 + 光晕
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#070b13');
  bg.addColorStop(1, '#0b1120');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(120, 40, 10, 120, 40, 520);
  glow.addColorStop(0, tone === 'good' ? 'rgba(61,220,151,.16)' : 'rgba(251,113,133,.14)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Header
  drawShield(ctx, PAD, 70, 44, '#5eead4');
  ctx.fillStyle = '#eef3ff';
  ctx.font = '600 30px ' + FONT;
  ctx.fillText('JobShield AI', PAD + 62, 100);
  ctx.fillStyle = '#6d80a2';
  ctx.font = '500 20px ' + FONT;
  ctx.fillText('JOB RISK REPORT', PAD + 62, 128);
  ctx.strokeStyle = 'rgba(150,178,224,.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD, 158);
  ctx.lineTo(W - PAD, 158);
  ctx.stroke();

  // Score block
  ctx.fillStyle = '#6d80a2';
  ctx.font = '600 18px ' + FONT;
  ctx.fillText('TRUST SCORE', PAD, 214);
  ctx.fillStyle = color;
  ctx.font = '700 132px ' + FONT;
  ctx.fillText(score + '%', PAD - 4, 344);
  const verdictLines = wrapText(ctx, a.verdict || 'Advisory assessment', W - PAD * 2 - 250, 2);
  ctx.font = '600 28px ' + FONT;
  ctx.fillStyle = '#eef3ff';
  verdictLines.forEach((ln, i) => ctx.fillText(ln, PAD + 250, 292 + i * 36));

  // Job title panel
  roundRect(ctx, PAD, 390, W - PAD * 2, 132, 20);
  ctx.fillStyle = 'rgba(255,255,255,.045)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,178,224,.18)';
  ctx.stroke();
  ctx.font = '600 30px ' + FONT;
  ctx.fillStyle = '#eef3ff';
  const titleLines = wrapText(ctx, j.title || 'Untitled posting', W - PAD * 2 - 44, 2);
  titleLines.forEach((ln, i) => ctx.fillText(ln, PAD + 22, 438 + i * 40));
  ctx.font = '500 19px ' + FONT;
  ctx.fillStyle = '#9aabc9';
  ctx.fillText(sanitizeShareText((j.site && j.site.label) || j.host || 'Unknown platform'), PAD + 22, 500);

  // Risk meters
  const meters = [
    ['Scam signals', a.signals && a.signals.scam],
    ['Ghost job', a.signals && a.signals.ghostJob],
    ['Vague scope', a.signals && a.signals.vagueRequirements],
    ['Client risk', a.signals && a.signals.clientRedFlags]
  ];
  ctx.font = '500 19px ' + FONT;
  meters.forEach((m, i) => {
    const y = 576 + i * 48;
    ctx.fillStyle = '#9aabc9';
    ctx.fillText(m[0], PAD, y);
    const bx = PAD + 250;
    const bw = W - PAD * 2 - 320;
    roundRect(ctx, bx, y - 17, bw, 10, 5);
    ctx.fillStyle = 'rgba(255,255,255,.08)';
    ctx.fill();
    const val = Math.max(0, Math.min(100, Number(m[1]) || 0));
    if (val > 0) {
      roundRect(ctx, bx, y - 17, Math.max(12, (bw * val) / 100), 10, 5);
      ctx.fillStyle = '#fb7185';
      ctx.fill();
    }
    ctx.fillStyle = '#6d80a2';
    ctx.font = '500 18px ' + FONT;
    ctx.fillText(String(val), W - PAD - 44, y);
    ctx.font = '500 19px ' + FONT;
  });

  // Profile match chip (optional)
  let flagY = 800;
  if (a.profileMatch && a.profileMatch.hasProfile) {
    const match = Math.max(0, Math.min(100, Number(a.profileMatch.score) || 0));
    roundRect(ctx, PAD, 774, 300, 46, 23);
    ctx.fillStyle = 'rgba(94,234,212,.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(94,234,212,.3)';
    ctx.stroke();
    ctx.fillStyle = '#5eead4';
    ctx.font = '600 19px ' + FONT;
    ctx.fillText('Profile match  ' + match + '%', PAD + 20, 804);
    flagY = 846;
  }

  // Red flags
  ctx.fillStyle = '#ff9aa8';
  ctx.font = '600 24px ' + FONT;
  ctx.fillText('RED FLAGS', PAD, flagY);
  const flags = (a.redFlags || []).slice(0, 4);
  ctx.font = '500 19px ' + FONT;
  if (!flags.length) {
    ctx.fillStyle = '#9aabc9';
    ctx.fillText('No concrete red flags in the visible text.', PAD, flagY + 40);
  } else {
    flags.forEach((f, i) => {
      const y = flagY + 40 + i * 88;
      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.arc(PAD + 6, y - 6, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '600 20px ' + FONT;
      ctx.fillStyle = '#eef3ff';
      const t = wrapText(ctx, f.title || '', W - PAD * 2 - 30, 1)[0] || '';
      ctx.fillText(t, PAD + 24, y);
      const d = wrapText(ctx, f.detail || '', W - PAD * 2 - 30, 2);
      ctx.font = '400 17px ' + FONT;
      ctx.fillStyle = '#9aabc9';
      d.forEach((ln, k) => ctx.fillText(ln, PAD + 24, y + 26 + k * 24));
    });
  }

  // Footer / watermark
  ctx.strokeStyle = 'rgba(150,178,224,.16)';
  ctx.beginPath();
  ctx.moveTo(PAD, 1252);
  ctx.lineTo(W - PAD, 1252);
  ctx.stroke();
  ctx.fillStyle = '#5eead4';
  ctx.font = '600 20px ' + FONT;
  ctx.fillText(WATERMARK, PAD, 1294);
  ctx.fillStyle = '#4c5c78';
  ctx.font = '400 16px ' + FONT;
  ctx.fillText('Advisory only · based on text visible in your browser', PAD, 1322);
  return true;
}

/** 触发 PNG 下载（由用户点击调用；不请求 downloads 权限）。 */
export function downloadCanvas(canvas, filename) {
  if (!canvas || typeof canvas.toBlob !== 'function') return false;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'jobshield-report.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, 'image/png');
  return true;
}

/** 复制图片到剪贴板；不支持时返回 false，调用方回退到复制纯文本。 */
export async function copyCanvasToClipboard(canvas) {
  if (!canvas || typeof canvas.toBlob !== 'function') return false;
  if (typeof navigator === 'undefined' || !navigator.clipboard || typeof ClipboardItem === 'undefined') return false;
  try {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch (e) { return false; }
}

export function safeFilename(title) {
  return 'jobshield-report-' + String(title || 'job')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .toLowerCase() + '.png';
}
