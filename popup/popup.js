const profileCard = document.getElementById('profile-card');
const profileAvatar = document.getElementById('profile-avatar');
const profileName = document.getElementById('profile-name');
const profileTitle = document.getElementById('profile-title');
const profileLoc = document.getElementById('profile-location');
const profileExp = document.getElementById('profile-exp');
const profileEmail = document.getElementById('profile-email');
const profileEmailFound = document.getElementById('profile-email-found');
const emailError = document.getElementById('email-error');
const findEmailWrap = document.getElementById('find-email');
const findEmailBtn = document.getElementById('find-email-btn');
const findEmailStatus = document.getElementById('find-email-status');
let findEmailBusy = false;  // a SignalHire lookup is in flight
const profilePhone = document.getElementById('profile-phone');
const profilePhoneFound = document.getElementById('profile-phone-found');
const sourceBadge = document.getElementById('source-badge');
const jdInput = document.getElementById('jd-input');
const jdToggle = document.getElementById('jd-toggle');
const jdList = document.getElementById('jd-list');
const jdWrap = jdInput.closest('.jd-wrap');
const jdSpinner = document.getElementById('jd-spinner');
const scoreCard = document.getElementById('score-card');
const scoreHeading = document.getElementById('score-heading');
const scoreCircle = document.getElementById('score-circle');
const scoreNumber = document.getElementById('score-number');
const scoreLabel = document.getElementById('score-label');
const scoreRationale = document.getElementById('score-rationale');
const scoreBreakdown = document.getElementById('score-breakdown');
const addBtn = document.getElementById('add-btn');
const overrideBtn = document.getElementById('override-btn');
const updateScoreBtn = document.getElementById('update-score-btn');
const noteModal = document.getElementById('note-modal');
const noteText = document.getElementById('note-text');
const noteError = document.getElementById('note-error');
const noteCancel = document.getElementById('note-cancel');
const noteConfirm = document.getElementById('note-confirm');
const scoutBtn  = document.getElementById('scout-btn');
const statusEl = document.getElementById('status');
const addStatusEl = document.getElementById('add-status');
const resumeUpload = document.getElementById('resume-upload');
const resumeFile = document.getElementById('resume-file');
const resumeName = document.getElementById('resume-name');
const resumeClear = document.getElementById('resume-clear');
const scanJdsBtn = document.getElementById('scan-jds-btn');
const bestfit = document.getElementById('bestfit');
const bestfitStatus = document.getElementById('bestfit-status');
const bestfitList = document.getElementById('bestfit-list');
const bestfitClose = document.getElementById('bestfit-close');
const mainView = document.getElementById('main-view');
const emptyView = document.getElementById('empty-view');
const matchSection = document.getElementById('match-section');
const closeBtn = document.getElementById('close-btn');
const refreshBtn = document.getElementById('refresh-btn');

// Close the side panel. window.close() works in the side panel on recent Chrome;
// the SW fallback (disable → re-enable) covers versions where it's a no-op.
// Per-tab setOptions({enabled:false}) is wrong here: it doesn't close a panel
// opened window-wide via the action click, and it leaves the tab unable to reopen.
closeBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'CLOSE_PANEL' }, () => void chrome.runtime.lastError);
  window.close();
});

// Re-scan: reset state and run the whole pipeline again (profile → JDs → score)
refreshBtn.addEventListener('click', async () => {
  const tab = await getTargetTab();
  const site = siteFor(tab?.url);
  if (!site) return;

  loadJds(selectedJd, true);          // re-fetch JD list + clear SW description cache, keep selection
  startScan(tab.id, site.script, true); // force = bypass content-script extraction cache
});

// Email/phone found on LinkedIn / résumé — used unless the recruiter types a
// manual override into the editable field.
let foundEmail = '';
let foundPhone = '';

// Manual email/phone edits flow straight into the candidate so Add-to-SCOUT and
// the AI call both use the recruiter-entered value. Empty field falls back to
// the found one.
profileEmail.addEventListener('input', () => {
  // Validate on every keystroke so the Add button unlocks the moment the address
  // becomes valid, but don't nag with the error text until the field is blurred.
  validateEmail(emailTouched);
  if (!candidate) return;
  candidate.email = profileEmail.value.trim() || foundEmail;
  saveLastProfile();
  recheckExistingSoon();
});

// A typed email can reveal the candidate is already on the job in SCOUT:
// re-ask once typing pauses. Half-typed emails are skipped — they can't match.
// The cached index answers on the keystroke; the server is asked once typing pauses.
let recheckTimer = 0;
function recheckExistingSoon() {
  clearTimeout(recheckTimer);
  const email = effectiveEmail();
  if (email && !EMAIL_RE.test(email)) return;
  const key = existingKey();
  if (key) matchLocal(key, { job_id: selectedJd, profile_url: linkedinUrl() || candidate.profileUrl || '', email });
  recheckTimer = setTimeout(() => checkExisting(), 600);
}

profileEmail.addEventListener('blur', () => {
  emailTouched = true;
  validateEmail(true);
});

profilePhone.addEventListener('input', () => {
  if (!candidate) return;
  candidate.phone = profilePhone.value.trim() || foundPhone;
  saveLastProfile();
});

let emailTouched = false;  // true once the email field has been edited/flagged
let scoreReady = false;  // true once a score has rendered for the selected JD

// JazzHR rejects candidates without an email, so for JazzHR jobs the Add button
// stays locked until one is present and well-formed (found on the profile or
// typed in). SCOUT-internal jobs never touch JazzHR, so email is optional there —
// but anything typed must still be well-formed.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

// The manual field wins when filled; otherwise the value scraped from the
// profile/résumé is what gets sent.
function effectiveEmail() {
  return (profileEmail.value.trim() || foundEmail || '').trim();
}

// '' when the email is usable, otherwise the message to show the recruiter.
function emailProblem() {
  const email = effectiveEmail();
  if (!email) return isInternalJob() ? '' : 'Email required for JazzHR jobs *';
  if (!EMAIL_RE.test(email)) return 'Enter a valid email address.';
  return '';
}

// Re-checks the email and syncs the inline error + Add button. `showError`
// false validates silently (used while typing before the field is flagged).
function validateEmail(showError = true) {
  const problem = emailProblem();
  const wrap = profileEmail.closest('.input-wrap');
  const flag = !!problem && showError;

  emailError.textContent = flag ? problem : '';
  emailError.classList.toggle('show', flag);
  profileEmail.setAttribute('aria-invalid', problem ? 'true' : 'false');
  if (wrap) wrap.classList.toggle('invalid', flag);

  updateAddButton();
  syncFindEmailBtn();
  return !problem;
}

// ── Find email (SignalHire via the Scout backend) ─────────────────────────────
// Offered only on public LinkedIn /in/ profiles with no email yet — Recruiter
// Lite and Dice have no slug SignalHire can resolve. Each lookup can cost a
// credit, so the button disappears as soon as any email is known.
function syncFindEmailBtn() {
  const show = findEmailBusy || (!effectiveEmail() && !!linkedinUrl());
  findEmailWrap.style.display = show ? 'flex' : 'none';
  findEmailBtn.disabled = findEmailBusy;
  findEmailBtn.textContent = findEmailBusy ? 'Searching…' : 'Find email';
  if (!show) findEmailStatus.textContent = '';
}

const FIND_EMAIL_MESSAGES = {
  not_found: 'No email found for this profile.',
  credits_are_over: 'Out of SignalHire credits.',
  signalhire_not_configured: 'SignalHire is not set up on the server.',
  signalhire_auth: 'SignalHire rejected the API key.',
  bad_profile_url: 'Only public linkedin.com/in/ profiles can be looked up.',
  not_deployed: 'Find email is not deployed on this backend yet.',
  pending: 'Still searching — try again in a minute.',
  timeout_exceeded: 'SignalHire timed out — try again.',
};

findEmailBtn.addEventListener('click', () => {
  const url = linkedinUrl();
  if (!url || findEmailBusy) return;
  findEmailBusy = true;
  findEmailStatus.textContent = '';
  syncFindEmailBtn();

  chrome.runtime.sendMessage({ type: 'FIND_EMAIL', profile_url: url }, (res) => {
    void chrome.runtime.lastError;
    findEmailBusy = false;
    // The recruiter moved to another profile while this was running.
    if (linkedinUrl() !== url) { syncFindEmailBtn(); return; }

    const data = res?.ok ? res.data : null;
    if (data?.email) {
      foundEmail = data.email;
      profileEmailFound.textContent = foundEmail;
      profileEmailFound.href = `mailto:${foundEmail}`;
      profileEmailFound.style.display = 'block';
      if (candidate && !profileEmail.value.trim()) candidate.email = foundEmail;
    }
    if (data?.phone && !foundPhone && !profilePhone.value.trim()) {
      foundPhone = data.phone;
      profilePhoneFound.textContent = foundPhone;
      profilePhoneFound.href = `tel:${foundPhone.replace(/[^\d+]/g, '')}`;
      profilePhoneFound.style.display = 'block';
      if (candidate) candidate.phone = foundPhone;
    }
    if (data?.email || data?.phone) saveLastProfile();

    validateEmail(emailTouched);  // unlocks Add and hides the button once an email is in
    if (data?.email) checkExisting();   // the found email may match a SCOUT candidate
    if (!data?.email) {
      const key = res?.ok ? (data?.status || 'not_found') : (res?.code || '');
      findEmailStatus.textContent = FIND_EMAIL_MESSAGES[key]
        || (res?.error ? `Lookup failed: ${res.error}` : FIND_EMAIL_MESSAGES.not_found);
    }
  });
});

