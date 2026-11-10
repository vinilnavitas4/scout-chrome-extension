// Debug logging for the content scripts. These run on linkedin.com / dice.com, so
// anything logged lands in the page console next to the site's own scripts —
// candidate data must never go there in a normal build.
//
// SCOUT_DEBUG must be false for any packaged build — scripts/package.ps1 refuses
// to build while it is on. Even with it on, never log a whole profile or contact
// values: use scoutProfileSummary() and log presence ("found"/"none") instead.
//
// It loads ahead of the site scripts (manifest content_scripts, and the panel's
// executeScript fallback in popup.js) into the isolated world they share, which
// the fallback can inject into again, so it must survive running twice:
// var/function declarations only, no const/let.
var SCOUT_DEBUG = false;

function scoutLog(...args) {
  if (SCOUT_DEBUG) console.log(...args);
}

// Counts and flags only — no names, contact details, or free text.
function scoutProfileSummary(p) {
  if (!p) return '(no profile)';
  const n = (v) => (Array.isArray(v) ? v.length : 0);
  return `skills=${n(p.skills)} experience=${n(p.experience)} education=${n(p.education)}` +
         ` certs=${n(p.certifications)} years=${p.experience_years ?? '∅'}` +
         ` email=${p.email ? 'found' : 'none'} phone=${p.phone ? 'found' : 'none'}` +
         ` resume=${(p.resumeText || '').length} chars${p.resumeB64 ? ' +pdf' : ''}` +
         ` clearance=${p.clearance || 'None'}`;
}
