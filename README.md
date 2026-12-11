# SCOUT — Candidate Fit Scorer (Chrome Extension)

**Navitas AI Labs** · Part of the SCOUT Recruiting Agent platform

A Manifest V3 Chrome extension that overlays AI fit scores on candidate profiles, attaches the candidate's résumé, and pushes them to JazzHR through the SCOUT backend — all from a side panel.

Supported profile sources:
- **LinkedIn** — `https://www.linkedin.com/in/*`
- **LinkedIn Recruiter Lite** — `https://www.linkedin.com/talent/.../profile/*` (full-page profile and the slide-in drawer)
- **Dice Talent Search** — `https://www.dice.com/employers/talent-search/profile/*`

---

## What It Does

1. Recruiter opens a candidate profile on **LinkedIn** or **Dice**. A floating SCOUT button appears on the page.
2. The SCOUT side panel opens and reads the profile from the page (name, title, location, skills, experience, education, email, phone).
3. Recruiter picks an active **Job Description** — the picker is a searchable combobox: type to filter by job number, title, client, or required clearance, or open it with the chevron to browse the full list. JDs that require a clearance are badged with the level, so that gate is visible while *choosing* the job rather than only after scoring against it.
4. The parsed candidate + JD id go to the **SCOUT backend** → a **fit score (0–100)** + label + rationale come back, rendered live (no reload), with a per-category breakdown and matched/missing skill chips.
5. Optional: attach a **résumé**. Its skills and education replace the profile-scraped ones and the candidate is re-scored.
6. Optional: **Scan all JDs** scores the candidate against every open JD at once and ranks the best fits.
7. **Add to SCOUT** posts the candidate (and résumé bytes) to the backend at `scout.navitastech.com` → backend saves the candidate in **SCOUT** and, for JazzHR jobs, also creates it on that **JazzHR** job with the résumé attached.