// Candidates below this fit score don't go to JazzHR. The bar itself passes —
// a 60 is addable, a 59 is not.
const MIN_ADD_SCORE = 60;

// Empty when the current score clears the bar (or there is no score yet — the
// scoreReady check handles that case).
function scoreProblem() {
  if (!scoreReady) return '';
  const s = Number(currentScore?.score);
  if (!Number.isFinite(s)) return '';
  return s >= MIN_ADD_SCORE
    ? ''
    : `Score ${s} is below the ${MIN_ADD_SCORE} minimum — this candidate can't be added.`;
}

// Both submit buttons go down together whenever the profile is being replaced
// or the score is being recomputed — the override button is only ever brought
// back by updateAddButton, once a fresh score has actually rendered.
function disableAddButtons() {
  addStatusEl.classList.remove('show');
  addBtn.disabled = true;
  overrideBtn.disabled = true;
  overrideBtn.style.display = 'none';
  updateScoreBtn.disabled = true;
}

// ── Already in SCOUT? ─────────────────────────────────────────────────────────
// After a LinkedIn profile is scored, SCOUT is asked whether that profile is
// already on the selected job. If it is, "Update score" replaces "Add" and
// writes only the new fit score to that one candidate row.
let existingCandidate = null;   // { key, applicant_id, candidate_name, score, scout_url }
let existingCheckSeq = 0;       // discards replies for a JD/profile we've left
let existingCheckedKey = '';    // key already looked up (or in flight) — skips repeats
let existingRetryAt = 0;        // failed lookup: earliest time a re-render may retry it
const EXISTING_RETRY_MS = 30_000;

// Identity the lookup result belongs to — '' when no lookup applies (no JD,
// not LinkedIn, nothing to match on). Email is a query hint, not part of it,
// so typing in the email box doesn't flicker the button.
function existingKey() {
  if (!selectedJd || !candidate || candidateSource() !== 'LinkedIn') return '';
  const url = linkedinUrl() || candidate.profileUrl || '';
  if (!url && !effectiveEmail()) return '';
  return `${selectedJd}|${url}`;
}

function currentExisting() {
  const k = existingKey();
  return k && existingCandidate?.key === k ? existingCandidate : null;
}

// Runs alongside scoring (from requestScore), not after it, so the button is
// ready by the time the score renders. A repeat call for the same JD/profile
// is a no-op unless `force` (e.g. the lookup failed and is being retried).
function checkExisting(force = false) {
  const key = existingKey();
  if (!key) return;
  const email = effectiveEmail();
  // Email is a match hint: a newly typed one must re-ask SCOUT (the candidate
  // may be on the job under that email), so it's in the "already asked" key
  // even though it's not in existingKey().
  const asked = `${key}|${email.toLowerCase()}`;
  // Same question: skip unless a failed lookup's back-off has elapsed, so a
  // backend that keeps failing isn't hit with CHECK_CANDIDATE on every render.
  if (!force && asked === existingCheckedKey && !(existingRetryAt && Date.now() >= existingRetryAt)) return;
  existingCheckedKey = asked;
  existingRetryAt = 0;
  const seq = ++existingCheckSeq;
  const payload = {
    job_id: selectedJd,
    profile_url: linkedinUrl() || candidate.profileUrl || '',
    email,
  };
  // Instant answer from the cached per-job index; the slow server lookup
  // below then confirms or corrects it.
  matchLocal(key, payload, seq);
  chrome.runtime.sendMessage({ type: 'CHECK_CANDIDATE', payload }, (res) => {
    void chrome.runtime.lastError;               // no reply → treat as "not found"
    if (seq !== existingCheckSeq || key !== existingKey()) return;
    if (!res?.ok) {                              // failed — keep Add, retry after back-off
      existingRetryAt = Date.now() + EXISTING_RETRY_MS;
      // An unconfirmed index hit has no id, so Update/View can't work: show Add again.
      if (existingCandidate?.key === key && !existingCandidate.applicant_id) applyExisting(key, null);
      return;
    }
    existingServerSeq = seq;
    const wasExisting = !!existingCandidate;
    applyExisting(key, res.exists ? res : null);
    if (wasExisting && !existingCandidate) addStatusEl.classList.remove('show');  // index was stale
  });
}

let existingServerSeq = 0;   // newest lookup the server answered — a later local reply can't override it

// Local index match. Only a hit is applied: a miss leaves Add showing, which
// is already the default. `seq` (from checkExisting) drops replies that a
// newer lookup or the server's own answer has overtaken.
function matchLocal(key, payload, seq) {
  chrome.runtime.sendMessage({ type: 'MATCH_LOCAL', payload }, (res) => {
    void chrome.runtime.lastError;
    if (!res?.exists || key !== existingKey()) return;
    if (seq != null && (seq !== existingCheckSeq || existingServerSeq >= seq)) return;
    if (seq == null && (payload.email || '') !== effectiveEmail()) return;   // typed on since
    applyExisting(key, res);
  });
}

function applyExisting(key, res) {
  existingCandidate = res
    ? { key, applicant_id: res.applicant_id, candidate_name: res.candidate_name || '', score: res.score ?? null,
        scout_url: res.scout_url || '' }
    : null;
  updateAddButton();
  if (existingCandidate && scoreReady) showExistingNote(existingCandidate);
}

// Warm the selected job's index so the first profile scored on it matches instantly.
function prefetchMatchIndex() {
  if (selectedJd) chrome.runtime.sendMessage({ type: 'PREFETCH_MATCH_INDEX', payload: { job_id: selectedJd } })
    .catch(() => {});
}

// Quiet note under the buttons — no scroll, unlike showAddStatus.
function showExistingNote(ex) {
  const s = ex.score == null ? 'no score on file' : `current score ${ex.score}`;
  addStatusEl.textContent = `Already in SCOUT for this job — ${s}.`;
  addStatusEl.className = 'status info show';
}

updateScoreBtn.addEventListener('click', () => {
  const ex = currentExisting();
  const score = Number(currentScore?.score);
  if (!ex?.applicant_id || !scoreReady || !Number.isFinite(score)) return;
  const key = ex.key;
  updateScoreBtn.disabled = true;
  showAddStatus('Updating score in SCOUT…', 'loading');
  chrome.runtime.sendMessage(
    { type: 'UPDATE_SCORE', payload: { job_id: selectedJd, applicant_id: ex.applicant_id, score,
        score_label: currentScore?.label, rationale: currentScore?.rationale,
        score_categories: currentScore?.categories || undefined } },
    (res) => {
      if (chrome.runtime.lastError && !res) {
        res = { ok: false, error: `Update interrupted (${chrome.runtime.lastError.message}) — check the SCOUT dashboard.` };
      }
      if (key !== existingKey()) return;          // recruiter moved to another JD/profile
      if (res?.ok) {
        const prev = res.previous_score ?? ex.score;
        ex.score = res.score;
        updateScoreBtn.textContent = 'Score updated ✓';
        updateScoreBtn.className = 'btn btn-success';
        updateScoreBtn.disabled = true;
        showAddStatus(prev != null && prev !== res.score
          ? `Score updated in SCOUT: ${prev} → ${res.score}`
          : `Score updated in SCOUT: ${res.score}`, 'ok');
      } else {
        updateAddButton();
        showAddStatus(res?.error || 'Failed to update score.', 'error');
      }
    }
  );
});

// Single gate for the Add button: needs a JD, a finished score above
// MIN_ADD_SCORE, and an email (JazzHR jobs only). Skipped once the candidate has been added
// (button is in its success state).
function updateAddButton() {
  // Candidate already on this job in SCOUT → Update score instead of Add.
  const ex = currentExisting();
  updateScoreBtn.style.display = ex ? 'flex' : 'none';
  if (ex) {
    addBtn.style.display = 'none';
    overrideBtn.style.display = 'none';
    if (ex.scout_url) scoutBtn.href = ex.scout_url;
    scoutBtn.style.display = ex.scout_url ? 'flex' : 'none';
    if (updateScoreBtn.classList.contains('btn-success')) return;
    const s = Number(currentScore?.score);
    const same = Number.isFinite(s) && ex.score != null && Number(ex.score) === s;
    // A cached-index hit has no applicant id until the SCOUT lookup answers.
    updateScoreBtn.disabled = !(scoreReady && Number.isFinite(s)) || same || !ex.applicant_id;
    updateScoreBtn.textContent = same ? 'Score up to date' : 'Update score';
    updateScoreBtn.title = same ? `SCOUT already has score ${s} for this candidate.`
                         : (!ex.applicant_id ? 'Confirming with SCOUT…' : '');
    return;
  }
  addBtn.style.display = '';
  if (addBtn.classList.contains('btn-success')) return;   // keeps the just-added "View in SCOUT"
  scoutBtn.style.display = 'none';                        // left an already-added candidate
  const emailBad = emailProblem();
  const lowScore = scoreProblem();
  const problem = emailBad || lowScore;
  addBtn.disabled = !(selectedJd && scoreReady && !problem);
  addBtn.title = problem && selectedJd && scoreReady ? problem : '';
  // A too-low score is a hard stop rather than something the recruiter can fix
  // in the form, so say it on the button — a disabled button never gets a click
  // to surface a status line, and its tooltip needs a hover to find.
  addBtn.textContent = lowScore ? `Score below ${MIN_ADD_SCORE} — can't add`
                                : 'Add to SCOUT';

  // The override button appears only when the score is the sole thing in the
  // way — a missing/invalid email still has to be fixed in the form first.
  const canOverride = !!(selectedJd && scoreReady && lowScore);
  overrideBtn.style.display = canOverride ? 'flex' : 'none';
  overrideBtn.disabled = !!emailBad;
  overrideBtn.title = emailBad || '';
}

