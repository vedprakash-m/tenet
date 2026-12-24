// Subject digest (ALG-01) and packet alias (contracts §1).
import { createHash } from 'node:crypto';
import { sha256, finding } from './canon.mjs';

// Tech spec §8 names the generated views; their repository paths are taken to be these names at the root.
const VIEWS = ['now.md', 'now.html'];
export function subjectDigest(tree, { records_dir, generated = VIEWS } = {}) {
  const excluded = [records_dir, '.tenet', ...generated].filter(Boolean).map((p) => p.replace(/\/$/, ''));
  const kept = tree
    .filter((e) => !excluded.some((x) => e.path === x || e.path.startsWith(`${x}/`)))
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return sha256(Buffer.concat(kept.map((e) => Buffer.from(`${e.mode} ${e.type} ${e.oid}\t${e.path}\0`))));
}
export const dirtySubject = () => ({ digest: null, findings: [finding('TN-SUBJ-DIRTY', 'warning', 'Working tree has uncommitted changes.')] });

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function base32(bytes) {
  let bits = 0; let value = 0; let out = '';
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += CROCKFORD[(value >> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out;
}
export function alias(ulid, existing = []) {
  const full = base32(createHash('sha256').update(ulid).digest());
  for (let n = 6; n <= full.length; n++) if (!existing.includes(`CP-${full.slice(0, n)}`)) return `CP-${full.slice(0, n)}`;
  return null;
}
