// A small JSON Schema 2020-12 validator for the keywords kit/schemas uses. An unknown keyword throws.
import { readFileSync } from 'node:fs';
import { canon } from './canon.mjs';

const dir = new URL('../../kit/schemas/', import.meta.url);
const cache = new Map();
export function load(name) {
  if (!cache.has(name)) cache.set(name, JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8')));
  return cache.get(name);
}
const IGNORED = new Set(['$schema', '$id', '$defs', '$comment', 'title', 'description', 'default', 'examples', 'then', 'else']);
const DATE_TIME = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?(Z|[+-]\d\d:\d\d)$/i;
const typeOk = (t, v) => ({
  null: v === null, boolean: typeof v === 'boolean', string: typeof v === 'string', number: typeof v === 'number',
  integer: Number.isInteger(v), array: Array.isArray(v), object: v !== null && typeof v === 'object' && !Array.isArray(v),
}[t]);

export function validate(name, value) {
  const errors = [];
  check(load(name), load(name), value, '', errors);
  return errors;
}

function check(s, root, v, at, errors) {
  const fail = (keyword) => errors.push({ pointer: at, keyword });
  if (s === true) return;
  if (s === false) return fail('false');
  const passes = (sub) => { const e = []; check(sub, root, v, at, e); return e.length === 0; };
  const isObj = typeOk('object', v);
  for (const [k, rule] of Object.entries(s)) {
    if (IGNORED.has(k) || k.startsWith('x-')) continue;
    switch (k) {
      case '$ref': {
        const [file, pointer] = rule.split('#');
        const doc = file ? load(file.split('/').at(-1).replace(/\.json$/, '')) : root;
        const target = (pointer ?? '').split('/').filter(Boolean).reduce((o, p) => o[p.replace(/~1/g, '/').replace(/~0/g, '~')], doc);
        check(target, doc, v, at, errors); break;
      }
      case 'type': if (![rule].flat().some((t) => typeOk(t, v))) fail(k); break;
      case 'enum': if (!rule.some((x) => canon(x) === canon(v))) fail(k); break;
      case 'const': if (canon(rule) !== canon(v)) fail(k); break;
      case 'pattern': if (typeof v === 'string' && !new RegExp(rule, 'u').test(v)) fail(k); break;
      case 'format': if (rule === 'date-time' && typeof v === 'string' && !DATE_TIME.test(v)) fail(k); break;
      case 'minLength': if (typeof v === 'string' && [...v].length < rule) fail(k); break;
      case 'maxLength': if (typeof v === 'string' && [...v].length > rule) fail(k); break;
      case 'minimum': if (typeof v === 'number' && v < rule) fail(k); break;
      case 'maximum': if (typeof v === 'number' && v > rule) fail(k); break;
      case 'exclusiveMinimum': if (typeof v === 'number' && v <= rule) fail(k); break;
      case 'minItems': if (Array.isArray(v) && v.length < rule) fail(k); break;
      case 'maxItems': if (Array.isArray(v) && v.length > rule) fail(k); break;
      case 'uniqueItems': if (rule && Array.isArray(v) && new Set(v.map(canon)).size !== v.length) fail(k); break;
      case 'items': if (Array.isArray(v)) v.slice(s.prefixItems?.length ?? 0).forEach((x, i) => check(rule, root, x, `${at}/${i}`, errors)); break;
      case 'prefixItems': if (Array.isArray(v)) rule.forEach((r, i) => i < v.length && check(r, root, v[i], `${at}/${i}`, errors)); break;
      case 'contains': if (Array.isArray(v) && !v.some((x) => { const e = []; check(rule, root, x, at, e); return !e.length; })) fail(k); break;
      case 'required': if (isObj) for (const r of rule) if (!Object.hasOwn(v, r)) errors.push({ pointer: `${at}/${r}`, keyword: k }); break;
      case 'minProperties': if (isObj && Object.keys(v).length < rule) fail(k); break;
      case 'maxProperties': if (isObj && Object.keys(v).length > rule) fail(k); break;
      case 'dependentRequired': if (isObj) for (const [key, needs] of Object.entries(rule)) if (key in v) for (const n of needs) if (!(n in v)) fail(k); break;
      case 'propertyNames': if (isObj) for (const key of Object.keys(v)) check(rule, root, key, `${at}/${key}`, errors); break;
      case 'properties': if (isObj) for (const [key, sub] of Object.entries(rule)) if (Object.hasOwn(v, key)) check(sub, root, v[key], `${at}/${key}`, errors); break;
      case 'patternProperties': if (isObj) for (const [re, sub] of Object.entries(rule)) for (const key of Object.keys(v)) if (new RegExp(re, 'u').test(key)) check(sub, root, v[key], `${at}/${key}`, errors); break;
      case 'additionalProperties':
        if (isObj) {
          for (const key of Object.keys(v)) {
            const known = Object.hasOwn(s.properties ?? {}, key) || Object.keys(s.patternProperties ?? {}).some((re) => new RegExp(re, 'u').test(key));
            if (!known) check(rule, root, v[key], `${at}/${key}`, errors);
          }
        }
        break;
      case 'allOf': rule.forEach((sub) => check(sub, root, v, at, errors)); break;
      case 'anyOf': if (!rule.some(passes)) fail(k); break;
      case 'oneOf': if (rule.filter(passes).length !== 1) fail(k); break;
      case 'not': if (passes(rule)) fail(k); break;
      case 'if': { const branch = passes(rule) ? s.then : s.else; if (branch !== undefined) check(branch, root, v, at, errors); break; }
      default: throw new Error(`unsupported schema keyword: ${k}`);
    }
  }
}