let candidate = null;   // set when profile fetch completes
let selectedJd = null;
let selectedJdTitle = null;
let currentScore = null;
let profilePending = true;   // true while profile fetch is in flight
let scoreVersion = 0;      // incremented on each new score request to discard stale AI responses
let modelReady = false;  // true once offscreen ML model finishes loading
let resumeB64 = '';     // base64-encoded resume file if recruiter attached one
let resumeFileName = '';     // original filename — JazzHR needs it to attach the resume
let resumeMime = '';     // file MIME type, sent alongside the base64
let resumeText = '';     // plain text parsed from the attached resume (for skill re-scoring)

// ── Resume file picker ────────────────────────────────────────────────────────
// PDF.js needs its worker pointed at the bundled local file (CSP forbids remote).
if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.js');
}

resumeFile.addEventListener('change', async () => {
  const file = resumeFile.files[0];
  if (!file) return;
  resumeName.textContent = file.name;
  resumeClear.style.display = 'inline';

  // 1. Base64 + metadata for the backend → JazzHR resume attachment.
  resumeB64 = await fileToB64(file);
  resumeFileName = file.name || 'resume';
  resumeMime = file.type || '';

  // 2. Parse résumé text once — reused for contact fill + skill re-scoring.
  showStatus('Reading résumé…', 'loading');
  try {
    resumeText = await extractResumeText(file);
  } catch (e) {
    console.warn('[SCOUT] résumé parse failed:', e);
    showStatus('Could not read résumé: ' + e.message, 'error');
    setTimeout(() => statusEl.classList.remove('show'), 3000);
    return;
  }

  // Fill only the email/phone LinkedIn left blank.
  fillContactFromResume(resumeText);
  saveLastProfile();   // persist the attachment with the cached profile

  // Re-score with résumé skills folded in (SW unions résumé keywords into
  // candidate skills). Overrides the contact status with the scoring status.
  if (selectedJd && candidate) {
    requestScore(selectedJd);
  }
});

// The file picker is a <label>; clicking it works, Enter/Space does not — wire it
// up so the upload is reachable without a mouse.
document.querySelector('.resume-pick-btn')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); resumeFile.click(); }
});

resumeClear.addEventListener('click', () => {
  resumeB64 = '';
  resumeFileName = '';
  resumeMime = '';
  resumeText = '';
  resumeFile.value = '';
  resumeName.textContent = 'No file chosen';
  resumeClear.style.display = 'none';
  saveLastProfile();   // persist the removal
  // Re-score without the résumé contribution.
  if (selectedJd && candidate) requestScore(selectedJd);
});

function fileToB64(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve((e.target.result.split(',')[1]) || '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

// Fill candidate.email / candidate.phone from already-parsed résumé text, but
// only the field(s) LinkedIn left blank. Never overrides a profile-scraped value.
function fillContactFromResume(text) {
  if (!candidate) return;
  const needEmail = !candidate.email;
  const needPhone = !candidate.phone;
  if (!needEmail && !needPhone) return;            // both present — nothing to fill

  const got = extractContact(text, { email: needEmail, phone: needPhone });
  if (needEmail && got.email) candidate.email = got.email;
  if (needPhone && got.phone) candidate.phone = got.phone;

  renderProfile(candidate);
  saveLastProfile();
}

// Extract plain text from a résumé file by type. PDF → PDF.js, DOCX → fflate
// unzip + tag strip, everything else (txt/doc/rtf/odt) → best-effort raw text.
async function extractResumeText(file) {
  const name = (file.name || '').toLowerCase();
  const ext = name.slice(name.lastIndexOf('.') + 1);

  if (ext === 'pdf' || file.type === 'application/pdf') return extractPdfText(file);
  if (ext === 'docx') return extractDocxText(file);
  return file.text();   // txt + graceful fallback for doc/rtf/odt
}

async function extractPdfText(file) {
  if (!window.pdfjsLib) throw new Error('PDF library not loaded');
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  let out = '';
  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();
    out += pageItemsToText(content.items) + '\n';
  }
  return out;
}

// PDF text comes back as positioned runs, not lines. A single word is routinely
// split across runs by kerning ("Kub" + "ernetes"), and line breaks are implicit
// in the coordinates. Joining every run with a space split those words into junk
// tokens — which is why skills stopped matching once a résumé was attached — and
// flattened each page into one line, so the Skills/Education section slicers had
// no boundaries to work with. Rebuild real lines instead: a new line when the
// baseline moves, a space only when there is a real horizontal gap, and nothing
// at all when two runs are the two halves of one word.
function pageItemsToText(items) {
  let text = '', lastY = null, lastEndX = 0;
  for (const it of items) {
    const s = it.str;
    if (!s) {
      if (it.hasEOL) { text += '\n'; lastY = null; }
      continue;
    }
    const x = it.transform[4];
    const y = it.transform[5];
    const h = Math.abs(it.transform[3]) || 10;   // font size ≈ row height
    // width is missing on some producers — estimate from the glyph count.
    const w = it.width || s.length * h * 0.5;

    if (lastY !== null) {
      if (Math.abs(y - lastY) > h * 0.5) text += '\n';        // baseline moved
      // Same baseline but the run starts left of where the last one ended: the
      // producer jumped to another column / table cell. Without this the two
      // runs were glued into one junk token ("JavaDocker").
      else if (x < lastEndX - h * 0.25)  text += '\n';
      // A wide gap on one baseline is a column break, not a word space — emit a
      // tab so the skills splitter treats the cells as separate entries.
      else if (x - lastEndX > h * 1.5)   text += '\t';
      else if (x - lastEndX > h * 0.25)  text += ' ';         // gap → word break
      // else: adjacent runs of the same word — concatenate with nothing.
    }
    text += s;
    lastY = y;
    lastEndX = x + w;
    // Explicit end-of-line from the producer wins over the geometry heuristics.
    if (it.hasEOL) { text += '\n'; lastY = null; }
  }
  return text;
}

async function extractDocxText(file) {
  if (!window.fflate) throw new Error('DOCX library not loaded');
  const buf = new Uint8Array(await file.arrayBuffer());
  const files = fflate.unzipSync(buf);
  const xml = files['word/document.xml'];
  if (!xml) return '';
  // Stripping every tag to a space flattened the document into a single line and
  // split words apart: Word breaks one word across several <w:t> runs, and a
  // bulleted skills list carries its bullets in numbering properties, not in the
  // text — so the skills block arrived with no separators at all and the reader
  // saw one 40-word "skill". Map the tags that really are boundaries first.
  return fflate.strFromU8(xml)
    .replace(/<\/w:p>|<w:br\s*\/?>|<\/w:tr>/g, '\n')      // paragraph / break / table row
    .replace(/<\/w:tc>|<w:tab\s*\/?>/g, '\t')             // table cell / tab stop
    .replace(/<[^>]+>/g, '')                              // runs of one word rejoin
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')                               // last: don't re-create entities
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

// Pull the first plausible email + phone out of résumé text.
const RESUME_EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;
function extractContact(text, want = { email: true, phone: true }) {
  const t = text || '';
  let email = '';
  let phone = '';

  // Email: first non-LinkedIn address.
  if (want.email) {
    const emails = t.match(new RegExp(RESUME_EMAIL_RE.source, 'g')) || [];
    email = emails.find(e => !/linkedin\.com$/i.test((e.split('@')[1] || ''))) || '';
  }

  // Phone: prefer a number sitting next to a phone label; else first 7–15 digit run.
  if (want.phone) {
    const labeled = t.match(/(?:phone|mobile|tel|cell|contact)[^\d+]{0,15}(\+?\d[\d\s().\-]{6,}\d)/i);
    if (labeled) {
      phone = labeled[1].trim();
    } else {
      for (const c of (t.match(/\+?\d[\d\s().\-]{6,}\d/g) || [])) {
        const digits = (c.match(/\d/g) || []).length;
        if (digits >= 7 && digits <= 15) { phone = c.trim(); break; }
      }
    }
  }
  return { email, phone };
}

// Listen for MODEL_READY from the service worker (relayed from offscreen doc).
// If a score is in progress, update the status message to stop saying "loading model".
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "MODEL_READY") {
    modelReady = true;
    // If we're currently waiting on a score, update the status to the normal message
    if (statusEl.classList.contains('show') && statusEl.textContent.includes('model')) {
      showStatus('Matching profile to JD…', 'loading');
    }
  }

  // Required clearances arrive after the SW has parsed every JD description —
  // the job list itself doesn't carry them. Fold them into the options already
  // on screen and repaint if the picker happens to be open.
  if (message?.type === "JD_CLEARANCES" && message.data) {
    let changed = 0;
    jdOptions = jdOptions.map(o => {
      const clearance = message.data[o.id] || '';
      if (clearance === o.clearance) return o;
      changed++;
      return makeJdOption({ ...o, clearance });
    });
    if (changed && jdWrap.classList.contains('open')) renderJdList(jdQuery);
  }

  // The service worker re-pulled the job list behind a cached answer and it
  // changed — a job was created or closed since the panel opened.
  if (message?.type === "JOBS_UPDATED" && Array.isArray(message.data) && jdOptions.length) {
    applyJobs(message.data, null, true);
  }

  // Dice résumé finished rendering after the first scan → adopt the updated
  // candidate (real email + résumé skills + résumé text) and re-score.
  if (message?.type === "DICE_PROFILE_UPDATED" && message.profile) {
    candidate = message.profile;
    foundEmail = candidate.email || foundEmail;
    foundPhone = candidate.phone || foundPhone;
    renderProfile(candidate);
    saveLastProfile();
    if (selectedJd) requestScore(selectedJd);
  }

  // Floating button clicked. The panel may already be open on a profile the user
  // reached via SPA navigation (no tabs.onUpdated fired), so re-evaluate the
  // active tab now. Clearing lastProfileSlug forces handleActiveTab to re-run the
  // scan/cache path for the current profile instead of deduping it away.
  if (message?.type === "SCOUT_RESCAN") {
    lastProfileSlug = '';
    handleActiveTab();
  }
});

