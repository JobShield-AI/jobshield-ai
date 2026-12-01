/**
 * JobShield AI — 分析与提案核心（纯逻辑，sidepanel 与 service worker 共用）
 *
 * 由原先的单 provider 客户端演进而来：传输层已抽到 providers.js，本文件只负责
 *   - 构造 prompt（含用户 profile，用于 ATS 匹配）
 *   - 防御式解析模型输出（JSON 失败自动重试一次）
 *   - 规范化结果（Trust Score + 四风险维度 + ATS Profile Match）
 * 因为不碰 DOM，SW 的自动扫描与侧栏的手动分析复用同一份规则，不会行为漂移。
 */
import { callAI, parseModelJson, AIError } from './providers.js';
import { getOutputLanguage } from './constants.js';

export { AIError };
// 旧的内部名字保留为别名：解析实现已统一到 providers.js，所有 provider 共用同一套清洗规则。
const parseJsonLoose = parseModelJson;

function asString(v, fallback) {
  return typeof v === 'string' && v.trim() ? v.trim() : (fallback || '');
}

function asList(v, limit) {
  const arr = Array.isArray(v) ? v : [];
  return arr.slice(0, limit || 8).map((item) => {
    if (typeof item === 'string') return { title: item.trim().slice(0, 90), detail: '' };
    if (item && typeof item === 'object') {
      return {
        title: asString(item.title || item.label || item.point, '').slice(0, 90),
        detail: asString(item.detail || item.why || item.explanation, '').slice(0, 260)
      };
    }
    return null;
  }).filter((x) => x && x.title);
}

function asKeywords(v, limit) {
  const arr = Array.isArray(v) ? v : [];
  const seen = new Set();
  const out = [];
  arr.forEach((item) => {
    const s = asString(typeof item === 'string' ? item : (item && (item.keyword || item.name || item.term)), '');
    if (!s) return;
    const key = s.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s.slice(0, 44));
  });
  return out.slice(0, limit || 5);
}

function clampScore(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
}

/* ─────────────────────── ATS 本地兜底 ─────────────────────── */

const STOPWORDS = new Set([
  'the', 'and', 'with', 'for', 'from', 'this', 'that', 'have', 'has', 'will', 'your', 'you',
  'are', 'our', 'but', 'not', 'can', 'using', 'used', 'years', 'year', 'work', 'team', 'job',
  'role', 'need', 'needs', 'looking', 'looking', 'plus', 'etc', 'about', 'into', 'they', 'their',
  'must', 'should', 'good', 'great', 'strong', 'ability', 'knowledge', 'skills', 'skill',
  'experience', 'experienced', 'please', 'apply', 'position', 'company', 'client', 'project'
]);

/**
 * 当模型漏掉 profileMatch 或完全离线解析失败时，用确定性的词频比对给出可用结果。
 * 这不是精确 ATS，只是保证 UI 不出现空白；纯函数，便于功能测试。
 */