> The extension talks to the **SCOUT backend API** for scoring and candidate creation. It reads the JazzHR session cookie only so the backend can act on the candidate's workflow on the recruiter's behalf (JazzHR enforces email-OTP MFA, so server-side login isn't viable).

---

## Architecture

```
Chrome Extension (this repo)
│
├── manifest.json              ← Manifest V3, side_panel, three content scripts
│
├── content_scripts/
│   ├── floating_button.js     ← the on-page SCOUT button (both sites); opens the side panel
│   ├── linkedin.js            ← scrapes LinkedIn profile DOM (scroll + overlay fetch)
│   ├── linkedin_recruiter.js  ← scrapes Recruiter Lite profiles; shares linkedin.js helpers
│   └── dice.js                ← scrapes Dice profile DOM + flight JSON; fetches & parses
│                                 the résumé PDF with pdf.js (email, skills, JazzHR bytes)
│
├── popup/                     ← the side panel UI (popup.html / popup.js / popup.css)
│   ├── popup.js               ← tab watching, scoring, résumé parse/upload, Add to SCOUT
│   └── popup.html / .css
│
├── background/
│   └── service_worker.js      ← all backend calls; JD cache; backend+local scoring; JazzHR token
│
├── offscreen/
│   ├── offscreen.html
│   └── offscreen.js           ← all-MiniLM-L6-v2 (transformers.js) embeddings + pdf.js parsing
│
└── lib/                       ← bundled vendor libs (pdf.js, transformers.js, fflate)
```

The authoritative server scorer, `backend/score_endpoint.py`, lives in the **SCOUT backend repo**, not here. See [Scoring Mechanism](#scoring-mechanism-detailed) — the two are currently out of sync.

### Permissions
`activeTab`, `storage`, `scripting`, `sidePanel`, `offscreen`, `cookies`, `identity` (Microsoft sign-in).

Host permissions: LinkedIn, Dice, `api.jazz.co` (JazzHR cookie), the SCOUT backend (`scout.navitastech.com`), `login.microsoftonline.com` (Microsoft sign-in token endpoint), and the Hugging Face / jsDelivr CDNs the local model loads from. CSP allows `'wasm-unsafe-eval'` for the ONNX runtime; the model runs single-threaded because the extension CSP blocks the `blob:` workers a threaded build would spawn.

### Authentication
Each recruiter signs in with their Navitas Microsoft account (`background/auth.js`): authorization code + PKCE via `chrome.identity.launchWebAuthFlow` against the SCOUT dashboard's Entra app (`48fbc0fa-…`). Every backend call sends `Authorization: Bearer <id_token>`; the backend validates it and applies the user's SCOUT role (viewers and unknown accounts get 403). Tokens live in `chrome.storage.session` and renew with the refresh token; the panel shows a **Sign in with Microsoft** banner when there is no session.

The extension's redirect URI, `https://<extension-id>.chromiumapp.org/`, must be registered on that app under **Single-page application**, once per extension ID (unpacked dev ID and store ID differ). The service worker logs the exact value on start (`[SCOUT] Entra redirect URI: …`).

### Backend API (all via the service worker, with the recruiter's Microsoft ID token)
| Endpoint | Purpose |
|----------|---------|
| `GET /api/scout/jobs` | Active JDs for the picker (cached in `storage.local`, stale-while-revalidate). Carries no clearance — see below |
| `GET /api/scout/jobs/{id}` | Full JD description (pre-fetched + parsed into requirements, cached in memory) |
| `POST /api/scout/score` | Resolved candidate + JD id → `{ score, label, rationale, categories, gates, auto_schedule }` |
| `POST /api/scout/candidates` | Create candidate in SCOUT → JazzHR (with `resume_b64` + `jazzhr_token`) |
| `POST /api/scout/candidates/lookup` | Is this LinkedIn profile (URL / email) already on the job? → Update score + View in SCOUT |
| `POST /api/scout/candidates/match-index` | The job's candidates as SHA-256 match keys (`url:` / `email:`) + score, no applicant ids. Prefetched on job pick and kept in `storage.session` (`scoutMatchIndex`, cleared when the browser closes) so "Already in SCOUT" shows instantly; the lookup above then confirms it and supplies the id that Update score / View in SCOUT need |

---

## Profile Extraction

### LinkedIn (`content_scripts/linkedin.js`)
Scrolls the profile to force lazy sections to render, then parses the topcard, Experience, Skills (including the "Show all skills" modal), Education, About, and the contact-info overlay (email/phone) — with retries for the timing differences seen across machines.

### LinkedIn Recruiter Lite (`content_scripts/linkedin_recruiter.js`)
Recruiter is a separate app from `/in/` profiles, read through its `data-test-*` hooks inside `[data-test-profile-container]` (the same container on the full page and in the drawer). The script waits for the drawer to finish rendering, expands the collapsed Experience and Skills lists in place, then reads the topcard, Summary, Experience (with each role's skill tags), Education, Skills, any shared email/phone, and the public `/in/<slug>` link, which is what gets sent as `linkedin_url`. It runs in the same content-script world as `linkedin.js` and reuses its helpers (years calculation, skill mining, clearance detection); `runExtraction()` hands off to it when the URL is a Recruiter profile. Candidates are tagged `LinkedIn`, same as regular profiles. Certifications and multi-role company cards are read best-effort.

### Dice (`content_scripts/dice.js`)
Recruiter-view Talent Search profile. Data is merged from three sources:
1. **Rendered DOM** (`data-testid` + section headings) — always current, survives in-page SPA navigation.
2. **Embedded Next.js flight JSON** (`initialProfileData`) — complete skill list, clean experience history, locations, education. Guarded by a `candidateId === URL-uuid` check so a stale payload from a previous profile is never used.
3. **The résumé PDF** — located in the page's resource timeline (by `resumeId` / `resumeDocumentId`), fetched, and parsed with the bundled **pdf.js**. This is render-independent (the on-page react-pdf text layer is unreliable).

From the résumé the extension derives:
- **Email** — the real address (Dice's `emailSources` is a masked `@mail.dice.com` relay).
- **Skills for scoring** — the full résumé skill read described under [Inputs](#inputs) (overrides Dice's generic single-word skills like *ide / software / configuration*).
- **Résumé bytes (base64)** — carried on the candidate so **Add to SCOUT** attaches the PDF without a manual upload.

A late-render watcher re-reads the résumé for ~25 s and pushes an updated candidate to the panel (which re-scores) if more text appears.

---

## Scoring Mechanism (detailed)

Scoring is **backend-authoritative**: the same model runs once on the server so every device/browser gets an identical score. If the endpoint is unavailable, the extension falls back to a **local** score computed in the offscreen document. Both paths are meant to be the *same algorithm* — `backend/score_endpoint.py` is a port of `service_worker.js`.

> ⚠️ **The two are currently out of sync.** The backend still runs the older résumé rule and the older JD miner. The worker compensates by resolving the résumé itself and not handing the raw text over (see [Inputs](#inputs)), but the **JD side is still backend-owned**: on the backend path the required-skill list in the response is the backend's, so prose fragments its miner emits (`build scalable`, `FastAPI to design`) appear as permanently-unmatchable requirements even though this file's `isPlausibleSkill` rejects them. Re-porting `score_endpoint.py` from this file clears both.

### Inputs
`POST /api/scout/score` body:
```json
{ "jd_id": "…", "candidate": { "skills": ["…"], "experience_years": 14, "experience_text": "…" } }
```
The service worker applies the **résumé-replace rule before scoring** (so it affects both backend and local paths): when a résumé is attached, the candidate's skills are replaced by the union of

- `findKeywords(resume_text)` — the `TOOL_KEYWORDS` whitelist,
- `resumeListedSkills(resume_text)` — the résumé's own Skills section read verbatim, which is the only source for anything off the whitelist (Blazor, Datadog, Query Optimization…),
- `resumeExperienceSkills(resume_text)` — the stack named inside the role entries (`Environment:` lines).

An *empty* result keeps the original skills (a parse miss must not collapse the score). Résumé **education** replaces the profile's the same way, read from the Education section only.

> **`resume_text` is not sent to the backend.** `score_endpoint.py` still ports the older whitelist-only rule, so receiving the text made it re-derive the skill set and discard the two richer sources above — a résumé listing *Database Design, Query Optimization, Scalable System Design* scored as if it listed none of them, while the local path matched all three. The worker resolves the résumé fully before the call, so `candidate` **is** the résumé: its skills, its education, and its full text as `experience_text` (mirroring `computeScore`'s `textHas` source, which prefers résumé text over profile bullets). Restore the field once the backend parser is a faithful port again.

### Step 1 — Parse JD into requirements (`parseRequirements`)
Sections are sliced by **heading**, not by newline: JD text arrives from the backend as one line with apostrophes stripped, so headings are the only reliable boundary.

- **Required block** = `"What You'll Need"` and the generic ATS equivalents (`Required Qualifications`, `Requirements`, `Must-Haves`, `What We're Looking For`, …), up to the next known heading. Falls back to the whole description if the slice comes back empty.
- **Preferred block** = `"Set Yourself Apart"`, `Preferred Qualifications`, `Nice-to-Haves`, `Bonus Points`, … Anything already required is removed from preferred.
- `required_skills` / `preferred_skills` = **keyword scan ∪ enumeration mining**:
  - `findKeywords` — a fixed **215-term** `TOOL_KEYWORDS` whitelist. Whole-word, plural-tolerant, and **case-sensitive for 27 ambiguous short tokens** (`Go`, `R`, `C`, …) so `Rust` ⊄ `trusted`.
  - `extractListedSkills` — phrases behind an explicit cue (`experience with:`, `Environment:`, `Tech stack:`) so a tool off the whitelist still becomes a requirement. Prose-shaped fragments are rejected by `isPlausibleSkill`.
- `prominence[skill]` = how many times the whole JD mentions it. Used to weight the required fill, so missing a core, repeated skill costs more than missing a one-off.
- `required_years` = the **largest** `N years` in the required block (not the first — a stray "3 years" must not undercut "8+ years"). ⚠️ Parsed and returned, but **not currently scored**.
- `required_clearance`, `required_education`, `required_certs`, `jd_state`, `jd_remote` — each only scores when the JD actually states it. Clearance and location are scanned over the *whole* JD (a `Clearance:` line often sits outside the required block). `jd_state` prefers the posting's structured city/state fields over prose, then falls back to the title.

### Step 2 — Match candidate skills to JD skills (`isMatch`)
For each required/preferred skill, in this order — first hit wins:
1. **Canonical exact** — after `normalizeSkill` + `SKILL_ALIASES` (`k8s→kubernetes`, `amazon web services→aws`, `reactjs→react`, …).
2. **Token containment** — one phrase's tokens ⊆ the other's (`react` ⊆ `react.js`).
3. **Semantic** — cosine of **all-MiniLM-L6-v2** embeddings ≥ **0.58** (`SIM_THRESHOLD` 0.55 + `SIM_MARGIN` 0.03). The margin band is decided by the lexical rules above so borderline cosines don't flip the score between devices.
4. **Full-text scan** (`makeTextMatcher`) — the skill written up in the *résumé text*, or in the profile's experience bullets when no résumé is attached. Alias-aware and plural-tolerant, so a JD asking for `API` matches a résumé that wrote `APIs`.

### Step 3 — Score from skills; other buckets are checks
Only Required/Preferred skills carry weight: **Required 50 / Preferred 50** when the JD lists both, **Required 100** when it lists no preferred skills. Clearance, Education, Location, Experience and Certifications are weight-0 match / no-match checks shown in the breakdown; clearance, location and certifications still drive the auto-schedule gates. A check is **active** only when the JD states that constraint.

| Bucket | Weight | Active when | Match |
|--------|-------:|-------------|-------|
| Required Skills | 50 (100 with no preferred) | always | matched ÷ total |
| Preferred Skills | 50 | JD lists any | matched ÷ total |
| Clearance | 0 | JD states one | meets/exceeds (an unspecified "active clearance" counts) |
| Education | 0 | JD states a degree | meets/exceeds |
| Location / Commute | 0 | JD is remote (counts as a match), or names a place and both regions are known | same region |
| Experience | 0 | JD states years | candidate years ≥ required; unknown years read "Unknown" and don't match |
| Certifications | 0 | JD names any | holds them |

```
score = round(W_REQ × reqFill + W_PREF × prefFill)      // 0–100, no clamp
```

Regions are country-namespaced (`US-TX`, `IN-TN`), so the same rule works outside the US. Candidate degree level is read from **Education-section entries only** — a stray "master's" in About or résumé prose can't inflate it. `calibrate()` (a logistic squash) is wired in but **disabled**; raw passes through.

> The backend's location detection is weaker than this worker's, so it drops the Location check on postings that do name a place. `repairBackendLocation` resolves the region locally and adds the weight-0 check back for the card and the locality gate; the score is unchanged.
>
> Current backends send their own weight-0 Experience check. For older ones, `repairBackendExperience` appends it for the card only (shared `experienceBucket` helper). Both repairs, and `sanitizeCategorySkills`, run through `rescoreBackendResult`, which first replays the backend's own categories and leaves the result untouched if that doesn't reproduce the backend's score.

### Step 4 — Label, rationale, breakdown
| Score | Label |
|-------|-------|
| ≥ 80 | Excellent Fit |
| 65–79 | Good Fit |
| 45–64 | Fair Fit |
| < 45 | Poor Fit |

The panel renders two things from one response: the **score ring** and a **Category Breakdown** laid out like the dashboard's View Profile card — Required/Preferred skill rows (sub-score, points earned, fill bar, and a "Show skills" toggle with matched vs missing chips), then a **Checks** block (✓ Meets / ! N of M / ✕ Missing per certification, clearance, education, etc.). The rationale string lists matched required skills (`Matches 4/6 required skills: …`), top preferred, top missing, plus a sentence each for education, clearance, and location whenever the JD states them.

### Auto-scheduling gate
Separate from the composite — a hard pass/fail used to decide whether a candidate can be advanced without review:

```
auto_schedule = score >= 80
                && every required skill matched     (reqFill == 1)
                && every JD-named certification found
                && clearance bucket inactive or fully met
                && location bucket inactive or fully met
```

Certifications are matched whole-word from a 25-entry `CERT_KEYWORDS` list over the candidate's skills, About, certifications, and experience text. A JD naming no certification passes that gate automatically.

### Consistency notes
- The local fallback uses per-device WASM embeddings, so a machine that drops to it can score slightly differently. The backend call retries on 5xx/429/network/timeout and only falls through on a definitive **404** (endpoint not deployed) or a malformed body, to keep every device on the deterministic server path.
- JD descriptions are pre-fetched and cached in-memory after the picker loads, so the first score is instant. Every writer of that cache goes through `jobCacheEntry`, so a warm cache can't lose the location fallbacks.
- **Clearance badges in the picker** ride on that same prefetch. `GET /api/scout/jobs` returns no clearance field — the requirement only exists in the description — so `prefetchJobDescriptions` parses each JD, then `publishJobClearances` merges the labels into the cached job list *by id* (a background revalidate may have replaced it meanwhile) and pushes a `JD_CLEARANCES` message to any open panel, which repaints the list in place. On a warm open the badges come straight from `storage.local` with no wait; on a cold one they appear a moment after the list does.
- The console logs the path taken and the inputs behind it — `[SCOUT] score source: backend|local`, `[SCOUT] résumé skills: N (…)` with the extracted lists, and `[SCOUT] computeScore inputs:` on the local path. Start there when two machines disagree.

> **Known limitations:** `required_years` is parsed but not scored, so depth of experience does not move the number. Off-whitelist skills depend on the JD/résumé writing them as an explicit list — a tool named only in prose is still missed. Skill matches are binary (recency and duration are ignored; JD-side importance is weighted only by mention count). A skills list written with no delimiters at all (`Languages Java Python Go`) yields nothing beyond whitelist hits. Work authorization is available on Dice but not yet used as a gate.

---

## Résumé Handling

- **Manual upload** (LinkedIn or override): the panel parses **PDF** (pdf.js) and **DOCX** (fflate unzip → `word/document.xml`) properly; `.txt` and anything else the picker accepts (`.doc`, `.rtf`, `.odt`) fall back to a raw `file.text()` read. It then fills any blank email/phone, re-scores against the résumé, and sends `resume_b64` to JazzHR.
- **Dice (automatic):** the résumé PDF is fetched and parsed from the profile — no upload needed. Its bytes ride along to JazzHR on **Add to SCOUT** (JazzHR jobs); manual upload still overrides.

### Getting real lines out of a résumé
Every section slicer depends on line boundaries, so text extraction is where résumé scoring lives or dies. Both extractors rebuild real lines rather than flattening the document:

- **PDF** (`pageItemsToText`): pdf.js returns positioned runs, not lines — a single word is routinely split across runs by kerning (`Kub` + `ernetes`) and line breaks exist only in the coordinates. A new line is emitted when the baseline moves or a run starts left of where the last one ended (a column/table-cell jump); a **tab** on a wide same-baseline gap (a column break); a **space** on a real word gap; and **nothing** between two runs of one word.
- **DOCX**: `</w:p>`, `<w:br/>`, `</w:tr>` → newline and `</w:tc>`, `<w:tab/>` → tab **before** tags are stripped. Word splits one word across several `<w:t>` runs and keeps bullets in numbering properties, not in the text, so a naive tag-strip produced a single 40-word "skill".

Section headings are then found by **line position**, with ALL-CAPS used as a fallback only when the extractor returned no line breaks at all. A caps-anywhere test used to end the Skills block early on a row like `CLOUD EXPERIENCE: AWS, Azure, GCP` — every skill below that row was silently dropped.

---

## Getting Started

```bash
git clone https://github.com/vinilnavitas4/scout-chrome-extension.git
cd scout-chrome-extension
```

Load in Chrome:
1. Go to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select this folder

Then open a LinkedIn `/in/` or Dice Talent Search profile and click the floating SCOUT button on the page (or the toolbar icon) to open the side panel.

> The backend base URL lives in `background/service_worker.js`; the Entra tenant/app IDs in `background/auth.js`. Sign in from the panel before scoring.

The embedding model (~23 MB, quantized `Xenova/all-MiniLM-L6-v2`) downloads from the Hugging Face hub on first use and is then served from browser Cache Storage. The offscreen document warms it on load, so the first score doesn't pay the download; until it's ready the panel shows a loading state and clears it on `MODEL_READY`. This only affects the **local** fallback path.

### Distribution (Navitas-only — do not list publicly)
The backend key (`SCOUT_KEY` in `background/service_worker.js`) ships inside the package, so anyone who gets the package can call the Scout API with it, including score overwrite and paid SignalHire lookups. Until per-recruiter auth replaces the shared key, the extension is distributed only to Navitas recruiters:

1. Build the zip: `powershell -ExecutionPolicy Bypass -File scripts/package.ps1`. This removes the localhost host permission and refuses builds with `USE_LOCAL_BACKEND = true`.
2. Partner Center → Edge Add-ons → set **Visibility: Hidden** before submitting. Never choose Public. Hidden keeps it out of search but doesn't restrict who can install it, so don't share the listing link outside Navitas.
3. Navitas IT force-installs it on managed Edge through Intune, using the `ExtensionInstallForcelist` policy with `<store extension ID>;https://edge.microsoft.com/extensionwebstorebase/v1/crx`.
4. Rotate `SCOUT_API_KEY` on the backend and `SCOUT_KEY` here before the first store build. The current key is in git history and in builds already handed out.

### Debugging a score
Debug logging is off by default, and `scripts/package.ps1` refuses to build with it on. For local debugging, set `const DEBUG = true` in `background/service_worker.js` (scoring logs) and/or `var SCOUT_DEBUG = true` in `content_scripts/debug.js` (extraction logs in the page console). Use `debugLog()` / `scoutLog()` rather than `console.log`; the packager rejects bare `console.log` calls. Even in debug mode, never log a whole profile or contact values: use `scoutProfileSummary()`.

Open the service worker console from `chrome://extensions` → **service worker**:

| Log line | Tells you |
|----------|-----------|
| `[SCOUT] score source: backend \| buckets: …` | which path scored, and which buckets were active |
| `[SCOUT] résumé skills: N (X from Skills section, Y from Experience)` | whether the résumé parsed, and exactly what came out of each reader |
| `[SCOUT] computeScore inputs: {…}` | local path only — candidate skills, JD requirements, matched/missing |

If the résumé log shows a healthy count but the panel still marks those skills missing, the score came from the backend and the divergence noted under [Scoring Mechanism](#scoring-mechanism-detailed) is the cause.

---

## Contact

- **Navitas AI Labs** — scout@navitastech.com
