// Supporter licence keys: made here, checked offline by electron/entitlements.js.
//
//   node scripts/make-license.mjs init                 make the key pair (once); prints the public key for entitlements.js
//   node scripts/make-license.mjs [--name "Hai"]       a new key (the name is optional, shown as "Supporter: Hai")
//   node scripts/make-license.mjs show <key>           what a key holds, its id for electron/revoked.json
//
// The private key never goes in the repo. It lives in %USERPROFILE%\.telecloud-license\ (or TELECLOUD_LICENSE_KEY,
// the path to the .pem): keep a copy offline. Lost, no new keys can be made for the copies already out there.
// A key holds { v, tier, issued, id, name? }: no email, no machine, nothing else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const DIR = path.join(os.homedir(), '.telecloud-license');
const PRIVATE = process.env.TELECLOUD_LICENSE_KEY || path.join(DIR, 'supporter-private.pem');
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fail = (msg) => { console.error(msg); process.exit(1); };

const [cmd, ...rest] = process.argv.slice(2);
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

if (cmd === 'init') {
  if (fs.existsSync(PRIVATE)) fail(`${PRIVATE} already exists. Keys made with it would stop working if it were replaced.`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(PRIVATE), { recursive: true });
  fs.writeFileSync(PRIVATE, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  console.log(`Private key: ${PRIVATE}  (keep a copy offline, never in git)\nPublic key for electron/entitlements.js:\n${pub}`);
} else if (cmd === 'show') {
  const m = /^TC1-([\w-]+)\.([\w-]+)$/.exec((rest[0] || '').trim());
  if (!m) fail('Not a TeleCloud key (TC1-…).');
  console.log(JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')));
} else if (!cmd || cmd.startsWith('--')) {
  if (!fs.existsSync(PRIVATE)) fail(`No private key at ${PRIVATE}. Run "node scripts/make-license.mjs init" first.`);
  const name = flag('--name');
  if (name !== undefined && (!name.trim() || name.length > 40)) fail('--name: 1 to 40 characters.');
  const d = new Date();
  const issued = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const payload = { v: 1, tier: 'supporter', issued, id: crypto.randomBytes(8).toString('hex'), ...(name ? { name: name.trim() } : {}) };
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = crypto.sign(null, body, crypto.createPrivateKey(fs.readFileSync(PRIVATE)));
  console.log(`TC1-${b64url(body)}.${b64url(sig)}`);
  console.error(`id ${payload.id} (to revoke it: add the id to electron/revoked.json)`);
} else {
  fail('Usage: make-license.mjs init | [--name "…"] | show <key>');
}
