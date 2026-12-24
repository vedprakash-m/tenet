import { XMLParser, XMLValidator } from "fast-xml-parser";
import { sha256 } from "../core/hash.js";
import { validate } from "../core/schema.js";
import type { HealthInput } from "../types/generated.js";
import { canonicalFindings, sarifArtifact, sarifMessage, sarifRule } from "./sarif.js";

export const healthFormats = ["tenet-health-json", "sarif", "lcov", "cobertura"] as const;
export type HealthFormat = (typeof healthFormats)[number];
export type Coverage = { complete: boolean; analyzed_paths?: string[]; analyzed_modules?: string[] };
export type Scalar = {
  value?: number; numerator?: number; denominator?: number; samples?: Record<string, unknown>[];
};
export type FindingsEntry = Extract<HealthInput["entries"][number], { kind: "finding_set" }>;
export type HealthFinding = FindingsEntry["findings"][number];
export type HealthEntry = FindingsEntry | (Scalar & {
  kind: "scalar";
  area: string;
  indicator: string;
  population: "area" | "touched" | "sampled_runs";
  unit: string;
  direction: "up" | "down";
});
export type HealthReport =
  | { format: "tenet-health-json" | "sarif"; coverage: Coverage; scope_digest: string;
      entries: HealthEntry[]; findings: HealthFinding[]; rawItems: number }
  | { format: "lcov" | "cobertura"; numerator: number; denominator: number; rawItems: number;
      missingMetadata: readonly ["coverage.complete", "scope_digest"] };

export class HealthInputError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "HealthInputError";
  }
}

const limit = 20_000;
const digest = /^sha256:[a-f0-9]{64}$/;
const forbidden = new Set(["thresholds", "tolerance", "max_new", "mode", "waived"]);
const stringObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown): value is string[] => Array.isArray(value) &&
  value.every((item: unknown) => typeof item === "string" && item.length > 0);
const ascii = (left: string, right: string) => Buffer.compare(Buffer.from(left), Buffer.from(right));

function malformed(detail: string): never {
  throw new HealthInputError("TN-REPORT-MALFORMED", detail);
}

export function isHealthFormat(format: string): format is HealthFormat {
  return (healthFormats as readonly string[]).includes(format);
}

function checkJson(value: unknown, depth = 1): void {
  if (typeof value !== "object" || value === null) return;
  if (depth > 64) malformed("health JSON nesting exceeds 64 levels");
  for (const [key, child] of Object.entries(value)) {
    if (forbidden.has(key)) malformed("health reports cannot override policy");
    checkJson(child, depth + 1);
  }
}

function checkItems(count: number): void {
  if (count > limit) malformed("health report exceeds 20,000 raw items");
}

function coverage(value: unknown): Coverage {
  const data = stringObject(value);
  if (typeof data.complete !== "boolean" ||
    !(strings(data.analyzed_paths) || strings(data.analyzed_modules)) ||
    (data.analyzed_paths !== undefined && !strings(data.analyzed_paths)) ||
    (data.analyzed_modules !== undefined && !strings(data.analyzed_modules))) {
    malformed("health report has missing or invalid coverage metadata");
  }
  return data as Coverage;
}

function portablePath(uri: string): string {
  const file = uri.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!file || file.startsWith("/") || /^[A-Za-z]+:/.test(file) || file.split("/").includes("..")) {
    malformed("report path must be relative to the repository");
  }
  return file;
}

function native(value: unknown): HealthReport {
  if (!validate("health-input", value).ok) malformed("invalid tenet-health-json report");
  const report = value as { coverage: Coverage; scope_digest: string; entries: HealthEntry[] };
  let rawItems = 0;
  for (const entry of report.entries) {
    if (entry.kind === "finding_set") {
      rawItems += entry.findings.length + (entry.architecture_graph?.edges.length ?? 0);
      for (const finding of entry.findings) {
        if (finding.end_line < finding.line) malformed("invalid finding range");
        finding.file = portablePath(finding.file);
        if (finding.referenced_paths) finding.referenced_paths = finding.referenced_paths.map(portablePath);
      }
    }
  }
  checkItems(rawItems);
  return { format: "tenet-health-json", ...report, findings: [], rawItems };
}