// ── Init + tab watching ───────────────────────────────────────────────────────

let lastProfileSlug = '';   // dedupes rescans across tab events

// Floating-window mode: the SW opens popup.html in a popup-type window with
// ?tabId=<source tab> when sidePanel.open() lacks a gesture. In that window
// "active tab in current window" would be this extension page itself, so all
// tab lookups pin to the tabId from the URL instead.
const pinnedTabId = Number(new URLSearchParams(location.search).get('tabId')) || null;

async function getTargetTab() {
  if (pinnedTabId) {
    try { return await chrome.tabs.get(pinnedTabId); } catch (_) { /* tab closed */ }
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// Supported candidate sources. Returns {source, script, slug} for a profile URL,
// or null when the tab isn't on a recognized profile. `slug` is the canonical
// per-profile identity used to dedupe rescans (full-URL comparison loops because
// the LinkedIn extraction visits /details/skills and /overlay/contact-info
// sub-routes, which fire tabs.onUpdated and must not count as a new profile).
const LINKEDIN_SCRIPTS = ['content_scripts/debug.js', 'content_scripts/linkedin.js', 'content_scripts/linkedin_recruiter.js'];

function siteFor(url) {
  // Recruiter Lite: /talent/.../profile/<id> (full page or slide-in drawer).
  // 'rl:' keeps its ids out of the public-slug namespace in the profile cache.
  const rl = (url || '').match(/linkedin\.com\/talent\/(?:[^?#]*\/)?profile\/([^\/?#]+)/i);
  if (rl) return { source: 'LinkedIn', script: LINKEDIN_SCRIPTS, slug: 'rl:' + rl[1].toLowerCase() };
  const li = (url || '').match(/linkedin\.com\/in\/([^\/?#]+)/i);
  if (li) return { source: 'LinkedIn', script: LINKEDIN_SCRIPTS, slug: li[1].toLowerCase() };
  const dc = (url || '').match(/dice\.com\/employers\/talent-search\/profile\/([0-9a-f-]+)/i);
  if (dc) return { source: 'Dice', script: ['content_scripts/debug.js', 'content_scripts/dice.js'], slug: dc[1].toLowerCase() };
  return null;
}

// JD selection + attached résumé belong to the previous candidate — clear both
// on a profile switch. Not called on the refresh-button rescan, which keeps the
// selected JD (and re-fetches the JD list preserving it).
function clearJdAndResume() {
  selectedJd = null;
  selectedJdTitle = null;
  syncJdInput();
  currentScore = null;
  scoreCard.classList.remove('show');
  resumeUpload.style.display = 'none';

  resumeB64 = '';
  resumeFileName = '';
  resumeMime = '';
  resumeText = '';
  resumeFile.value = '';
  resumeName.textContent = 'No file chosen';
  resumeClear.style.display = 'none';
}

function startScan(tabId, scriptFile, force = false) {
  existingCheckedKey = '';   // fresh scan (incl. Refresh) re-asks SCOUT
  candidate = null;
  currentScore = null;
  profilePending = true;
  scoreReady = false;
  scoreVersion++;

  profileCard.classList.remove('show');
  scoreCard.classList.remove('show');
  scoutBtn.style.display = 'none';
  resetAddButton();
  disableAddButtons();

  refreshBtn.classList.add('spinning');
  showStatus('Reading profile…', 'loading');

  requestProfile(tabId, scriptFile, force);
}

// Sync panel to the active tab: empty state off LinkedIn, auto-scan when a
// (new) profile is showing. Runs at open and on every tab switch/navigation.
async function handleActiveTab() {
  const tab = await getTargetTab();
  if (!tab) return;
  const site = siteFor(tab.url);
  const onProfile = !!site;

  // Off-profile pages keep the last extracted candidate on screen (recruiters
  // navigate away mid-review); the empty state only shows before any extraction.
  if (!onProfile && !candidate) await restoreLastProfile();
  const showMain = onProfile || !!candidate;
  mainView.style.display = showMain ? '' : 'none';
  emptyView.style.display = showMain ? 'none' : 'block';
  if (!showMain) matchSection.style.display = 'none';
  if (!onProfile) return;

  sourceBadge.textContent = site.source;
  matchSection.style.display = 'block';

  if (site.slug !== lastProfileSlug) {
    lastProfileSlug = site.slug;
    clearJdAndResume();
    // Previously scanned profile → restore from cache (keeps manual edits);
    // brand-new profile → fresh scan, which clears the old details first.
    const hit = (await getProfileCache())[site.slug];
    if (hit?.candidate) adoptCachedProfile(hit);
    else startScan(tab.id, site.script);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  loadJds();
  handleActiveTab();
});

// New profile in the same tab (LinkedIn is a SPA — watch url, not just status)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab.active) return;
  if (changeInfo.url || changeInfo.status === 'complete') handleActiveTab();
});

// Switched to a different tab
chrome.tabs.onActivated.addListener(() => handleActiveTab());

// ── Profile loading (with auto-inject fallback) ───────────────────────────────

function requestProfile(tabId, scriptFile, force = false) {
  chrome.tabs.sendMessage(tabId, { action: 'getProfile', force }, (response) => {
    const err = chrome.runtime.lastError;
    // Inject only when no content script is listening. If it IS loaded but the
    // extraction failed, re-injecting throws "Identifier ... already declared".
    if (!err && !response?.profile) {
      onProfileFailed(response?.error ? `Could not read profile: ${response.error}` : 'Could not read profile. Try refreshing the page.');
      return;
    }
    if (err && !/Receiving end does not exist/i.test(err.message || '')) {
      onProfileFailed('Could not read profile. Try refreshing the page.');
      return;
    }
    if (err) {
      chrome.scripting.executeScript(
        { target: { tabId }, files: [].concat(scriptFile) },
        () => {
          if (chrome.runtime.lastError) {
            onProfileFailed('Could not inject script. Try refreshing the page.');
            return;
          }
          setTimeout(() => {
            chrome.tabs.sendMessage(tabId, { action: 'getProfile', force }, (res2) => {
              if (chrome.runtime.lastError || !res2?.profile) {
                onProfileFailed('Could not read profile. Try refreshing the page.');
                return;
              }
              onProfileLoaded(res2.profile);
            });
          }, 300);
        }
      );
      return;
    }
    onProfileLoaded(response.profile);
  });
}

// Per-profile candidate cache for the browser session, keyed by slug. Lets the
// panel restore a previously scanned profile (including manual contact edits)
// when the recruiter returns to it, and survive panel close/reopen. Evicts the
// oldest entries beyond the cap.
const PROFILE_CACHE_MAX = 20;

async function getProfileCache() {
  try {
    const { profileCache } = await chrome.storage.session.get('profileCache');
    return profileCache || {};
  } catch (_) { return {}; }
}

async function saveLastProfile() {
  if (!candidate || !lastProfileSlug) return;
  const cache = await getProfileCache();
  cache[lastProfileSlug] = {
    candidate,
    source: sourceBadge.textContent,
    jdId: selectedJd,
    jdTitle: selectedJdTitle,
    score: currentScore,
    resume: resumeB64
      ? { b64: resumeB64, name: resumeFileName, mime: resumeMime, text: resumeText }
      : null,
    ts: Date.now()
  };
  const slugs = Object.keys(cache);
  if (slugs.length > PROFILE_CACHE_MAX) {
    slugs.sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0));
    for (const s of slugs.slice(0, slugs.length - PROFILE_CACHE_MAX)) delete cache[s];
  }
  try {
    await chrome.storage.session.set({ profileCache: cache, lastSlug: lastProfileSlug });
  } catch (_) { /* storage unavailable — cache is best-effort */ }
}

// Restore the JD selection + attached résumé saved with a cached profile.
function applyCachedExtras(hit) {
  if (hit.jdId) {
    selectedJd = hit.jdId;
    selectedJdTitle = hit.jdTitle || hit.jdId;
    // No-op until the JD list has loaded — loadJds re-applies the selection and
    // syncs the input once the labels exist.
    syncJdInput();
  }
  if (hit.resume?.b64) {
    resumeB64 = hit.resume.b64;
    resumeFileName = hit.resume.name || 'resume';
    resumeMime = hit.resume.mime || '';
    resumeText = hit.resume.text || '';
    resumeName.textContent = resumeFileName;
    resumeClear.style.display = 'inline';
  }
}

// Show the cached score without re-calling the AI; falls back to a re-score
// when a JD was selected but its score never finished.
function renderCachedScore(hit) {
  if (hit.score) {
    currentScore = hit.score;
    renderScore(currentScore, !!(resumeText || candidate?.resumeText));
  } else if (selectedJd) {
    showStatus('Matching profile to selected JD…', 'loading');
    requestScore(selectedJd);
  }
}

// Panel reopened on a non-profile page → bring back the most recent candidate.
async function restoreLastProfile() {
  try {
    const { lastSlug } = await chrome.storage.session.get('lastSlug');
    if (!lastSlug) return;
    const hit = (await getProfileCache())[lastSlug];
    if (!hit?.candidate) return;
    candidate = hit.candidate;
    profilePending = false;
    sourceBadge.textContent = hit.source || '';
    matchSection.style.display = 'block';
    applyCachedExtras(hit);
    renderProfile(candidate);
    renderCachedScore(hit);
  } catch (_) { /* storage unavailable — keep empty state */ }
}

// Returned to an already-scanned profile → show its cached details instead of
// rescanning, then re-score against the selected JD.
function adoptCachedProfile(hit) {
  candidate = hit.candidate;
  currentScore = null;
  profilePending = false;
  scoreReady = false;
  scoreVersion++;

  scoreCard.classList.remove('show');
  scoutBtn.style.display = 'none';
  resetAddButton();

  applyCachedExtras(hit);
  renderProfile(candidate);
  renderCachedScore(hit);   // sets currentScore before the save below
  saveLastProfile();        // refresh ts + lastSlug pointer
}

function onProfileLoaded(profile) {
  candidate = profile;
  profilePending = false;
  refreshBtn.classList.remove('spinning');
  renderProfile(profile);
  saveLastProfile();
  // If user already picked a JD while profile was loading → score now
  if (selectedJd) {
    showStatus('Matching profile to selected JD…', 'loading');
    requestScore(selectedJd);
  }
}

function onProfileFailed(msg) {
  profilePending = false;
  refreshBtn.classList.remove('spinning');
  // Only show error if user has already selected a JD (otherwise silent)
  if (selectedJd) {
    showStatus(msg, 'error');
    disableAddButtons();
  }
}

// ── Profile card ──────────────────────────────────────────────────────────────

// First letter of the first two name words — cheap avatar, no network fetch.
function initialsOf(name) {
  return (name || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0].toUpperCase())
    .join('') || '?';
}

// Years chip. Under a year reads in months ("7 mos exp") — "0.6 yrs exp" looks
// like a parsing failure next to LinkedIn's own "· 7 mos" line.
function formatExperience(years) {
  if (years == null) return '';
  if (years <= 0) return '0 yrs exp';
  if (years < 1) return `${Math.round(years * 12)} mos exp`;
  return `${years} ${years === 1 ? 'yr' : 'yrs'} exp`;
}

function renderProfile(p) {
  profileAvatar.textContent = initialsOf(p.name);
  profileName.textContent = p.name || '—';
  profileTitle.textContent = p.title || '';
  profileLoc.textContent = p.location || '';
  profileExp.textContent = formatExperience(p.experience_years);

  // Email/phone found on LinkedIn/résumé show read-only above; the editable
  // fields stay empty for a manual add/override. candidate.email/.phone default
  // to the found values until the recruiter types one in.
  foundEmail = p.email || '';
  if (foundEmail) {
    profileEmailFound.textContent = foundEmail;
    profileEmailFound.href = `mailto:${foundEmail}`;
    profileEmailFound.style.display = 'block';
  } else {
    profileEmailFound.style.display = 'none';
  }
  profileEmail.value = '';
  findEmailStatus.textContent = '';  // previous profile's lookup result
  // Flag a missing/bad email right away — the recruiter needs to know before
  // picking a JD that the Add button won't unlock without one.
  emailTouched = !!emailProblem();
  validateEmail(emailTouched);

  foundPhone = p.phone || '';
  if (foundPhone) {
    profilePhoneFound.textContent = foundPhone;
    profilePhoneFound.href = `tel:${foundPhone.replace(/[^\d+]/g, '')}`;
    profilePhoneFound.style.display = 'block';
  } else {
    profilePhoneFound.style.display = 'none';
  }
  profilePhone.value = '';

  profileCard.classList.add('show');
  // Clear any "matching" status that was shown while waiting
  if (!selectedJd) statusEl.classList.remove('show');
}

// ── JD combobox ───────────────────────────────────────────────────────────────
// A searchable dropdown, not a <select>: the openings list runs to dozens of
// near-identical titles ("26-5021: Software Developer .Net", "26-5025: Software
// Developer- DevOps", …), so scanning it by eye is the slow path. Typing filters;
// the chevron (or an empty focus) still opens the whole list to browse.

let jdOptions  = [];   // [{ id, title, client, clearance, label, search }] — every open JD
let jdFiltered = [];   // the subset currently rendered
let jdActive   = -1;   // index into jdFiltered that Enter would pick
// The live search text. NOT the same as jdInput.value: opening with the chevron
// leaves the selected JD's label sitting in the field while the query is still
// empty, so a repaint driven off the field would filter down to that one row.
let jdQuery    = '';

function jdOptionById(id) {
  return jdOptions.find(o => o.id === id) || null;
}

// `label` is what the closed input shows; `search` is the haystack typing runs
// against. They differ because a required clearance is worth searching for
// ("show me the TS/SCI roles") without padding the collapsed field with it.
function makeJdOption(jd) {
  const clearance = jd.clearance || '';
  const label = jd.client ? `${jd.title}  ·  ${jd.client}` : jd.title;
  return {
    id: jd.id,
    title: jd.title,
    client: jd.client || '',
    clearance,
    label,
    search: (label + ' ' + clearance).toLowerCase(),
  };
}

// What the closed input shows for the current selection.
function jdDisplayText() {
  const o = jdOptionById(selectedJd);
  if (o) return o.label;
  // Selection restored from the profile cache before the list finished loading —
  // show the cached title rather than leaving the box blank.
  return selectedJd ? (selectedJdTitle || '') : '';
}

// Set the input's visible text without touching the selection or scoring.
function syncJdInput() {
  jdInput.value = jdDisplayText();
}

// Case-insensitive substring over id + title + client + clearance, so "3098",
// "fastapi", "chennai" and "ts/sci" all find the postings they should.
function filterJds(query) {
  const q = query.trim().toLowerCase();
  if (!q) return jdOptions.slice();
  return jdOptions.filter(o => o.search.includes(q));
}

// Render `text` with the matched run of `query` wrapped in <mark>.
function highlight(text, query) {
  const q = query.trim();
  if (!q) return escapeHtml(text);
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at === -1) return escapeHtml(text);
  return escapeHtml(text.slice(0, at)) +
         '<mark>' + escapeHtml(text.slice(at, at + q.length)) + '</mark>' +
         escapeHtml(text.slice(at + q.length));
}

// Stands in for the old "— Choose a JD —" blank option: offered only when there
// is a selection to clear and the list isn't filtered.
const JD_CLEAR = { id: '', title: '— Clear selection —', client: '', label: '', clear: true };

function renderJdList(query) {
  jdQuery = query;
  const matches = filterJds(query);
  jdFiltered = (selectedJd && !query.trim()) ? [JD_CLEAR, ...matches] : matches;
  jdList.innerHTML = '';

  if (jdFiltered.length === 0) {
    const li = document.createElement('li');
    li.className = 'jd-empty';
    li.textContent = jdOptions.length ? 'No matching job openings' : 'No job openings';
    jdList.appendChild(li);
    setJdActive(-1);
    return;
  }

  jdFiltered.forEach((o, i) => {
    const li = document.createElement('li');
    li.className = 'jd-option' + (o.clear ? ' jd-clear' : '');
    li.id = `jd-opt-${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(!o.clear && o.id === selectedJd));
    li.dataset.id = o.id;
    li.innerHTML = o.clear
      ? escapeHtml(o.title)
      : (o.clearance
          ? `<span class="jd-opt-clearance" title="This job requires a ${escapeHtml(o.clearance)} clearance">${escapeHtml(o.clearance)}</span>`
          : '') +
        highlight(o.title, query) +
        (o.client ? `<span class="jd-opt-client">${highlight(o.client, query)}</span>` : '');
    // mousedown, not click: mousedown beats the input's blur, so the option is
    // still in the DOM when the pick runs.
    li.addEventListener('mousedown', (e) => { e.preventDefault(); pickJd(o.id); });
    li.addEventListener('mousemove', () => setJdActive(i));
    jdList.appendChild(li);
  });

  // Preselect the current JD so Enter on an unfiltered list is a no-op rather
  // than a surprise switch to whatever sits at the top.
  const cur = jdFiltered.findIndex(o => !o.clear && o.id === selectedJd);
  setJdActive(cur >= 0 ? cur : 0);
}

function setJdActive(i) {
  jdActive = i;
  [...jdList.querySelectorAll('.jd-option')].forEach((el, idx) => {
    el.classList.toggle('active', idx === i);
  });
  if (i >= 0) {
    jdInput.setAttribute('aria-activedescendant', `jd-opt-${i}`);
    jdList.querySelector(`#jd-opt-${i}`)?.scrollIntoView({ block: 'nearest' });
  } else {
    jdInput.removeAttribute('aria-activedescendant');
  }
}

// Give the list every pixel between the input and the bottom of the panel, so
// opening it shows the whole list rather than a five-row peephole. The old
// native <select> drew its popup outside the panel and could show ~17 rows at
// once; a DOM listbox is clipped by the panel, so the next best thing is to use
// all of it. Falls back to scrolling when even that isn't enough.
const JD_LIST_MIN_H = 180;   // never smaller than this, even on a short panel
const JD_LIST_GAP   = 12;    // breathing room above the panel's bottom edge

function sizeJdList() {
  const below = window.innerHeight - jdInput.getBoundingClientRect().bottom - JD_LIST_GAP;
  jdList.style.maxHeight = Math.max(JD_LIST_MIN_H, Math.floor(below)) + 'px';
}

function openJdList(query = '') {
  if (jdInput.disabled) return;
  jdWrap.classList.add('open');
  jdInput.setAttribute('aria-expanded', 'true');
  renderJdList(query);
  sizeJdList();
}

// The panel is resizable, and the input's position shifts as cards above it
// render — re-measure rather than trusting the height from open time.
window.addEventListener('resize', () => {
  if (jdWrap.classList.contains('open')) sizeJdList();
});

// Closing always restores the selected JD's label — a half-typed query must
// never be left sitting in the box looking like a selection.
function closeJdList() {
  jdWrap.classList.remove('open');
  jdInput.setAttribute('aria-expanded', 'false');
  jdInput.removeAttribute('aria-activedescendant');
  setJdActive(-1);
  syncJdInput();
}

function pickJd(id) {
  closeJdList();
  if (id === selectedJd) return;   // re-picking the same JD must not re-score
  applyJdSelection(id);
  syncJdInput();
}

function loadJds(preserveId, fresh) {
  jdSpinner.classList.add('show');
  jdWrap.classList.add('loading');
  jdInput.disabled = true;
  jdToggle.disabled = true;
  jdInput.placeholder = 'Loading jobs…';

  chrome.runtime.sendMessage({ type: 'GET_JDS', fresh: !!fresh }, (res) => {
    jdSpinner.classList.remove('show');
    jdWrap.classList.remove('loading');
    if (!res?.ok) {
      jdOptions = [];
      jdInput.placeholder = 'Failed to load jobs';
      return;
    }
    applyJobs(res.data, preserveId);
  });
}

// Put a job list on screen, keeping the current selection when it is still in
// the list. Used by the first load and by every later refresh, so a job
// created while the panel is open simply appears. `quiet` refreshes happen
// behind the recruiter's back, so they never drop the JD being worked on.
function applyJobs(jobs, preserveId, quiet = false) {
  // Clearance badges arrive separately (JD_CLEARANCES); a refreshed list that
  // does not carry them yet keeps the ones already on screen.
  const prevClearance = Object.fromEntries(jdOptions.map(o => [o.id, o.clearance]));
  jdOptions = jobs.map(j => makeJdOption(
    j.clearance || !prevClearance[j.id] ? j : { ...j, clearance: prevClearance[j.id] }));
  jdInput.disabled = false;
  jdToggle.disabled = false;
  jdInput.placeholder = 'Search or select a job…';

  // Re-apply the selection: explicit preserveId (refresh button) or a JD
  // restored from the profile cache before the list finished loading.
  const keep = preserveId || selectedJd;
  if (keep) {
    if (jdOptionById(keep)) {
      selectedJd = keep;
      selectedJdTitle = jdOptionById(keep).title;
      prefetchMatchIndex();
    } else if (!quiet) {
      // JD no longer exists on the backend — clear stale selection
      selectedJd = null;
      selectedJdTitle = null;
    }
  }
  // Leave the box alone while the recruiter is typing a search into it.
  if (!(quiet && jdWrap.classList.contains('open'))) syncJdInput();
  if (jdWrap.classList.contains('open')) renderJdList(jdQuery);
}

// Coming back to the panel (after creating a job on the dashboard, say) asks
// for the list again. The service worker answers from its cache at once and
// revalidates behind it, pushing JOBS_UPDATED if anything changed — no spinner.
// Focus and visibility events fire in bursts (every click back into the panel),
// so the re-check runs at most once per JD_QUIET_REFRESH_MS; a newly created
// job still shows within that window, and JOBS_UPDATED covers the rest.
const JD_QUIET_REFRESH_MS = 30 * 1000;
let lastQuietRefresh = 0;
function refreshJdsQuietly() {
  if (!jdOptions.length) return; // first load still in flight or failed — loadJds owns that
  if (Date.now() - lastQuietRefresh < JD_QUIET_REFRESH_MS) return;
  lastQuietRefresh = Date.now();
  chrome.runtime.sendMessage({ type: 'GET_JDS', quiet: true }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) return;
    applyJobs(res.data, null, true);
  });
}
window.addEventListener('focus', refreshJdsQuietly);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshJdsQuietly();
});

