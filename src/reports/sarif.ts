import { jcs } from "../core/hash.js";
import type { HealthFinding } from "./health.js";

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined;
const ascii = (left: string, right: string): number => Buffer.compare(Buffer.from(left), Buffer.from(right));
const descriptors = new WeakMap<ObjectValue, Map<string, ObjectValue>>();

export function sarifRule(result: ObjectValue, run: ObjectValue): { id: string; descriptor: ObjectValue } | undefined {
  const driver = object(object(run.tool).driver);
  const rules = array(driver.rules);
  const direct = text(result.ruleId) ?? text(object(result.rule).id);
  const index = result.ruleIndex;
  const indexed = typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? object(rules[index]) : {};
  let descriptor = indexed;
  if (direct && text(object(result.message).id)) {
    let byId = descriptors.get(run);
    if (!byId) {
      byId = new Map(rules.map(object).flatMap((rule) => typeof rule.id === "string" ? [[rule.id, rule] as const] : []));
      descriptors.set(run, byId);
    }
    descriptor = byId.get(direct) ?? indexed;
  }
  const id = direct ?? text(descriptor.id);
  return id ? { id, descriptor } : undefined;
}

export function sarifMessage(result: ObjectValue, descriptor: ObjectValue): string | undefined {
  const message = object(result.message);
  const direct = text(message.text) ?? text(message.markdown);
  if (direct) return direct;
  const id = text(message.id);
  if (!id) return undefined;
  const template = object(object(descriptor.messageStrings)[id]);
  const value = text(template.text) ?? text(template.markdown);
  if (!value) return undefined;
  const args = array(message.arguments);
  return value.replace(/\{(\d+)\}/g, (match, index: string) => {
    const position = Number(index);
    return Number.isSafeInteger(position) && typeof args[position] === "string" ? args[position] as string : match;
  });
}

function uri(value: unknown): string {
  if (typeof value !== "string" || !value || /[?#]/.test(value)) throw new Error("invalid SARIF URI");
  return decodeURIComponent(value);
}

function basePath(run: ObjectValue, id: string, seen = new Set<string>()): string {
  if (seen.has(id) || seen.size >= 64) throw new Error("cyclic SARIF URI base");
  seen.add(id);
  const value = object(object(run.originalUriBaseIds)[id]);
  if (!Object.hasOwn(object(run.originalUriBaseIds), id)) {
    if (id === "%SRCROOT%") return "";
    throw new Error("unknown SARIF URI base");
  }
  const raw = text(value.uri);
  if (!raw) throw new Error("missing SARIF URI base");
  const parent = text(value.uriBaseId);
  const prefix = parent ? basePath(run, parent, seen) : "";
  const decoded = uri(raw);
  if (decoded.startsWith("/") || /^[A-Za-z]+:/.test(decoded)) {
    if (id !== "%SRCROOT%" || parent) throw new Error("SARIF URI base is outside the repository");
    return "";
  }
  return prefix ? `${prefix.replace(/\/+$/, "")}/${decoded}` : decoded;
}

export function sarifArtifact(artifact: unknown, run: ObjectValue, portable: (value: string) => string): string {
  const direct = object(artifact);
  if (typeof direct.uri === "string") return portable(decodeURIComponent(direct.uri));
  const index = direct.index;
  const linked = typeof index === "number" && Number.isSafeInteger(index) && index >= 0
    ? object(object(array(run.artifacts)[index]).location) : {};
  const raw = text(linked.uri);
  if (!raw) throw new Error("missing SARIF artifact URI");
  const decoded = uri(raw);
  const base = text(direct.uriBaseId) ?? text(linked.uriBaseId);
  const prefix = base ? basePath(run, base) : "";
  return portable(prefix ? `${prefix.replace(/\/+$/, "")}/${decoded}` : decoded);
}

/** Exact ALG-16 locations, canonical order, shared with the matrix reducer. */
export function canonicalFindings(findings: readonly HealthFinding[]): HealthFinding[] {
  const seen = new Map<string, HealthFinding>();
  for (const item of findings) {
    const key = jcs({ rule_id: item.rule_id, file: item.file, line: item.line, end_line: item.end_line,
      symbol: item.symbol ?? "", snippet_hash: item.snippet_hash });
    const prior = seen.get(key);
    if (!prior) seen.set(key, item);
    else if (prior.referenced_paths?.length || item.referenced_paths?.length) {
      const referenced_paths = [...new Set([...(prior.referenced_paths ?? []), ...(item.referenced_paths ?? [])])].sort(ascii);
      seen.set(key, { ...prior, referenced_paths });
    }
  }
  return [...seen].sort(([left], [right]) => ascii(left, right)).map(([, item]) => item);
}