function sarifLocation(result: Record<string, unknown>, location: unknown, run: Record<string, unknown>): HealthFinding {
  const physical = stringObject(stringObject(location).physicalLocation);
  const artifact = stringObject(physical.artifactLocation);
  const region = stringObject(physical.region);
  const properties = stringObject(result.properties);
  const line = region.startLine;
  const endLine = region.endLine ?? line;
  const rule = sarifRule(result, run);
  if (!rule ||
    typeof line !== "number" || typeof endLine !== "number" || !Number.isSafeInteger(line) ||
    !Number.isSafeInteger(endLine) || line < 1 || endLine < line) malformed("invalid SARIF result location");
  let file: string;
  try { file = sarifArtifact(artifact, run, portablePath); }
  catch { return malformed("invalid SARIF artifact URI"); }
  const snippet = stringObject(region.snippet).text;
  const snippetHash = properties.snippet_hash;
  const legacy = typeof result.ruleId === "string" && !!result.ruleId &&
    typeof artifact.uri === "string" && !!artifact.uri;
  const legacyMessage = stringObject(result.message).text;
  const message = legacy ? undefined : sarifMessage(result, rule.descriptor);
  const identityMessage = legacy ? (typeof legacyMessage === "string" ? legacyMessage : "") : message;
  const hint = legacy ? legacyMessage : message;
  return {
    rule_id: rule.id, file, line, end_line: endLine,
    ...(typeof properties.symbol === "string" ? { symbol: properties.symbol } : {}),
    snippet_hash: typeof snippetHash === "string" && digest.test(snippetHash) ? snippetHash :
      "sha256:" + sha256((typeof snippet === "string" ? snippet : typeof identityMessage === "string" ? identityMessage : "")
        .replaceAll("\r\n", "\n").replace(/[ \t]+/g, " ")),
    ...(typeof hint === "string" && hint ? { hint } : {}),
    ...(strings(properties.referenced_paths) ? { referenced_paths: properties.referenced_paths.map(portablePath) } : {}),
  };
}

function sarif(value: unknown): HealthReport {
  const data = stringObject(value);
  const runs = list(data.runs);
  if (data.version !== "2.1.0" || !runs.length) malformed("SARIF report needs at least one SARIF 2.1.0 run");
  const paths = new Set<string>();
  const modules = new Set<string>();
  let hasPaths = false;
  let hasModules = false;
  let complete = true;
  let scopeDigest: string | undefined;
  let rawItems = 0;
  const findings: HealthFinding[] = [];
  for (const runValue of runs) {
    const run = stringObject(runValue);
    const props = stringObject(run.properties);
    const metadata = coverage(props.coverage);
    if (typeof props.scope_digest !== "string" || !digest.test(props.scope_digest)) malformed("invalid SARIF scope digest");
    if (scopeDigest && scopeDigest !== props.scope_digest) {
      throw new HealthInputError("TN-HEALTH-CONFIG-CHANGED", "SARIF runs have different scope digests");
    }
    scopeDigest = props.scope_digest;
    hasPaths ||= metadata.analyzed_paths !== undefined;
    hasModules ||= metadata.analyzed_modules !== undefined;
    for (const file of metadata.analyzed_paths ?? []) paths.add(portablePath(file));
    for (const module of metadata.analyzed_modules ?? []) modules.add(module);
    complete &&= metadata.complete && !list(run.invocations).some((invocation) =>
      stringObject(invocation).executionSuccessful === false);
    const results = list(run.results);
    if (run.results !== undefined && !Array.isArray(run.results)) malformed("invalid SARIF results");
    rawItems += results.length;
    checkItems(rawItems);
    for (const resultValue of results) {
      const result = stringObject(resultValue);
      const locations = list(result.locations);
      if (!locations.length) malformed("SARIF result is missing a location");
      for (const location of locations) {
        checkItems(findings.length + 1);
        findings.push(sarifLocation(result, location, run));
      }
    }
  }
  if (!scopeDigest) malformed("missing SARIF scope digest");
  return {
    format: "sarif", entries: [], findings: canonicalFindings(findings), rawItems, scope_digest: scopeDigest,
    coverage: {
      complete,
      ...(hasPaths ? { analyzed_paths: [...paths].sort(ascii) } : {}),
      ...(hasModules ? { analyzed_modules: [...modules].sort(ascii) } : {}),
    },
  };
}

