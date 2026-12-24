import { createHash } from 'node:crypto';

/** RFC 8785 serialization (contracts §11): UTF-16 key order; NaN, Infinity and undefined refused. */
export function canon(v) {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new TypeError('non-finite number');
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  throw new TypeError(`cannot serialize ${typeof v}`);
}
export const hex = (data) => createHash('sha256').update(data).digest('hex');
export const sha256 = (data) => `sha256:${hex(data)}`;
export const ascii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const finding = (code, severity, message) =>
  ({ code, severity, rule: null, file: null, line: null, message, fix: 'See contracts §13.' });
