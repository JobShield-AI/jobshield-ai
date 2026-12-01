#!/usr/bin/env node
/**
 * JobShield AI — static consistency check (no dependencies, no build step)
 *
 *   node tools/validate.mjs
 *
 * Verifies: manifest JSON, every referenced asset exists, JS syntax (ESM vs IIFE),
 * content scripts contain no ESM, no inline handlers/scripts in the HTML,
 * every DOM id referenced by JS exists in the markup, probe injection order,
 * selector hygiene, and PNG dimensions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

let errors = 0;
let checks = 0;
function ok(label, condition, detail) {
  checks++;
  if (condition) console.log('  PASS  ' + label);
  else { errors++; console.log('  FAIL  ' + label + (detail ? '  → ' + detail : '')); }
}

/** Strip comments so checks inspect code, not explanatory prose. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[\r\n])[ \t]*\/\/[^\r\n]*/g, '$1');
}

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name).replace(/\\/g, '/');
    if (entry.isDirectory()) out.push(...jsFiles(rel));
    else if (entry.name.endsWith('.js')) out.push(rel);
  }
  return out;
}

console.log('\n== manifest ==');
let manifest;
try { manifest = JSON.parse(read('manifest.json')); ok('manifest.json is valid JSON', true); }
catch (e) { ok('manifest.json is valid JSON', false, e.message); process.exit(1); }

ok('manifest_version is 3', manifest.manifest_version === 3);
ok('manifest description exists', typeof manifest.description === 'string' && manifest.description.length > 0);
ok('manifest description is <= 132 chars (store limit)',
  typeof manifest.description === 'string' && manifest.description.length <= 132,
  typeof manifest.description === 'string' ? manifest.description.length + ' chars' : 'missing');
ok('side_panel.default_path is declared', !!manifest.side_panel?.default_path);
ok('background service_worker is ESM', manifest.background?.type === 'module');
ok('minimum_chrome_version >= 116', Number(manifest.minimum_chrome_version) >= 116);
ok('no <all_urls> in host_permissions', !(manifest.host_permissions || []).includes('<all_urls>'));
ok('no forbidden permissions', !(manifest.permissions || []).some((p) =>
  ['cookies', 'webRequest', 'webRequestBlocking', 'downloads', 'history'].includes(p)));

const hostPerms = manifest.host_permissions || [];
for (const h of [
  'https://generativelanguage.googleapis.com/*',
  'https://integrate.api.nvidia.com/*',
  'https://api.groq.com/*',
  'https://openrouter.ai/*'
]) ok('host permission declared: ' + h, hostPerms.includes(h));
ok('optional host permissions declared for custom endpoints',
  Array.isArray(manifest.optional_host_permissions) && manifest.optional_host_permissions.length > 0);

const matchPatterns = (manifest.content_scripts[0].matches || []).join(' ');
for (const site of ['upwork', 'linkedin', 'fiverr', 'indeed', 'glassdoor',
  'freelancer', 'wellfound', 'angel.co', 'toptal', 'remoteok']) {
  ok('content script covers ' + site, matchPatterns.indexOf('://' + site) >= 0);
}

const refs = [
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  manifest.side_panel?.default_path,
  manifest.background?.service_worker,
  ...(manifest.content_scripts || []).flatMap((c) => c.js || [])
].filter(Boolean);
console.log('\n== referenced assets (' + refs.length + ') ==');
for (const r of refs) ok('exists: ' + r, exists(r));

