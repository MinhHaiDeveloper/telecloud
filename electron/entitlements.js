// Which features need a Supporter licence, and whether this copy has one: the one place that decides it
// (plans/monetization.md). Today nothing is locked: FEATURES is empty, so has() is true for everything.
//
// A feature is added as  name: { stable: null }  while it is only in betas, and its date once a stable release
// ships it:  name: { stable: '2027-03-01' }.
//   - not in a stable release yet: open in betas (and in development), not in a stable build;
//   - shipped in a stable release: needs a licence, in betas too;
//   - 24 months after that: free for everyone.
// "After" counts from the day this copy was built (buildInfo.json, written by scripts/release.js), never from the
// computer's clock, so moving the clock forward unlocks nothing; the first release built after the date frees it.
//
// A licence key is TC1-<payload>.<signature>: an Ed25519 signature over { v, tier, issued, id, name? }, checked here
// with the public key below. No server, no machine id, any number of computers. A key that leaked is stopped by
// adding its id to revoked.json in the next release. Keys are made with scripts/make-license.mjs.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUBLIC_KEY = crypto.createPublicKey({
  key: Buffer.from('MCowBQYDK2VwAyEAOnQ3TogRs9ZNfg0jIcs9mMfS2ArvNYcZFwnE1H3UYIA=', 'base64'),
  format: 'der',
  type: 'spki',
});
const FREE_AFTER_MONTHS = 24;

/** name: { stable: 'YYYY-MM-DD' | null } */
const FEATURES = {};

const REVOKED = new Set((() => { try { return require('./revoked.json'); } catch { return []; } })());

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** When and for which channel this copy was built; a development run counts as built today, like a beta */
const BUILD = (() => {
  try {
    const b = require('./buildInfo.json');
    if (/^\d{4}-\d{2}-\d{2}$/.test(b.built) && ['beta', 'release'].includes(b.channel)) return b;
  } catch { /* development */ }
  return { built: today(), channel: 'dev' };
})();

const freeAt = (stable) => {
  const [y, m, d] = stable.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1 + FREE_AFTER_MONTHS, d));
  return at.toISOString().slice(0, 10);
};

/** What a key holds, or why it is refused: { ok: true, licence } | { ok: false, reason } */
function readKey(key) {
  const m = /^TC1-([\w-]+)\.([\w-]+)$/.exec(String(key || '').trim());
  if (!m) return { ok: false, reason: 'format' };
  const body = Buffer.from(m[1], 'base64url');
  let good = false;
  try { good = crypto.verify(null, body, PUBLIC_KEY, Buffer.from(m[2], 'base64url')); } catch { /* bad signature bytes */ }
  if (!good) return { ok: false, reason: 'signature' };
  let p;
  try { p = JSON.parse(body.toString('utf8')); } catch { return { ok: false, reason: 'format' }; }
  if (!p || p.v !== 1 || p.tier !== 'supporter' || typeof p.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.issued)) return { ok: false, reason: 'format' };
  if (REVOKED.has(p.id)) return { ok: false, reason: 'revoked' };
  return { ok: true, licence: { tier: p.tier, issued: p.issued, id: p.id, name: typeof p.name === 'string' ? p.name : '' } };
}

/**
 * Is `feature` on, for a copy built on `built` for `channel` with this licence (or none)?
 * Pure, so it can be checked without the app; has() below asks it about this copy.
 */
function decide(feature, { built = BUILD.built, channel = BUILD.channel, licence = null, features = FEATURES } = {}) {
  const f = features[feature];
  if (!f) return { on: true, stage: 'free', freeAt: null };
  if (!f.stable) return { on: channel !== 'release', stage: 'testing', freeAt: null };
  const at = freeAt(f.stable);
  if (built >= at) return { on: true, stage: 'free', freeAt: at };
  return { on: !!licence, stage: 'supporter', freeAt: at };
}

// ---------- this copy's licence, in userData/license.json (kept apart from settings: never exported with them)
let cached;
function licenceFile() { return path.join(require('electron').app.getPath('userData'), 'license.json'); }
function licence() {
  if (cached !== undefined) return cached;
  cached = null;
  try {
    const r = readKey(JSON.parse(fs.readFileSync(licenceFile(), 'utf8')).key);
    if (r.ok) cached = r.licence;
  } catch { /* none */ }
  return cached;
}
// Microsoft Store add-on: asked of Windows once the Store build exists; until then nothing is owned there.
const storeOwned = () => false;

const has = (feature) => decide(feature, { licence: licence() || (storeOwned() ? { tier: 'supporter' } : null) }).on;

function state() {
  const l = licence();
  const features = {};
  for (const name of Object.keys(FEATURES)) features[name] = decide(name, { licence: l || (storeOwned() ? {} : null) });
  return { supporter: l ? { name: l.name, issued: l.issued } : null, channel: BUILD.channel, built: BUILD.built, features };
}

function changed() {
  const { BrowserWindow } = require('electron');
  const s = state();
  BrowserWindow.getAllWindows().forEach(w => { if (!w.isDestroyed()) w.webContents.send('entitlements:changed', s); });
  return s;
}

const { ipcMain } = require('electron');
if (ipcMain) {
  ipcMain.handle('entitlements:get', () => state());
  // a pasted key: kept only when it is good; the answer says why not otherwise (format, signature, revoked)
  ipcMain.handle('license:set', (e, key) => {
    const r = readKey(key);
    if (!r.ok) return { error: r.reason };
    fs.writeFileSync(licenceFile(), JSON.stringify({ key: String(key).trim() }, null, 2));
    cached = r.licence;
    return changed();
  });
  ipcMain.handle('license:clear', () => {
    try { fs.rmSync(licenceFile(), { force: true }); } catch { /* gone */ }
    cached = null;
    return changed();
  });
}

module.exports = { has, state, decide, readKey, freeAt, FEATURES, BUILD };