function mergeHit(lines: Map<string, boolean>, file: string, line: string, hits: string): void {
  if (!/^[1-9]\d*$/.test(line) || !/^\d+$/.test(hits)) malformed("invalid coverage line record");
  const key = JSON.stringify([file, line]);
  lines.set(key, lines.get(key) === true || !/^0+$/.test(hits));
}

function lcov(text: string, lines: Map<string, boolean>): number {
  let file: string | undefined;
  let rawItems = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("SF:")) {
      checkItems(++rawItems);
      file = portablePath(line.slice(3));
    } else if (line.startsWith("DA:")) {
      checkItems(++rawItems);
      const [number, hits] = line.slice(3).split(",");
      if (!file || number === undefined || hits === undefined) malformed("invalid LCOV line record");
      mergeHit(lines, file, number, hits);
    } else if (line === "end_of_record") file = undefined;
  }
  if (!rawItems) malformed("LCOV has no source records");
  return rawItems;
}

function cobertura(text: string, lines: Map<string, boolean>): number {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) malformed("invalid Cobertura XML");
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false,
    attributeNamePrefix: "", processEntities: false, parseTagValue: false });
  const nodes = list(parser.parse(text));
  if (!nodes.some((node) => Object.hasOwn(stringObject(node), "coverage"))) malformed("missing Cobertura coverage root");
  let rawItems = 0;
  function walk(value: unknown, depth: number, source?: string): void {
    if (depth > 64) malformed("Cobertura XML nesting exceeds 64 levels");
    for (const data of list(value)) {
      const node = stringObject(data);
      const attrs = stringObject(node[":@"]);
      for (const [name, children] of Object.entries(node)) {
        if (name.startsWith(":") || name.startsWith("#") || name.startsWith("?")) continue;
        const file = name === "class" && typeof attrs.filename === "string" ? portablePath(attrs.filename) : source;
        if (name === "line") {
          checkItems(++rawItems);
          if (!file || typeof attrs.number !== "string" || typeof attrs.hits !== "string") malformed("invalid Cobertura line");
          mergeHit(lines, file, attrs.number, attrs.hits);
        }
        if (list(children).some((child) => Object.keys(stringObject(child)).some((key) => !key.startsWith("#")))) {
          walk(children, depth + 1, file);
        }
      }
    }
  }
  walk(nodes, 1);
  return rawItems;
}

export function readHealthReport(format: HealthFormat, bytes: Uint8Array): HealthReport {
  if (bytes.byteLength > 52_428_800) malformed("health report exceeds 50 MiB");
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (format === "tenet-health-json" || format === "sarif") {
      const data: unknown = JSON.parse(text);
      checkJson(data);
      return format === "tenet-health-json" ? native(data) : sarif(data);
    }
    const lines = new Map<string, boolean>();
    const rawItems = format === "lcov" ? lcov(text, lines) : cobertura(text, lines);
    return { format, rawItems, numerator: [...lines.values()].filter(Boolean).length,
      denominator: lines.size, missingMetadata: ["coverage.complete", "scope_digest"] };
  } catch (error) {
    if (error instanceof HealthInputError) throw error;
    return malformed("invalid health report");
  }
}