console.log('\n== docs & icons ==');
for (const f of ['README.md', 'LICENSE', '.gitignore', 'package.json', 'sidepanel.html', 'sidepanel.css',
  'sidepanel/providers.js', 'sidepanel/ai.js', 'sidepanel/share.js', 'content/badge.js',
  'tools/functional-test.mjs',
  'icons/icon.svg', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png']) {
  ok('exists: ' + f, exists(f));
}
let pkg;
try { pkg = JSON.parse(read('package.json')); ok('package.json is valid JSON', true); }
catch (e) { ok('package.json is valid JSON', false, e.message); }
ok('package.json declares ESM for Node checks', pkg && pkg.type === 'module');
for (const size of [16, 48, 128]) {
  const buf = fs.readFileSync(path.join(ROOT, 'icons/icon' + size + '.png'));
  const sig = buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  ok('icon' + size + '.png is a valid PNG at ' + size + 'x' + size,
    sig && buf.readUInt32BE(16) === size && buf.readUInt32BE(20) === size,
    sig ? buf.readUInt32BE(16) + 'x' + buf.readUInt32BE(20) : 'bad signature');
}

console.log('\n== JS syntax ==');
const allJs = [...jsFiles('content'), ...jsFiles('sidepanel'), 'background.js'];
for (const f of allJs) {
  const src = read(f);
  const isModule = /^\s*(import|export)\s/m.test(src);
  const r = isModule
    ? spawnSync(process.execPath, ['--input-type=module', '--check'], { input: src, encoding: 'utf8' })
    : spawnSync(process.execPath, ['--check'], { input: src, encoding: 'utf8' });
  ok(f + ' parses (' + (isModule ? 'ESM' : 'script') + ')', r.status === 0, (r.stderr || '').trim().slice(0, 220));
}

console.log('\n== MV3 invariants ==');
const contentSrc = jsFiles('content').map((f) => read(f)).join('\n');
ok('content scripts contain no import/export', !/^\s*(import|export)\s/m.test(contentSrc));
const order = manifest.content_scripts[0].js;
ok('bridge.js (subscriber) loads before probe.js (publisher)',
  order.indexOf('content/bridge.js') < order.indexOf('content/probe.js'));
ok('selectors.js loads before extractor.js',
  order.indexOf('content/selectors.js') < order.indexOf('content/extractor.js'));
// 只针对专家点名的三种反模式做精确匹配；BEM 语义类（如 __company-name）不算哈希类
const selectors = stripComments(read('content/selectors.js'));
const badSelectors = /data-v-|__jsx|css-[a-z0-9]{5,}|_[a-f0-9]{8,}/i;
ok('no Vue scoped / React internal / CSS-in-JS hash selectors', !badSelectors.test(selectors));
ok('service worker holds no setInterval', !/setInterval/.test(stripComments(read('background.js'))));
ok('badge is isolated with Shadow DOM', /attachShadow/.test(read('content/badge.js')));
ok('badge click opens panel via runtime message', /JSAI_OPEN_PANEL/.test(read('content/badge.js')));
ok('service worker owns auto-scan analysis',
  /JSAI_JOB_DETECTED/.test(read('background.js')) && /analyzeJob/.test(read('background.js')));

const constantsSrc = stripComments(read('sidepanel/constants.js'));
for (const id of ['gemini', 'nvidia', 'groq', 'openrouter', 'custom']) {
  ok('provider registered: ' + id, new RegExp("id:\\s*'" + id + "'").test(constantsSrc));
}
for (const id of ['indeed', 'glassdoor', 'freelancer', 'wellfound', 'toptal', 'remoteok']) {
  ok('site adapter registered: ' + id, new RegExp("id:\\s*'" + id + "'").test(selectors));
}

console.log('\n== HTML safety & DOM contract ==');
const html = read('sidepanel.html');
ok('no inline event handlers', !/\son[a-z]+\s*=\s*["']/i.test(html));
ok('no javascript: URLs', !/javascript:/i.test(html));
const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
ok('every <script> uses an external src', scriptTags.length > 0 && scriptTags.every((t) => /\bsrc=/.test(t)));
ok('side panel script is type="module"', /<script[^>]*type="module"[^>]*src="sidepanel\/app\.js"/.test(html));

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const js = [...jsFiles('sidepanel'), 'background.js'].map((f) => read(f)).join('\n');
const used = new Set([
  ...[...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]),
  ...[...js.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1])
]);
const missing = [...used].filter((id) => !ids.has(id));
ok('all ' + used.size + ' JS-referenced DOM ids exist in sidepanel.html', missing.length === 0, missing.join(', '));

const probeFiles = [...read('sidepanel/app.js').matchAll(/'(content\/[^']+\.js)'/g)].map((m) => m[1]);
ok('on-demand injection list matches manifest order',
  JSON.stringify(probeFiles) === JSON.stringify(order) && probeFiles.every((f) => exists(f)),
  probeFiles.join(', '));

const sideJs = jsFiles('sidepanel').map((f) => read(f)).join('\n');
ok('no sidepanel module assigns innerHTML', !/\.innerHTML\s*=/.test(sideJs));
ok('extension has no analytics/telemetry host', !/google-analytics|googletagmanager|sentry|mixpanel/i.test(js));
ok('no stale Gemini-only client imports', !/gemini\.js/.test(js + html));
ok('settings exposes Test connection', /id="testConnectionBtn"/.test(html));
ok('settings exposes auto-scan toggle', /id="autoScanToggle"/.test(html));
ok('settings exposes custom site whitelist', /id="customSitesInput"/.test(html));
ok('share card renders via canvas', /getContext\('2d'\)/.test(read('sidepanel/share.js')));
ok('share card keeps watermark', /Protected by JobShield AI/.test(read('sidepanel/share.js')));

console.log('\n== v2.0.2 live-testing fixes ==');
const providersSrc = stripComments(read('sidepanel/providers.js'));
const aiSrc = stripComments(read('sidepanel/ai.js'));
const badgeSrc = stripComments(read('content/badge.js'));
const cssSrc = read('sidepanel.css');
ok('manifest version is 2.0.2', manifest.version === '2.0.2');
ok('Gemini forces native JSON MIME type', /responseMimeType\s*:\s*'application\/json'/.test(providersSrc));
ok('shared JSON sanitizer exported and consumed by analysis',
  /export function parseModelJson/.test(providersSrc) && /parseModelJson/.test(aiSrc));
ok('multilingual rule is sent as a real system prompt',
  /ANY language/.test(aiSrc) && /system:\s*ANALYSIS_RULES/.test(aiSrc));
ok('Gemini plain-text responses are unwrapped from JSON strings',
  /export function unwrapJsonStringText/.test(providersSrc));
ok('output language selector exists in markup', /id="languageSelect"/.test(html));
ok('output language reaches proposal generation',
  /outputLanguage/.test(read('sidepanel/app.js')) && /proposalSystemPrompt/.test(aiSrc));
ok('side panel scroll region is smooth and scrollable',
  /\.scroll\s*\{[\s\S]*?overflow-y:\s*auto[\s\S]*?scroll-behavior:\s*smooth/.test(cssSrc));
ok('source and proposal cards never clip their content',
  /\.source-card,\s*\.proposal-card\s*\{\s*overflow:\s*visible/.test(cssSrc));
ok('floating badge has a dismiss control', /className\s*=\s*'dismiss'/.test(badgeSrc) && /DISMISS_KEY/.test(badgeSrc));
ok('floating badge computes page-header safe zone', /function headerBottom/.test(badgeSrc));
ok('badge dismissal is scoped to a job signature', /rememberDismiss\(d\.sig\)/.test(badgeSrc));

console.log('\n== result ==');
console.log(`  ${checks - errors}/${checks} checks passed`);
if (errors) { console.error(`  ${errors} failure(s)\n`); process.exit(1); }
console.log('  All static checks passed.\n');