// ── Combobox interaction ──────────────────────────────────────────────────────

// The chevron is the only thing that opens the full list — clicking into the
// field just puts a cursor there. The existing text is selected on focus so the
// first keystroke replaces the label instead of appending to it.
jdInput.addEventListener('focus', () => { jdInput.select(); });

// Typing searches. Clearing the box ends the search outright rather than
// falling back to the full list — browsing everything is the chevron's job, so
// an empty field means "never mind" and the picker closes.
jdInput.addEventListener('input', () => {
  const q = jdInput.value;
  if (!q.trim()) { closeJdList(); return; }
  if (!jdWrap.classList.contains('open')) openJdList(q);
  else renderJdList(q);
});

jdInput.addEventListener('keydown', (e) => {
  const open = jdWrap.classList.contains('open');
  switch (e.key) {
    case 'ArrowDown':
    case 'ArrowUp': {
      e.preventDefault();
      if (!open) { openJdList(''); return; }
      if (!jdFiltered.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = (jdActive + step + jdFiltered.length) % jdFiltered.length;
      setJdActive(next);
      break;
    }
    case 'Home':
      if (open && jdFiltered.length) { e.preventDefault(); setJdActive(0); }
      break;
    case 'End':
      if (open && jdFiltered.length) { e.preventDefault(); setJdActive(jdFiltered.length - 1); }
      break;
    case 'Enter':
      if (open && jdActive >= 0 && jdFiltered[jdActive]) {
        e.preventDefault();
        pickJd(jdFiltered[jdActive].id);
      }
      break;
    case 'Escape':
      if (open) { e.stopPropagation(); closeJdList(); }
      break;
    case 'Tab':
      if (open) closeJdList();
      break;
  }
});

// Blur closes — but a click on an option fires mousedown first, so the pick has
// already run by the time we get here.
jdInput.addEventListener('blur', () => {
  if (jdWrap.classList.contains('open')) closeJdList();
});

jdToggle.addEventListener('mousedown', (e) => {
  e.preventDefault();               // keep focus off the button
  if (jdWrap.classList.contains('open')) { closeJdList(); jdInput.focus(); }
  else { jdInput.focus(); jdInput.select(); openJdList(''); }
});

// Selecting a JD — the work that used to hang off the <select>'s change event.
function applyJdSelection(jdId) {
  if (!jdId) {
    // Cleared. The old <select> left selectedJd pointing at the JD the recruiter
    // had just deselected; drop it so the Add gate and the saved profile agree
    // with what the box shows.
    selectedJd = null;
    selectedJdTitle = null;
    scoreCard.classList.remove('show');
    scoreReady = false;
    disableAddButtons();
    currentScore = null;
    scoreVersion++;
    statusEl.classList.remove('show');
    saveLastProfile();
    return;
  }

  selectedJd = jdId;
  selectedJdTitle = jdOptionById(jdId)?.title || jdId;
  prefetchMatchIndex();
  scoreCard.classList.remove('show');
  scoreReady = false;
  disableAddButtons();
  // Email is required for JazzHR jobs only — refresh the inline error now the
  // job type may have changed (buttons stay down until the new score renders).
  validateEmail(emailTouched);
  saveLastProfile();

  if (candidate) {
    // Profile already loaded — score immediately
    requestScore(jdId);
  } else if (profilePending) {
    // Profile still loading — show holding message, score fires in onProfileLoaded
    showStatus('Reading profile… will score when ready.', 'loading');
  } else {
    // Profile fetch already failed
    showStatus('Could not read profile. Try refreshing the page.', 'error');
  }
}

// ── Score ─────────────────────────────────────────────────────────────────────

// Ask the service worker for a score. No reply at all (`res` undefined) means
// the worker was stopped or restarted mid-request and the message port closed
// — try once more, since a fresh worker answers fine. What reaches the callback
// always carries a readable error instead of "unknown error".
function sendScoreMessage(message, callback, retried = false) {
  chrome.runtime.sendMessage(message, (res) => {
    const lastErr = chrome.runtime.lastError?.message;
    if (res) { callback(res); return; }
    if (!retried && !/context invalidated/i.test(lastErr || '')) {
      setTimeout(() => sendScoreMessage(message, callback, true), 300);
      return;
    }
    callback({
      ok: false,
      error: /context invalidated/i.test(lastErr || '')
        ? 'the extension was reloaded — close and reopen this panel'
        : (lastErr || 'no reply from the extension background — close and reopen this panel'),
    });
  });
}

function requestScore(jdId) {
  scoreVersion++;
  const version = scoreVersion;

  scoreReady = false;
  disableAddButtons();
  scoreCard.classList.remove('show');
  // Wipe the previous JD's breakdown so nothing stale shows during the re-score.
  if (scoreBreakdown) scoreBreakdown.innerHTML = '';
  showStatus(modelReady ? 'Matching profile to JD…' : 'Loading AI model (first time only)…', 'loading');
  // Ask SCOUT "already on this job?" in parallel with scoring, not after it.
  checkExisting();

  // Prefer a manually-attached résumé; otherwise fall back to the résumé text
  // scraped from the profile (Dice profiles embed the candidate's résumé).
  const effectiveResume = resumeText || candidate?.resumeText || '';

  sendScoreMessage(
    { type: 'GET_SCORE', payload: { jd_id: jdId, candidate, resume_text: effectiveResume || undefined } },
    (res) => {
      if (version !== scoreVersion) return; // stale — user changed JD
      statusEl.classList.remove('show');
      if (!res?.ok) { showStatus('Score failed — ' + (res?.error || 'unknown error'), 'error'); return; }
      currentScore = res.data;
      renderScore(currentScore, !!effectiveResume);
      saveLastProfile();
    }
  );
}

function renderScore(data, updated = false) {
  const { score, label, rationale } = data;
  // "Updated Score" heading appears once a résumé has folded skills into the score.
  if (scoreHeading) scoreHeading.style.display = updated ? 'block' : 'none';
  // null = the JD gave nothing to score against (service worker notScored).
  const none = score == null;
  scoreNumber.textContent = none ? '—' : score;
  scoreLabel.textContent = label;
  scoreRationale.textContent = rationale;

  scoreCircle.className = 'score-circle';
  const tone = none ? 'none' : score >= 80 ? 'excellent' : score >= 65 ? 'good' : score >= 45 ? 'fair' : 'poor';
  scoreCircle.classList.add(tone);
  // Drives the conic-gradient progress ring in popup.css.
  scoreCircle.style.setProperty('--pct', Math.max(0, Math.min(100, Number(score) || 0)));

  renderBreakdown(data.categories);

  scoreCard.classList.add('show');
  resumeUpload.style.display = 'block';
  scoreReady = true;
  resetAddButton();          // enables the button only if the email is valid too
  validateEmail(emailTouched);
  // Already on this job in SCOUT? Swaps Add for "Update score" when it is.
  if (currentExisting()) showExistingNote(currentExisting());
  checkExisting();
}

// Doc §3.4 — per-category breakdown, mirroring the dashboard's ScoreBreakdown
// (scout-service CandidateDetail.tsx). Only the categories the JD actually specifies
// are shown.
function renderBreakdown(categories) {
  if (!scoreBreakdown) return;
  if (!categories || !categories.length) { scoreBreakdown.innerHTML = ''; return; }

  const isSkill = c => c.key === 'required' || c.key === 'preferred';
  const active = categories.filter(c => c.active && isSkill(c));
  // Only the skill buckets carry weight (required 50 / preferred 50, or required
  // 100 when the JD lists no preferred skills). Points are shown as a share of the
  // active skill weights, so old backends sending 35/15 still add up to the ring.
  const totalWeight = active.reduce((s, c) => s + (c.weight || 0), 0) || 1;

  const rows = active.map(c => {
    const pct = Math.round((c.fill || 0) * 100);
    const tone = pct >= 100 ? 'excellent' : pct >= 60 ? 'good' : pct >= 30 ? 'fair' : 'poor';
    const m = (c.matched || []).length, t = m + (c.missing || []).length;
    const detail = `<span class="cat-detail">${m}/${t}</span>`;
    // Points this category put into the 100-point total, out of the most it could.
    // Round each column off the true renormalized share (maxRaw), never off an
    // already-rounded value — double-rounding drifts the earned total off the ring.
    const maxRaw = ((c.weight || 0) / totalWeight) * 100;
    const maxPoints = Math.round(maxRaw);
    const points = Math.round(maxRaw * (c.fill || 0));
    const chips = (c.matched || []).map(s => `<span class="skill-chip matched">${escapeHtml(s)}</span>`).join('') +
      (c.missing || []).map(s => `<span class="skill-chip missing" title="Missing">${escapeHtml(s)}</span>`).join('');
    // Native <details> toggles without a listener; CSS swaps Show/Hide text.
    const skills = chips
      ? `<details class="cat-skills"><summary><span class="show">Show skills</span><span class="hide">Hide skills</span></summary><div class="skill-chips">${chips}</div></details>`
      : '';
    return `
      <div class="cat-row">
        <div class="cat-head">
          <span class="cat-name">${escapeHtml(c.name)}</span>
          <span class="cat-score ${tone}">${pct}%</span>
        </div>
        <div class="cat-bar"><div class="cat-bar-fill ${tone}" style="width:${pct}%"></div></div>
        <div class="cat-foot">
          <span class="cat-points ${tone}">${points}<span class="cat-points-max">/${maxPoints} pts</span></span>
          ${detail}
        </div>
        ${skills}
      </div>`;
  }).join('');

  // Non-skill checks: pass/fail, no points. Same verdicts as the dashboard.
  const checks = categories.filter(c => c.active && !isSkill(c));
  const checkRows = checks.map(c => {
    const certs = c.key === 'certifications';
    // Certifications can be partly met (some groups held); the rest are all-or-nothing.
    const held = certs && c.detected && c.detected !== 'None' ? c.detected.split(', ') : [];
    const total = held.length + (c.missing || []).length;
    // `match` is missing on old backends, so fall back to fill.
    const match = c.match ?? (c.fill || 0) >= 1;
    const [tone, icon, verdict] = match ? ['excellent', '✓', 'Meets']
      : held.length ? ['fair', '!', `${held.length} of ${total}`]
      : ['poor', '✕', 'Missing'];
    const foot = certs
      ? [held.length ? `Has ${held.join(', ')}` : 'Has none',
         (c.missing || []).length ? `Missing ${c.missing.join(', ')}` : ''].filter(Boolean).join(' · ')
      : `${c.detected ?? 'Unknown'} · needs ${c.required ?? 'None'}`;
    return `
      <div class="cat-check">
        <span class="cat-check-icon ${tone}" aria-hidden="true">${icon}</span>
        <div class="cat-check-body">
          <div class="cat-head">
            <span class="cat-name">${escapeHtml(c.name)}</span>
            <span class="cat-pill ${tone}">${verdict}</span>
          </div>
          <span class="cat-detail">${escapeHtml(foot)}</span>
        </div>
      </div>`;
  }).join('');
  const checksHtml = checkRows ? `<div class="cat-checks-head">Checks</div>${checkRows}` : '';

  // Collapsible so the score + rationale stay above the fold on short panels.
  scoreBreakdown.innerHTML =
    `<details class="report-section" open>` +
    `<summary class="report-summary">Category Breakdown</summary>` +
    `<div class="report-body">${rows}${checksHtml}</div>` +
    `</details>`;
}

// ── Cross-JD fit check ────────────────────────────────────────────────────────
// Scores the candidate against every JD in the background (service worker),
// then surfaces the best-fit JD (and the rest, high→low).
scanJdsBtn.addEventListener('click', () => {
  if (!candidate) { showStatus('Profile not loaded yet — wait and try again.', 'error'); return; }

  scanJdsBtn.disabled = true;
  bestfit.style.display = 'block';
  bestfitList.innerHTML = '';
  bestfitStatus.textContent = 'Scoring against all JDs…';

  const effectiveResume = resumeText || candidate?.resumeText || '';
  sendScoreMessage(
    { type: 'SCORE_ALL', payload: { candidate, resume_text: effectiveResume || undefined } },
    (res) => {
      scanJdsBtn.disabled = false;
      if (!res?.ok) { bestfitStatus.textContent = 'Failed — ' + (res?.error || 'unknown error'); return; }
      renderBestFit(res.data);
    }
  );
});

// Dismiss the results panel — the button stays available to re-run the check.
bestfitClose.addEventListener('click', () => {
  bestfit.style.display = 'none';
  bestfitList.innerHTML = '';
  bestfitStatus.textContent = '';
});

function renderBestFit(list) {
  if (!list || !list.length) { bestfitStatus.textContent = 'No JDs scored.'; return; }
  const best = list[0];
  bestfitStatus.innerHTML =
    `Best fit: <strong>${escapeHtml(best.title)}</strong> — ${best.score}/100 (${escapeHtml(best.label)})`;

  bestfitList.innerHTML = '';
  list.slice(0, 3).forEach((jd, i) => {
    const cls = jd.score >= 80 ? 'excellent' : jd.score >= 65 ? 'good' : jd.score >= 45 ? 'fair' : 'poor';
    const label = jd.title + (jd.client ? ' · ' + jd.client : '');
    const row = document.createElement('div');
    row.className = 'bestfit-row' + (i === 0 ? ' top' : '');
    // Rows act as buttons — reachable by keyboard, not just mouse.
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.title = `Score ${label}`;
    row.innerHTML =
      `<span class="bestfit-score ${cls}">${jd.score}</span>` +
      `<span class="bestfit-title">${escapeHtml(label)}</span>`;
    // Click a row → select that JD in the dropdown and score it normally.
    const pick = () => {
      if (jd.id === selectedJd) return;
      applyJdSelection(jd.id);
      syncJdInput();
    };
    row.addEventListener('click', pick);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    });
    bestfitList.appendChild(row);
  });
}