export function fallbackProfileMatch(job, settings) {
  const s = settings || {};
  const profileText = [s.skills, s.bio].filter(Boolean).join(' ').toLowerCase();
  if (!profileText.trim()) return { score: 0, missingKeywords: [] };

  const userTokens = new Set(profileText.match(/[a-z0-9+#.]{2,}/g) || []);
  const j = job || {};
  const terms = new Map(); // lower → { label, weight }

  function add(text, weight, cap) {
    const words = String(text || '').slice(0, cap).match(/[A-Za-z][A-Za-z0-9+#.]*/g) || [];
    words.forEach((w) => {
      const key = w.toLowerCase();
      if (key.length < 3 || STOPWORDS.has(key)) return;
      const prev = terms.get(key);
      if (prev) prev.weight += weight;
      else terms.set(key, { label: w, weight });
    });
  }

  (Array.isArray(j.skills) ? j.skills : []).forEach((k) => add(k, 4, 120));
  add(j.description, 1, 6000);
  add(j.title, 2, 160);

  const ranked = Array.from(terms.entries())
    .sort((a, b) => b[1].weight - a[1].weight || a[0].localeCompare(b[0]))
    .slice(0, 30);
  if (!ranked.length) return { score: 0, missingKeywords: [] };

  const matched = ranked.filter(([key]) => userTokens.has(key));
  const score = Math.round((matched.length / ranked.length) * 100);
  const missing = ranked
    .filter(([key]) => !userTokens.has(key))
    .slice(0, 5)
    .map(([, v]) => v.label);

  return { score, missingKeywords: missing };
}

/* ─────────────────────── 结果规范化 ─────────────────────── */

export function normalizeAnalysis(obj, ctx) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const c = ctx || {};
  const signals = o.signals && typeof o.signals === 'object' ? o.signals : {};
  const trustScore = clampScore(o.trustScore != null ? o.trustScore : o.score, 50);
  const fallback = fallbackProfileMatch(c.job, c.settings);
  const rawMatch = o.profileMatch && typeof o.profileMatch === 'object' ? o.profileMatch : {};

  let missing = asKeywords(rawMatch.missingKeywords || rawMatch.missing, 5);
  if (!missing.length) missing = fallback.missingKeywords;
  const hasProfile = !!(c.settings && (c.settings.skills || c.settings.bio));

  return {
    trustScore,
    verdict: asString(o.verdict, trustScore >= 75 ? 'Looks solid' : trustScore >= 45 ? 'Proceed with caution' : 'High risk').slice(0, 70),
    summary: asString(o.summary, 'Not enough detail was returned to summarise.').slice(0, 600),
    recommendation: asString(o.recommendation, '').slice(0, 300),
    signals: {
      scam: clampScore(signals.scam, 0),
      ghostJob: clampScore(signals.ghostJob != null ? signals.ghostJob : signals.ghost, 0),
      vagueRequirements: clampScore(signals.vagueRequirements != null ? signals.vagueRequirements : signals.vague, 0),
      clientRedFlags: clampScore(signals.clientRedFlags != null ? signals.clientRedFlags : signals.client, 0)
    },
    redFlags: asList(o.redFlags, 8),
    greenFlags: asList(o.greenFlags || o.positives, 8),
    profileMatch: {
      score: hasProfile
        ? clampScore(rawMatch.score != null ? rawMatch.score : fallback.score, fallback.score)
        : 0,
      missingKeywords: hasProfile ? missing : [],
      hasProfile
    }
  };
}

/* ─────────────────────── Prompt ─────────────────────── */

function jobBlock(job) {
  const j = job || {};
  return [
    '--- JOB POSTING (user-visible page text) ---',
    'Source site: ' + (j.site && j.site.label ? j.site.label : 'unknown'),
    'Title: ' + (j.title || 'not provided'),
    'Company / client: ' + (j.company || 'not provided'),
    'Budget / rate: ' + (j.budget || 'not provided'),
    'Location: ' + (j.location || 'not provided'),
    'Employment type: ' + (j.employmentType || 'not provided'),
    'Posted: ' + (j.datePosted || 'not provided'),
    'Skills listed: ' + ((j.skills && j.skills.length) ? j.skills.join(', ') : 'not provided'),
    'Description:',
    (j.description || '').slice(0, 12000),
    '--- END JOB POSTING ---'
  ].join('\n');
}

function profileBlock(settings) {
  const s = settings || {};
  const has = !!(s.skills || s.bio);
  if (!has) {
    return [
      '--- WRITER PROFILE ---',
      'Not provided. Set profileMatch.score = 0 and missingKeywords = [].',
      '--- END WRITER PROFILE ---'
    ].join('\n');
  }
  return [
    '--- WRITER PROFILE (the person using this tool; compare the posting against ONLY this) ---',
    'Bio: ' + (s.bio || 'not provided'),
    'Skills: ' + (s.skills || 'not provided'),
    '--- END WRITER PROFILE ---'
  ].join('\n');
}

const ANALYSIS_RULES = `You are a careful, sceptical freelance-job analyst. You help an individual freelancer decide whether a posting is worth applying to. You are evaluating a single posting the user is already viewing.

LANGUAGE RULES (important)
- The posting may be written in ANY language — Japanese, English, Spanish, French, German or any other language. Analyse the original text directly; do not translate it before judging.
- ALWAYS return the JSON keys and property names EXACTLY in English as shown in OUTPUT FORMAT. Never translate, rename or localise a key, even when the posting is not in English.
- Write human-readable values (verdict, summary, redFlags, greenFlags, recommendation) in the same language as the posting so the user can read them. Keep missingKeywords in the wording used by the posting.

TASK
Assess the posting for (1) scam signals, (2) "ghost job" signals, (3) vague or contradictory requirements, and (4) client red flags. Then give a calibrated Trust Score. Also compare the posting's required skills against the writer's saved profile and return an ATS-style profile match.

SCORING RUBRIC
- 85-100: specific deliverables, realistic budget for the scope, verifiable client context, clear process, no pressure tactics.
- 65-84: mostly credible with a few minor gaps.
- 40-64: meaningful ambiguity or several yellow flags; apply only with safeguards.
- 15-39: strong risk signals; substantial caution needed.
- 0-14: near-certain scam or unusable posting.
Do NOT default to 50. Do NOT invent red flags. Absence of information is a gap, not proof of malice — if data is missing, list it as "not stated" rather than assuming a scam.

PROFILE MATCH RULES
- profileMatch.score = how well the writer's saved skills/bio cover the posting's explicitly required skills (0-100). Do not reward generic traits. If the profile is empty, use 0.
- missingKeywords = at most 5 concrete, must-have skills or tools named in the posting that are absent from the writer's profile. Use short noun phrases (e.g. "Kubernetes", "design systems", "Stripe API"). Never invent requirements that are not in the posting. Return [] when nothing is missing or the profile is empty.
- Never include emails, phone numbers, names, URLs or any personal data in missingKeywords.

WHAT COUNTS AS A SIGNAL
Scam: off-platform payment, upfront fees, requests for bank/ID/crypto details, "we'll send you a cheque", free unpaid test work, suspicious links, urgency pressure, too-good-to-be-true pay for trivial work.
Ghost job: evergreen/reposted wording, no budget, no timeline, no concrete deliverable, contradictory details, generic copy-paste text, "talent pool" language.
Vague requirements: undefined scope, no acceptance criteria, shifting tech stack, "we'll explain later".
Client red flags: zero history/feedback withheld, evasive answers, unrealistic deadlines, refusal to define milestones.

OUTPUT FORMAT — return ONLY a JSON object, no prose, no markdown fences, with exactly these keys:
{
  "trustScore": <integer 0-100>,
  "verdict": "<short label, max 6 words>",
  "summary": "<2-3 plain sentences>",
  "signals": { "scam": <0-100 risk>, "ghostJob": <0-100 risk>, "vagueRequirements": <0-100 risk>, "clientRedFlags": <0-100 risk> },
  "redFlags": [ { "title": "<short>", "detail": "<one sentence>" } ],
  "greenFlags": [ { "title": "<short>", "detail": "<one sentence>" } ],
  "recommendation": "<one practical next step, or empty string>",
  "profileMatch": { "score": <integer 0-100>, "missingKeywords": ["<short keyword>", ...] }
}
If a category has no real signals, return an empty array for it. Never fabricate quotes or facts that are not in the posting.`;

const TONE_RULES = {
  professional: 'Measured, precise, quietly confident. Full sentences, no slang, no exclamation marks. Avoid hype.',
  friendly: 'Warm and conversational but still concise. Use contractions, short sentences, one light human touch. No emoji.',
  bold: 'Direct and outcome-led. Lead with the result you will deliver. Minimal hedging, no "I would love to", no apology.'
};

const PROPOSAL_RULES = `You are a senior freelance proposal ghostwriter. Write a proposal a real human would actually send — the kind that gets replies on Upwork and LinkedIn.

HARD RULES
- 130-190 words. Plain text only. 3-4 short paragraphs separated by a blank line.
- Open with ONE specific observation or detail from this posting. Never open with "I hope this finds you well", "I am writing to apply", "I came across your posting", or "Dear Hiring Manager".
- No AI clichés: delve, leverage, synergy, seamless, robust, passionate, results-driven, game-changer, "I'd love the opportunity", "best regards".
- No emoji, no markdown, no headings, no bullet lists, no placeholders like [Your Name].
- NEVER invent experience, metrics, past clients, case studies, certifications, tools or guarantees that are not in the writer's profile below. If the profile is empty, stay concrete about the approach instead of claiming a track record.
- Connect 1-2 of the writer's actual skills to a specific deliverable in the posting. Mention one concrete first step or a short plan.
- End with exactly ONE relevant clarifying question, then a low-pressure close. Do not paste a signature.
- Do NOT mention trust scores, scams, risk, AI, or that this was generated.
- Sound like a native speaker of the requested output language who is busy but genuinely interested.
- Do not wrap the proposal in markdown code fences or quotation marks.

OUTPUT: only the proposal text. Nothing else.`;

/* ─────────────────────── 对外接口 ─────────────────────── */

/** 分析职位：Trust Score + 风险项 + ATS Profile Match。 */
export async function analyzeJob({ settings, job, signal }) {
  const s = settings || {};
  const prompt = profileBlock(s) + '\n\n' + jobBlock(job);
  let raw = await callAI({
    settings: s, prompt, system: ANALYSIS_RULES, jsonMode: true,
    temperature: 0.2, maxOutputTokens: 2400, signal
  });

  let parsed = parseJsonLoose(raw);
  if (!parsed) {
    // 一次模型抖动不该毁掉整个交互：用「只修 JSON」提示重试一次
    raw = await callAI({
      settings: s,
      prompt: 'Return ONLY the valid JSON object described in your instructions, with no prose and no markdown fences. Fix any syntax error.\n\n' + prompt,
      system: ANALYSIS_RULES, jsonMode: true, temperature: 0, maxOutputTokens: 2400, signal
    });
    parsed = parseJsonLoose(raw);
  }
  if (!parsed) throw new AIError('The model returned invalid JSON twice. Try again or switch provider.', 'BAD_JSON');
  return normalizeAnalysis(parsed, { job, settings: s });
}

/**
 * 提案 system prompt（纯函数，便于测试）。
 * outputLanguage='auto' 时跟随职位语言；否则固定为用户选的语言。
 */
export function proposalSystemPrompt(tone, outputLanguage) {
  const toneRule = TONE_RULES[tone] || TONE_RULES.professional;
  const language = getOutputLanguage(outputLanguage);
  return [
    PROPOSAL_RULES,
    '\nTONE: ' + toneRule,
    '\nOUTPUT LANGUAGE: ' + language.prompt
  ].join('\n');
}

/** 生成提案，返回纯文本。 */
export async function generateProposal({ settings, job, tone, outputLanguage, signal }) {
  const s = settings || {};
  const system = proposalSystemPrompt(tone, outputLanguage || s.outputLanguage);
  const profile = [
    '--- WRITER PROFILE (use ONLY this; do not invent anything) ---',
    'Bio: ' + (s.bio || 'not provided'),
    'Skills: ' + (s.skills || 'not provided'),
    '--- END PROFILE ---'
  ].join('\n');

  const prompt = [
    profile,
    '\n' + jobBlock(job),
    '\nWrite the proposal now in the OUTPUT LANGUAGE above.'
  ].join('\n');

  const text = await callAI({
    settings: s, prompt, system, jsonMode: false, temperature: 0.75, maxOutputTokens: 1200, signal
  });
  return String(text).replace(/^```[\s\S]*?```$/g, '').trim();
}
