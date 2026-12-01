# JobShield AI

<p align="center">
  <img src="marketing/demo.gif" alt="JobShield AI analysing a job posting, revealing the Trust Score and writing a tailored proposal" width="800" />
  <br /><em>7-second demo: Analyze → Trust Score → Write proposal.</em>
</p>

<p align="center">
  <a href="https://github.com/JobShield-AI/jobshield-ai/releases/latest"><img src="https://img.shields.io/badge/%E2%87%93%EF%B8%8F_Download_Latest_Release_%28v2.0.2_ZIP%29-2ea043?style=for-the-badge&logo=github&logoColor=white" alt="⬇️ Download Latest Release (v2.0.2 ZIP)" /></a>
</p>

> A Manifest V3 side panel that watches the job posting you're already viewing, scores it for scam / ghost-job risk, measures **ATS profile match**, and writes a tailored proposal. Pick from **five AI providers** — Google Gemini, NVIDIA NIM, Groq, OpenRouter, or your own OpenAI-compatible endpoint (including local Ollama). Auto-scan drops a floating trust badge right next to the job title, and a one-click share card lets you warn other freelancers.

Dark glassmorphism UI · zero runtime dependencies · no backend · no telemetry · MIT licensed.

<p align="center">
  <img src="docs/preview.png" alt="JobShield AI side panel — Trust Score and proposal" width="360" />
  <br /><em>Side panel at 380px, shown with sample data.</em>
</p>

---

## Table of contents

