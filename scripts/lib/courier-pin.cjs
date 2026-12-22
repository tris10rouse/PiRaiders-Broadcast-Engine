'use strict';
// Q-072: the courier's core is copied into vendor/courier/ and never edited in place (the courier's docs/PLAN.md
// decision C, as the courier pins the Engine's exchange code). Every file there is listed in vendor/courier/PIN.json
// with its courier path, commit and SHA-256, and matches it. With a courier checkout, it also says which pinned
// originals the courier has changed since (the copy is then renewed as a new pin with its reason).
// Answers name pinned files only (paths inside vendor/courier/ and the courier repository), never a local folder.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function filesUnder(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full, base);
    return [path.relative(base, full).split(path.sep).join('/')];
  });
}

// root: the Engine checkout; courier: a courier checkout to compare the originals with, or null.
// Returns { problems, changed, count }: problems fail the check; changed only reports.
function checkCourierPin(root, courier = null) {
  const dir = path.join(root, 'vendor', 'courier');
  const problems = [];
  const changed = [];
  let pin;
  try { pin = JSON.parse(fs.readFileSync(path.join(dir, 'PIN.json'), 'utf8')); } catch {
    return { problems: ['PIN.json: missing or unreadable'], changed, count: 0 };
  }
  const files = pin && typeof pin.files === 'object' && pin.files !== null && !Array.isArray(pin.files) ? pin.files : null;
  if (!files || pin.courier !== 'tris10rouse/piraiders-courier-public') return { problems: ['PIN.json: needs courier and files'], changed, count: 0 };
  for (const name of filesUnder(dir)) if (name !== 'PIN.json' && !Object.hasOwn(files, name)) problems.push(name + ': not in PIN.json');
  for (const [name, entry] of Object.entries(files)) {
    const local = path.join(dir, ...name.split('/'));
    const p = entry && typeof entry === 'object' ? entry : {};
    const wellFormed = typeof p.from === 'string' && p.from.length > 0 && HEX40.test(p.commit || '') &&
      HEX64.test(p.originalSha256 || '') && HEX64.test(p.sha256 || '') &&
      (p.changed === null || (typeof p.changed === 'string' && p.changed.length > 0));
    if (!wellFormed) problems.push(name + ': pin needs from, commit, originalSha256, sha256 and changed');
    else if (p.changed === null && p.sha256 !== p.originalSha256) problems.push(name + ': copied as is, but sha256 differs from originalSha256');
    let st;
    try { st = fs.lstatSync(local); } catch { problems.push(name + ': in PIN.json but missing'); continue; }
    if (!st.isFile()) { problems.push(name + ': not a regular file'); continue; }
    if (sha256(fs.readFileSync(local)) !== p.sha256) problems.push(name + ': changed since pinned (pin it again with its reason)');
    if (courier && typeof p.from === 'string' && p.from) {
      const original = path.join(courier, ...p.from.split('/'));
      if (!fs.existsSync(original)) changed.push(name + ': the courier no longer has ' + p.from);
      else if (sha256(fs.readFileSync(original)) !== p.originalSha256) changed.push(name + ': the courier changed ' + p.from);
    }
  }
  return { problems, changed, count: Object.keys(files).length };
}

module.exports = { checkCourierPin };