// ── Add to SCOUT → backend API ────────────────────────────────────────────────

// Where the profile was sourced from, in the canonical form the backend stamps
// onto the JazzHR applicant and the SCOUT dashboard row. Content scripts tag the
// candidate ('linkedin' / 'dice'); the badge is the fallback for cached profiles
// scraped before that tag existed.
function candidateSource() {
  const raw = (candidate?.source || sourceBadge.textContent || '').trim().toLowerCase();
  if (raw.startsWith('linkedin')) return 'LinkedIn';
  if (raw.startsWith('dice'))     return 'Dice.com';
  return sourceBadge.textContent || '';
}

// Canonical LinkedIn profile URL for LinkedIn-sourced candidates, '' otherwise.
// Rebuilt from the slug so subpage routes (/details/skills, /overlay/contact-info)
// and locale variants all land as https://www.linkedin.com/in/<slug>/.
function linkedinUrl() {
  if (candidateSource() !== 'LinkedIn') return '';
  const m = (candidate?.profileUrl || '').match(/linkedin\.com\/in\/([^\/?#]+)/i);
  // Recruiter Lite scans are keyed by a Recruiter id, not a public slug — no
  // slug fallback there; the URL is sent only when the profile exposed it.
  const slug = m ? m[1] : (candidate?.recruiter ? '' : lastProfileSlug);
  return slug ? `https://www.linkedin.com/in/${slug}/` : '';
}

addBtn.addEventListener('click', () => {
  if (!readyToSubmit()) return;
  // Fit-score floor — last line of defence behind the disabled button. The
  // override path below is the only way past it.
  const lowScore = scoreProblem();
  if (lowScore) {
    showAddStatus(lowScore, 'error');
    return;
  }
  submitCandidate();
});

// Shared guards for both submit paths. Returns false (and explains why) when the
// candidate can't be sent regardless of score.
function readyToSubmit() {
  if (!candidate) {
    showAddStatus('Profile not loaded yet — wait and try again.', 'error');
    return false;
  }
  if (!selectedJd) {
    showAddStatus('Please select a Job Description first.', 'error');
    return false;
  }
  // JazzHR jobs need an email — last line of defence behind the disabled button.
  const problem = emailProblem();
  if (problem) {
    emailTouched = true;
    validateEmail(true);
    showAddStatus(problem, 'error');
    profileEmail.focus();
    return false;
  }
  return true;
}

// ── Below-threshold override ──────────────────────────────────────────────────
// The score gate is a floor, not a wall: a recruiter can still add, but only
// with a written reason, which rides along to the SCOUT candidate timeline.
const MIN_NOTE_LEN = 10;

overrideBtn.addEventListener('click', () => {
  if (!readyToSubmit()) return;
  noteError.textContent = '';
  noteText.classList.remove('invalid');
  noteText.value = '';
  noteModal.style.display = 'flex';
  noteText.focus();
});

function closeNoteModal() {
  noteModal.style.display = 'none';
  overrideBtn.focus();
}

noteCancel.addEventListener('click', closeNoteModal);

// Click the backdrop (not the card) to dismiss.
noteModal.addEventListener('click', (e) => { if (e.target === noteModal) closeNoteModal(); });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && noteModal.style.display === 'flex') closeNoteModal();
});