- [What's new in v2](#whats-new-in-v2)
- [Features](#features)
- [Quick start](#quick-start)
- [AI providers & API keys](#ai-providers--api-keys)
- [How to use it](#how-to-use-it)
- [Architecture](#architecture)
- [Permissions, explained](#permissions-explained)
- [Privacy & data storage](#privacy--data-storage)
- [What this extension cannot do](#what-this-extension-cannot-do)
- [Compliance red lines](#compliance-red-lines)
- [Site redesigns & selector maintenance](#site-redesigns--selector-maintenance)
- [Icons](#icons)
- [Store & social assets](#store--social-assets)
- [Validation & local verification](#validation--local-verification)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

---

## What's new in v2

| Upgrade | What changed |
|---|---|
| **Multi-provider engine** | One modular adapter layer: Gemini (native) plus NVIDIA NIM, Groq, OpenRouter and any custom OpenAI-compatible endpoint. Keys are stored per provider. **Test connection** verifies the current form values before you save. |
| **Auto-scan + floating badge** | With **Auto-scan on job view** enabled, the service worker analyses a posting as soon as it is detected — even if the side panel is closed — and injects a Shadow-DOM pill near the job title (`🛡️ 92% Safe` / `⚠️ 35% High Risk`). Clicking it opens the side panel. |
| **9 platforms + custom sites** | Upwork, LinkedIn, Fiverr, Indeed, Glassdoor, Freelancer.com, Wellfound (AngelList), Toptal and RemoteOK ship in the manifest. Add your own job-board domains in Settings. |
| **ATS profile match** | The same analysis call compares the posting with your saved bio/skills and returns a **Profile Match %** plus up to five missing keywords. No second API call, no extra quota. |
| **Viral share card** | **Share** renders a 1080×1350 PNG on HTML5 Canvas with the Trust Score, red flags and a `Protected by JobShield AI` watermark. Emails, phone numbers and links are redacted; your profile and key are never drawn. Download the PNG or copy the image/text. |

### v2.0.2 — store listing fix

The Chrome Web Store description field is limited to 132 characters. The previous 212-character description was shortened to 120 characters, and `tools/validate.mjs` now enforces `manifest.description.length <= 132` so the listing cannot regress.

### v2.0.1 — live-testing fixes (jp.indeed.com)

| Fix | Detail |
|---|---|
| **"Invalid JSON twice" scan failure** | Gemini now always sets `generationConfig.responseMimeType: "application/json"`. Every provider shares one JSON sanitizer that strips markdown code fences, extracts from the first `{` to the last `}`, repairs string-external trailing commas, and only then calls `JSON.parse`. |
| **Any-language postings** | The analysis rules are sent as a real system prompt: analyse Japanese, English, Spanish, etc. directly, always return **English JSON keys**, and write user-facing findings in the posting's language. |
| **No more clipped cards** | The side panel scrolls smoothly top-to-bottom; the **Current page** and **Your proposal** cards grow with their content, including long job titles and long proposals. |
| **Output language** | New selector beside Tone: `Auto (Match Job)`, `English`, `Japanese`, `Spanish`, `French`, `German`. Auto detects the posting language. |
| **Badge is polite** | The floating pill is placed below the page header / sticky nav and has a `×` dismiss button. Dismissal is remembered per job signature, so rescanning the same post will not re-show it. |

---

## Features

| | |
|---|---|
| 🛡️ **Trust Score** | Calibrated 0–100 score with a colour-coded ring, bar, verdict pill and four risk meters (scam / ghost job / vague scope / client risk). |
| 🎯 **ATS match** | Profile Match % and missing-keyword chips, derived from your saved bio/skills. Deterministic local fallback if the model omits the field. |
| 🚩 **Readable findings** | Concrete red flags and positives as bullet points plus one practical next step. The prompt forbids inventing red flags. |
| ✍️ **One-click proposals** | 130–190 words, 3 tones, 6 output languages (Auto matches the job's language), strict anti-AI-cliché rules, no fabricated experience. |
| ⚡ **Auto-scan** | Background analysis on job view with an in-page floating badge that stays below the page header and can be dismissed; SPA navigation and lazy-loaded descriptions are handled. |
| 🌍 **Nine platforms** | Declarative selectors plus generic JSON-LD / semantic / heuristic fallbacks; custom domains via on-demand injection. |
| 📤 **Share card** | Canvas-generated PNG or plain text, sanitised, watermarked, never uploaded. |
| 🧭 **Native side panel** | Clicking the toolbar icon docks `sidePanel` alongside the job page, so you never lose context. |
| 🌑 **Polished UI** | Glassmorphism, ambient glows, shimmer skeletons, toasts, drawer, count-up animations, reduced-motion support, responsive to ~300px. |

---

## Quick start

**Requirements:** Chrome/Edge 116+ (the `sidePanel` API) and an API key from one of the five providers — except local Ollama, which needs none.

1. Clone or download this repo.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the `JobShield-AI/` folder (the one containing `manifest.json`).
4. Pin the JobShield icon, then click it — the side panel opens.
5. Click ⚙️ → choose an **AI provider** → paste its key (or fill the custom Base URL) → check **Model ID** → **Test connection** → **Save settings**.
6. Add your bio/skills for ATS matching and proposals, then open a job page.

No `npm install`, no bundler, no build step. All icons are committed. `package.json` exists only so the Node-based validation scripts can use ESM.

> **Firefox note:** this build targets Chrome/Edge MV3. Firefox uses `sidebar_action` instead of `sidePanel`; a port needs a separate manifest.

---

## AI providers & API keys

Open **Settings → AI provider**. Every provider uses its own key slot; switching back and forth does not lose keys.

| Provider | Endpoint used | Free tier | Default model |
|---|---|---|---|
| **Google Gemini** *(default)* | `generativelanguage.googleapis.com/v1beta` | Yes | `gemini-2.5-flash` |
| **NVIDIA NIM** | `https://integrate.api.nvidia.com/v1/chat/completions` | Free-tier friendly | `meta/llama-3.3-70b-instruct` |
| **Groq** | `https://api.groq.com/openai/v1/chat/completions` | Yes, ultra-fast | `llama-3.3-70b-versatile` |
| **OpenRouter** | `https://openrouter.ai/api/v1/chat/completions` | Many `:free` models | `meta-llama/llama-3.3-70b-instruct:free` |
| **Custom endpoint** | Your Base URL + `/chat/completions` | Depends on you | Any model ID you type |

- Gemini key: [Google AI Studio](https://aistudio.google.com/app/apikey). NVIDIA: [build.nvidia.com](https://build.nvidia.com/settings/api-keys). Groq: [console.groq.com/keys](https://console.groq.com/keys). OpenRouter: [openrouter.ai/keys](https://openrouter.ai/keys).
- The **Model ID** field is an editable input with suggestions — paid and newly released model IDs work too.
- **Custom / Ollama:** enter e.g. `http://localhost:11434/v1` and your local model (`llama3.2`). We append `/chat/completions` automatically. The API key is optional. On first Test/Save, Chrome asks permission for that origin; no broad permission is granted silently.
- **Test connection** sends a tiny `Reply with exactly: OK` request using the values currently in the form (not yet saved). It shows provider, model and latency, and never prints the key.
- Some OpenAI-compatible models reject forced JSON mode; JobShield retries that request once without `response_format` instead of failing. A model that still wraps JSON in prose or code fences is handled by the shared sanitizer, so a single formatting wobble no longer fails the scan.

> **Recommended:** create a dedicated key with a usage cap. Keys are stored unencrypted in `chrome.storage.local` (see [Privacy](#privacy--data-storage)). Avoid shared/public machines.

---

## How to use it

1. Open a job posting on any of the nine supported platforms (or any page; use custom sites / manual paste otherwise).
2. The **Current page** card fills in automatically — title, client, budget, skills, character count and extraction source. SPA navigation refreshes it.
3. Click **Analyze** (or let auto-scan do it). Trust Score, risk meters, ATS match, red flags and positives appear.
4. Pick a **Tone** and an **Output language** (Auto follows the posting's language — e.g. a Japanese posting produces a Japanese proposal) → **Write proposal** → **Copy** or **Regenerate**. Long proposals expand fully; the panel scrolls to the bottom.
5. Click **Share** → preview the card → **Download PNG**, **Copy image** or **Copy text** → post it wherever you want. Nothing is uploaded automatically.
6. Since v2, settings include:
   - **Auto-scan on job view** — analyse on detection and show the floating badge (dismissible with `×`; hidden below the page header).
   - **Custom websites** — comma/newline-separated domains you want probed after you open the panel once on them.

**Diagnostic entry** (side panel DevTools via `chrome://extensions` → *Inspect views: sidepanel.html*):

```js
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) =>
  chrome.tabs.sendMessage(tab.id, { type: 'JSAI_DIAGNOSE' }, console.log)
);
```

It prints only structure counts, selector hits and confidence — **never page content**. In the page's isolated-world console, `window.JSAI.badgeDiagnostics()` reports whether the badge is mounted.

---

## Architecture

Chosen from the requirement, not from a universal template:

| Decision | Choice | Why |
|---|---|---|
| Persistent AI assistant UI | **`sidePanel`** | A popup closes on blur; a side panel stays open alongside the job page. |
| Reading the posting | **content script** (read-only) | Only the content script sees page DOM. No `webRequest`, no `declarativeNetRequest` — traffic is never intercepted or modified. |
| Background work | **service worker, shared AI core** | Auto-scan must run when the panel is closed. The SW imports the same `ai.js` / `providers.js` used by the panel, so behaviour cannot drift. No long-lived variables; state lives in `storage.session`. |
| Manual analysis / proposals | **side panel fetch** | Interactive requests need cancellation and immediate UI state; no SW relay. |
| Provider differences | **adapter registry** | Gemini native + one OpenAI-compatible adapter for NIM/Groq/OpenRouter/custom; adding a provider is a constants entry. |
| Settings & keys | **`chrome.storage.local`** | Extension origin; site JS cannot read it. |
| Last scan / analysis / scan lock | **`chrome.storage.session`** | Survives SW recycling, cleared on browser restart. |
| Content messaging | **ordinary message bus** | Each module has one clear role; an event bus would add indirection without benefit. |
| Floating badge | **content + Shadow DOM** | Isolates styling from site CSS and prevents our CSS from leaking into the page. |

**Message flow**

```
content/probe.js   ── runtime.sendMessage('JSAI_JOB_DETECTED') ──▶ background.js
background.js      ── analyzeJob() (shared core) ────────────────▶ chosen provider API
background.js      ── tabs.sendMessage('JSAI_SHOW_BADGE') ───────▶ content/badge.js
background.js      ── runtime.sendMessage('JSAI_ANALYSIS_READY') ▶ sidepanel/app.js
content/badge.js   ── runtime.sendMessage('JSAI_OPEN_PANEL') ────▶ background.js → sidePanel.open()
sidepanel/app.js   ── tabs.sendMessage('JSAI_REQUEST_EXTRACT') ──▶ content/bridge.js
```

**File tree**

```
JobShield-AI/
├── manifest.json                 # MV3, 9 platforms, provider hosts, optional custom host
├── background.js                 # SW: action → side panel, auto-scan, badge + result broadcast
├── sidepanel.html                # full UI markup (no inline scripts)
├── sidepanel.css                 # dark glassmorphism design system
├── sidepanel/
│   ├── constants.js              # providers, models, hosts, shared pure helpers
│   ├── providers.js              # ★ adapter registry, request/response, errors, test connection
│   ├── ai.js                     # prompts, analysis/proposal, ATS match + fallback
│   ├── store.js                  # storage.local / session wrapper, settings migration
│   ├── share.js                  # Canvas share card, redaction, download/clipboard
│   ├── ui.js                     # rendering (textContent only — XSS safe)
│   └── app.js                    # orchestration, settings, scanning, share & tab events
├── content/
│   ├── selectors.js              # ★ adapter layer: ALL site selectors live here
│   ├── extractor.js              # JSON-LD → semantic selectors → heuristics
│   ├── bridge.js                 # SUBSCRIBER: extraction / diagnostics responder
│   ├── badge.js                  # SUBSCRIBER: Shadow-DOM floating trust pill
│   └── probe.js                  # PUBLISHER: init scan, route/DOM observers
├── icons/                        # icon.svg + icon16/48/128.png
├── docs/preview.png
├── tools/make_icons.py           # regenerates icons
├── tools/validate.mjs            # static consistency check
├── tools/functional-test.mjs     # dependency-free functional check with mock fetch
├── package.json                  # ESM flag for Node checks only — zero dependencies
├── README.md
├── LICENSE
└── .gitignore
```

**MV3 correctness details baked in**

- Content scripts use **IIFE + a `JSAI` global namespace**, never `import`/`export`; the manifest `js` array order *is* the dependency order, and subscribers load before `probe.js`.
- The service worker holds **no long-lived variables**; scan locks and caches go to `storage.session`.
- Both extension contexts `import` the same ESM provider/AI core; no duplicated prompt logic.
- All untrusted text (postings, AI output, red flags) is rendered with `textContent` / `createElement` — never `innerHTML`.
- Auto-scan pushes only a score/verdict into the page; the page never receives your key, profile or raw AI output.

---

## Permissions, explained

| Permission / declaration | Why it is needed |
|---|---|
| `storage` | Save settings, per-provider keys, profile, auto-scan flag, custom sites; cache last job / analysis. |
| `sidePanel` | Native Chrome side panel. |
| `activeTab` + `scripting` | On-demand probe injection into custom whitelist domains and other active pages after a toolbar click. |
| `tabs` | Identify the active tab, read its URL for re-scan, react to tab switches. Used only for the active tab — never browsing history. |
| `host_permissions` for Gemini / NIM / Groq / OpenRouter | Cross-origin `fetch` from the trusted side panel and SW to the provider you selected. |
| `host_permissions` for `localhost` / `127.0.0.1` | Local Ollama endpoints without a permission prompt. |
| `optional_host_permissions` (all http/https origins) | Only used when you enter a **custom** Base URL; Chrome prompts for that specific origin on Test/Save. Nothing is granted by default. |
| `content_scripts.matches` (9 platforms) | Declarative read-only injection on supported job sites. |

**Deliberately not requested:** baseline `<all_urls>`, `cookies`, `webRequest`, `declarativeNetRequest`, `downloads`, `notifications`, `alarms`, `unlimitedStorage`, or any analytics host. The share card uses an `<a download>` click, not the `downloads` API.

Restricted pages (`chrome://`, Chrome Web Store, PDF viewer) reject injection — use **Paste text manually** there.

---

## Privacy & data storage

| Data | Where | Lifetime |
|---|---|---|
| Keys (per provider), model, provider, bio, skills, tone, auto-scan, custom sites | `chrome.storage.local` (extension origin) | Until **Clear data** or uninstall |
| Last extracted job, last analysis, auto-scan lock | `chrome.storage.session` | Until browser session ends |
| Analysis / proposal text | In-memory in the side panel | Until another scan or panel close |
| Share PNG | Generated locally in Canvas, saved by your click | Only where you save it |

- Site JavaScript **cannot** read extension storage. We never use site `localStorage` or site IndexedDB.
- We never read cookies, tokens, session data, private messages or credentials. There is no `chrome.cookies` permission.
- The only network request is a `POST` to the **provider you selected**, containing the posting text and your profile. No telemetry, no proxy, no analytics.
- Share cards contain only public job metadata and model findings; `sanitizeShareText()` masks emails, phone numbers and URLs, and your bio/skills/key are never passed to the canvas.
- ⚠️ API keys are stored unencrypted on disk. Use dedicated, quota-capped keys and avoid shared machines.

---

## What this extension cannot do

- **It cannot see data the site never renders.** Collapsed sections, login/paywall content or internal API-only data are invisible. This is not a scraping tool.
- **It cannot verify a client's identity or payment history.** No external reputation database or threat intel — it evaluates only the text on the page.
- **It cannot guarantee a scam determination.** The Trust Score is an advisory LLM heuristic; a high score is not an endorsement.
- **It cannot modify the page, auto-apply, send proposals or click for you.** The only injected element is the read-only badge.
- **It cannot auto-scan arbitrary domains with the panel closed.** Built-in platforms are declared in the manifest; custom domains are injected on demand after you interact with the panel once (activeTab). No silent background scanning of your whole browsing session.
- **It cannot work offline** unless you run a reachable local OpenAI-compatible endpoint such as Ollama.
- **It cannot inject into restricted pages** (`chrome://`, Web Store, PDF viewer) — manual paste is the fallback.
- **It cannot promise hallucination-free output.** The prompts forbid invented experience and red flags, but always review before sending.
- **It cannot post the share card for you.** Download/copy is user-triggered; there is no social API integration.

---

## Compliance red lines

These are enforced by design, not convention:

1. Only processes content the **user has already rendered in their own browser**, for personal use.
2. No paywall/login-wall bypass, no bulk request construction, no site scraping.
3. No cookies, credentials or account tokens are read or stored.
4. No data leaves the machine except to the user-configured AI endpoint under the user's own key. The share card is generated and stored locally.
5. No injection into other users' sessions, no modification of page behaviour beyond the opt-in badge.
6. No affiliation with Upwork, LinkedIn, Fiverr, Indeed, Glassdoor, Freelancer.com, Wellfound, Toptal, RemoteOK, Google, NVIDIA, Groq or OpenRouter. All trademarks belong to their owners.

If a requirement crosses these lines (e.g. "scrape every job on the site", "bypass the login wall"), the correct answer is a different tool — not this extension.

---

## Site redesigns & selector maintenance

> ⚠️ **Selectors were verified against public page-structure snapshots from 2026-11. Re-verify after any site redesign.**

Resilience is layered, so a rebuild rarely breaks the extension:

1. **JSON-LD `schema.org/JobPosting`** — primary source, independent of CSS class names.
2. **Semantic selectors** — `data-test`, `itemprop`, `aria-label`, stable BEM-style semantic classes.
3. **Generic heuristics** — densest text block with a link-density penalty.
4. **Manual paste** — always available.

Only **one file** needs editing when a site changes: `content/selectors.js`. It intentionally contains **no** Vue scoped attributes (`data-v-xxxx`), React internals (`__jsx`) or build-time hash classes, because those change on every deploy. Adding a platform = one adapter object + one `matches` pattern in `manifest.json`.

---

## Icons

All assets are committed, so **Load unpacked** never fails with a missing icon.

```bash
python tools/make_icons.py          # writes icon.svg + icon16/48/128.png
python tools/make_icons.py --svg    # SVG only, no Pillow needed
```

Pillow is the only optional dependency, and only for regeneration — the extension itself has zero dependencies.

---

## Store & social assets

Ready-to-upload assets live in [`marketing/`](marketing/). All screenshots are captured with headless Chrome from the extension's own stylesheet, so the mockups match the shipped UI. The six store shots each use a distinct gradient, layout orientation and feature focus, so neither the Chrome Web Store nor Edge Partner Center will flag them as duplicates.

| File | Size | Use |
|---|---|---|
| `marketing/store-1-scam-radar.png` | 1280×800 | Scam & ghost-job radar — 28% high-risk warning |
| `marketing/store-2-auto-badge.png` | 1280×800 | Auto-scan and the in-page 88% floating trust badge |
| `marketing/store-3-ats-match.png` | 1280×800 | 94% ATS profile match and missing keywords |
| `marketing/store-4-proposal-writer.png` | 1280×800 | 3 tones, 6 output languages, tailored proposal |
| `marketing/store-5-viral-share.png` | 1280×800 | 1-click redacted social warning card |
| `marketing/store-6-multi-ai.png` | 1280×800 | 5 AI providers and 9 job platforms |
| `marketing/promo-small-440x280.png` | 440×280 | Chrome Web Store small promo tile |
| `marketing/promo-marquee-1400x560.png` | 1400×560 | Chrome Web Store marquee promo tile |
| `marketing/demo.gif` | 960×600, 7 s | GitHub README / Reddit / forum posts |
| `marketing/demo.mp4` | 960×600, 7 s, H.264 | X / LinkedIn posts |

Regenerate every asset (requires Chrome, Pillow and `imageio-ffmpeg`):

```bash
python marketing/source/generate.py            # everything
python marketing/source/generate.py --store-only  # just the six store screenshots
```

`marketing/source/validation.json` records verified pixel dimensions, file sizes, SHA-256 hashes and a uniqueness check for the six store screenshots.

---

## Validation & local verification

Two dependency-free commands:

```bash
node tools/validate.mjs         # 115 static checks: manifest, assets, ESM/IIFE, MV3, DOM ids, store-safe description
node tools/functional-test.mjs  # 40 functional checks: providers, JSON sanitizer, languages, ATS, share, mock fetch
# or: npm run validate && npm test   (npm is not required; no install step)
```

Then run through this after loading unpacked:

- [ ] `chrome://extensions` shows **no errors** badge on the JobShield card.
- [ ] Toolbar click opens the **side panel**; all icons render.
- [ ] Settings → switch provider → **Test connection** shows `Connected · provider · model · Nms`.
- [ ] Bad key / wrong model / unreachable custom endpoint → clear error toast, **never the key text**.
- [ ] Custom endpoint: `http://localhost:11434/v1` + local model works with a blank key after granting the origin.
- [ ] With **Auto-scan** on, opening a job on a supported site produces the floating pill within a few seconds, with the panel closed.
- [ ] Pill colour tracks the score; clicking it opens the side panel and the result is already rendered. The pill sits **below** the site's header and its `×` hides it until a different job is opened.
- [ ] Open a `jp.indeed.com` posting → **Analyze** succeeds; findings may be in Japanese while all internal JSON keys stay English.
- [ ] **ATS profile match** shows a % and missing-keyword chips after saving bio/skills.
- [ ] **Analyze** → Trust Score ring animates, four meters and bullet lists render; **Regenerate/Cancel** work.
- [ ] Scroll the panel to the very bottom and back; the **Current page** title and **Your proposal** text are never cut off.
- [ ] **Output language** → `Japanese` on an English posting produces a Japanese proposal (and vice versa for `English`); `Auto (Match Job)` follows the posting.
- [ ] **Write proposal** → plain text, word count, **Copy** works.
- [ ] **Share** → canvas preview shows score + red flags + watermark, no email/phone/link; **Download PNG** saves a file; **Copy image / Copy text** work.
- [ ] Add `jobs.example.com` in **Custom websites**, open that page, open panel once → probe injects and card fills.
- [ ] SPA navigation to another job refreshes the card and the badge; tab switch re-scans.
- [ ] Reload extension → settings persist; restart browser → settings persist, session cache gone.
- [ ] **Clear data** (two-click confirm) → keys/profile gone, empty state returns, badge removed.
- [ ] Restricted tab (`chrome://extensions`) → no crash; **Paste text manually** works end-to-end.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Add your … API key in Settings first" | Pick a provider, paste its key, click **Save settings**. Ollama needs no key — select **Custom endpoint** instead. |
| "… rejected the API key" | Re-create the key at the provider console; make sure the model/API is enabled for it. |
| "Rate limit or free-tier quota reached" | Wait a moment, switch provider, or use a lighter model (`gemini-2.5-flash-lite`, `llama-3.1-8b-instant`). |
| "Model or endpoint not found" | Check the Model ID spelling; for custom endpoints check the Base URL (it must be the API root, not the chat page). |
| "Host permission was not granted" | Approve the Chrome prompt when testing/saving a custom endpoint, or retry Test connection from Settings. |
| Auto-scan badge never appears | Ensure Auto-scan is on and a key is saved; built-in sites work with the panel closed, custom domains need the panel opened once. If you dismissed it, it stays hidden for that job — open a different posting or click **Rescan**. |
| Badge overlaps the site's header | v2.0.1 places it below detected header/sticky-nav elements; if a site uses an unusual wrapper, click `×` to dismiss it for that job. |
| Badge appears but panel doesn't open | Chrome can block background panel opening on some builds — click the toolbar icon; the result is already cached. |
| "This model does not support forced JSON mode" | JobShield already retries without it; if it persists, choose another model. |
| "The model returned invalid JSON twice" | v2.0.1 forces native JSON on Gemini and sanitises fenced/prose-wrapped output for every provider. If it still happens, try `gemini-2.5-flash` or Groq and re-run **Analyze**. |
| "Couldn't read this tab automatically" | Hit **Rescan**. On `chrome://`, Web Store or PDF pages, use **Paste text manually**. |
| Card stays on the first job | SPA route polling runs every 1.2s; click **Rescan** or reload the tab. |
| Share image copy doesn't work | Clipboard image support varies; use **Copy text** or **Download PNG**. |
| Trust Score seems off | It's advisory. Check **Preview extracted text** — a truncated posting produces a weaker assessment. |

---

## Contributing

Issues and PRs welcome. Keep these invariants:

- MV3 only; no persistent `background` page, no MV2 APIs, no blocking `webRequest`.
- No `import`/`export` in `content/`; use the `JSAI` namespace and respect the `js` array order (subscribers first).
- All third-party selectors belong in `content/selectors.js` and must be semantic (no hashed classes).
- Render untrusted text with `textContent`, never `innerHTML`.
- New provider = registry entry + host permission + doc row; keep transport logic in `providers.js`.
- Keep permissions minimal and justify any new one here.
- Code comments in Chinese are fine — keep user-facing strings in English.

---

## License

[MIT](LICENSE) © 2026 JobShield AI contributors. Free to use, modify and distribute.