noteText.addEventListener('input', () => {
  if (noteText.value.trim().length >= MIN_NOTE_LEN) {
    noteError.textContent = '';
    noteText.classList.remove('invalid');
  }
});

noteConfirm.addEventListener('click', () => {
  const note = noteText.value.trim();
  if (note.length < MIN_NOTE_LEN) {
    noteError.textContent = `Please give a reason (at least ${MIN_NOTE_LEN} characters).`;
    noteText.classList.add('invalid');
    noteText.focus();
    return;
  }
  if (!readyToSubmit()) return;      // e.g. the email was cleared while the modal was open
  closeNoteModal();
  submitCandidate(note);
});

// Builds the payload and posts it. `overrideNote` is set only on the
// below-threshold path; the backend records it on the candidate timeline.
function submitCandidate(overrideNote = '') {
  // Manual upload wins; otherwise attach the résumé scraped from the profile
  // (Dice candidates carry the résumé PDF bytes on the candidate) so JazzHR gets
  // the résumé without a separate upload.
  const rB64 = resumeB64 || candidate.resumeB64 || '';
  const rName = resumeB64 ? resumeFileName : (candidate.resumeName || 'resume.pdf');
  const rMime = resumeB64 ? resumeMime : (candidate.resumeMime || 'application/pdf');

  const liUrl = linkedinUrl();
  const payload = {
    job_id: selectedJd,
    job_title: selectedJdTitle || '',
    candidate_source: candidateSource(),
    linkedin_url: liUrl || undefined,
    resume_b64: rB64 || undefined,
    resume_name: rB64 ? rName : undefined,
    resume_mime: rB64 ? rMime : undefined,
    // Only present on the override path — the reason, plus the score it was
    // overridden at (kept so the timeline entry survives a later re-score).
    override_note: overrideNote || undefined,
    override_score: overrideNote ? currentScore?.score : undefined,
    candidate: {
      name: candidate.name,
      title: candidate.title,
      location: candidate.location,
      skills: candidate.skills,
      experience_years: candidate.experience_years,
      profileUrl: candidate.profileUrl,
      linkedin_url: liUrl || undefined,
      email: effectiveEmail(),
      phone: normalizePhone(candidate.phone),
      experience: candidate.experience || [],
      about: candidate.about || '',
      education: candidate.education || [],
      certifications: candidate.certifications || [],
      endorsements: candidate.endorsements || {},
      openToWork: candidate.openToWork || false,
      source: candidateSource(),
      score: currentScore?.score,
      score_label: currentScore?.label,
      rationale: currentScore?.rationale,
      // The breakdown behind `score` — the dashboard timeline redraws this card.
      score_categories: currentScore?.categories || undefined,
    }
  };

  addBtn.disabled = true;
  overrideBtn.disabled = true;
  scoutBtn.style.display = 'none';
  showAddStatus('Adding to SCOUT…', 'loading');

  chrome.runtime.sendMessage({ type: 'ADD_CANDIDATE', payload }, (res) => {
    // Panel/SW channel dropped (SW restarted mid-request) — say so rather than
    // leaving the spinner up with no outcome.
    if (chrome.runtime.lastError && !res) {
      res = { ok: false, error: `Add interrupted (${chrome.runtime.lastError.message}) — check the SCOUT dashboard before retrying.` };
    }
    addStatusEl.classList.remove('show');
    if (res?.ok) {
      // JazzHR jobs are also added to their JazzHR job server-side.
      addBtn.textContent = 'Added to SCOUT ✓';
      addBtn.className = 'btn btn-success';
      addBtn.title = '';
      overrideBtn.style.display = 'none';   // the add already happened
      resumeUpload.style.display = 'none';
      existingCheckedKey = '';              // now on the job — a re-score must look it up again
      if (res.scout_url) {
        scoutBtn.href = res.scout_url;
        scoutBtn.style.display = 'flex';
      }
    } else if (/^duplicate_/.test(res?.code || '') && res.existing_applicant_id && existingKey()) {
      // Already on this job (lookup missed or raced) — offer Update score instead.
      existingCandidate = { key: existingKey(), applicant_id: res.existing_applicant_id,
                            candidate_name: res.candidate_name || '', score: res.existing_score ?? null,
                            scout_url: res.scout_url || '' };
      updateAddButton();
      showAddStatus('Already in SCOUT for this job — use Update score to refresh the score.', 'info');
    } else {
      updateAddButton();
      showAddStatus(res?.error || 'Failed to add.', 'error');
    }
  });
}

function resetAddButton() {
  addBtn.textContent = 'Add to SCOUT';
  addBtn.className = 'btn btn-primary';
  updateScoreBtn.className = 'btn btn-primary';
  updateAddButton();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function showStatus(msg, type) {
  statusEl.textContent = msg;
  statusEl.className = `status ${type} show`;
}

// Same, for the add flow: rendered under the Add buttons and scrolled into view,
// since the recruiter is at the bottom of the report when they click.
function showAddStatus(msg, type) {
  addStatusEl.textContent = msg;
  addStatusEl.className = `status ${type} show`;
  addStatusEl.scrollIntoView({ block: 'nearest' });
}

// SCOUT-native (SCT-…) jobs never go to JazzHR — ids are int_….
function isInternalJob() {
  return String(selectedJd || '').startsWith('int_');
}

// Clean a phone string for the backend/JazzHR: drop "(Mobile)" tags and any
// punctuation/spacing, keep digits and a leading +. Empty if no digits.
function normalizePhone(s) {
  if (!s) return '';
  const t = String(s).replace(/\((mobile|home|work|cell)\)/ig, '').trim();
  const hasPlus = /^\s*\+/.test(t);
  const digits = t.replace(/\D/g, '');
  return digits ? (hasPlus ? '+' : '') + digits : '';
}
