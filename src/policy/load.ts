import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { readYaml } from "../core/yaml.js";
import { git } from "../core/git.js";
import { message } from "../core/messages.js";
import { validate } from "../core/schema.js";
import type { Finding, TenetYaml } from "../types/generated.js";
import { finding, policyError } from "./errors.js";
import { match } from "./selectors.js";
import { checkApprovals } from "./approvals-table.js";
import type { Policy, PolicyOptions, RuleMode } from "./types.js";
import {
  alpha0Cap,
  modeRank,
  assureHoldout,
  supportsAssure,
  actionsAppId,
  rawRuleDefaults,
  ruleDefaults,
  ruleMode as resolveRuleMode,
} from "./modes.js";

type Level = Policy["level"];

export type PolicyContext = {
  cwd: string;
  ref?: string;
  codeowners?: string;
  policy?: Policy;
  frontMatterOwners?: Map<string, string>;
};

const contexts = new Map<string, PolicyContext>();
const policyContexts = new WeakMap<Policy, PolicyContext>();
let lastContext: PolicyContext | undefined;

const defaultDocuments: Policy["specs"]["documents"] = [
  { path: "vision.md", level: "L0" },
  { path: "specs/prd.md", level: "L1" },
  { path: "specs/tech-spec.md", level: "L2" },
  { path: "specs/ux-spec.md", level: "L2" },
  { path: "specs/plan.md", level: "L2" },
];

function packageVersion(): string {
  try {
    const filename = fileURLToPath(new URL("../../package.json", import.meta.url));
    const manifest = JSON.parse(readFileSync(filename, "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function defaultStandard(): string {
  const match = /^(\d+)\.(\d+)/.exec(packageVersion());
  return `~${match?.[1] ?? "0"}.${match?.[2] ?? "0"}`;
}

function parseYamlText(text: string, filename: string): unknown {
  const document = parseDocument(text, {
    merge: false,
    prettyErrors: true,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) {
    const cause = document.errors[0] ?? new Error(`cannot parse YAML: ${filename}`);
    throw policyError("TN-POLICY-SCHEMA", message("TN-POLICY-SCHEMA", { detail: `${filename} is not valid YAML: ${cause.message}` }));
  }
  return document.toJS({ maxAliasCount: 100 });
}

function levelAvailable(level: Level, standard: string): boolean {
  if (level === "observe" || level === "protect") return true;
  const alpha = /alpha\.(\d+)/.exec(standard);
  if (alpha) {
    const release = Number.parseInt(alpha[1] ?? "0", 10);
    if (level === "verify") return release >= 1;
    return false;
  }
  if (standard.startsWith("~0.0") || packageVersion().startsWith("0.0.")) {
    return false;
  }
  return level === "verify" || supportsAssure(standard);
}

function effectivePolicyLevel(level: Level, standard: string): Level {
  return levelAvailable(level, standard) ? level : "observe";
}
function rawDefaults(level: Level): Record<string, RuleMode> {
  return rawRuleDefaults(level);
}

/** The level the policy asks for, also when this version cannot enforce `assure` yet and loads it as `observe`. */
export function requestedLevel(policy: { level?: string | undefined; findings?: readonly Finding[] | undefined }): string | undefined {
  const unavailable = message("TN-POLICY-LEVEL-UNAVAILABLE", { level: "assure" }).message;
  return policy.findings?.some((item) => item.message === unavailable) ? "assure" : policy.level;
}

function normalizePolicy(data: TenetYaml): Policy {
  const findings: Finding[] = [];
  const standard = data.standard ?? defaultStandard();
  const requestedLevel = data.level ?? "observe";
  const effectiveLevel = effectivePolicyLevel(requestedLevel, standard);

  if (requestedLevel !== effectiveLevel) {
    findings.push(
      finding(
        "TN-POLICY-LEVEL-UNAVAILABLE",
        "warning",
        message("TN-POLICY-LEVEL-UNAVAILABLE", { level: requestedLevel }),
        { file: "tenet.yaml" },
      ),
    );
  }

  const defaults = rawDefaults(effectiveLevel);
  const overrides: Record<string, RuleMode> = {};
  for (const [rule, override] of Object.entries(data.rules ?? {})) {
    if (rule.startsWith("x-")) continue;
    const base = defaults[rule];
    if (!base || !isKnownRuleMode(override)) {
      throw policyError(
        "TN-POLICY-RULE",
        message("TN-POLICY-RULE", { name: rule }),
        { rule, file: "tenet.yaml" },
      );
    }
    if (modeRank[override] < modeRank[base]) {
      throw policyError(
        "TN-POLICY-LOOSEN",
        message("TN-POLICY-LOOSEN", { layer: "tenet.yaml", name: rule }),
        { rule, file: "tenet.yaml" },
      );
    }
    overrides[rule] = override;
  }

  for (const [rule, mode] of Object.entries(overrides)) {
    const capped = alpha0Cap(mode, standard);
    overrides[rule] = capped;
    if (capped !== mode) {
      findings.push(
        finding(
          "TN-POLICY-ALPHA0-CAP",
          "advise",
          message("TN-POLICY-ALPHA0-CAP", { rule }),
          { rule, file: "tenet.yaml" },
        ),
      );
    }
  }
  for (const [rule, mode] of Object.entries(defaults)) {
    const capped = alpha0Cap(mode, standard);
    if (overrides[rule] === undefined && capped !== mode) {
      findings.push(
        finding(
          "TN-POLICY-ALPHA0-CAP",
          "advise",
          message("TN-POLICY-ALPHA0-CAP", { rule }),
          { rule, file: "tenet.yaml" },
        ),
      );
    }
  }
  return {
    ...data,
    standard,
    kit_path: data.kit_path ?? null,
    paths: {
      ...data.paths,
      records: data.paths?.records ?? "tenet",
    },
    level: effectiveLevel,
    rules: overrides,
    specs: {
      ...data.specs,
      id_prefix: data.specs?.id_prefix ?? "R",
      documents: mergeDocuments(data.specs?.documents ?? []),
    },
    stop: data.stop ?? { failing_evaluations: 3 },
    agents: data.agents ?? { working_rules: "default" },
    findings,
  };
}

const specLevelRank: Record<Policy["specs"]["documents"][number]["level"], number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
  L4: 4,
};

function mergeDocuments(
  supplied: Policy["specs"]["documents"],
): Policy["specs"]["documents"] {
  const documents = new Map(defaultDocuments.map((document) => [document.path, { ...document }]));
  for (const document of supplied) {
    const existing = documents.get(document.path);
    if (existing && specLevelRank[document.level] > specLevelRank[existing.level]) {
      throw policyError(
        "TN-POLICY-LOOSEN",
        message("TN-POLICY-LOOSEN", { layer: "tenet.yaml", name: document.path }),
        { file: "tenet.yaml" },
      );
    }
    documents.set(document.path, { ...document });
  }
  return [...documents.values()];
}

function isKnownRuleMode(value: unknown): value is RuleMode {
  return value === "observe" || value === "advise" || value === "enforce";
}

async function readPolicy(ref: string | undefined, cwd: string): Promise<unknown> {
  if (ref) {
    if (ref.startsWith("-")) throw policyError("TN-USAGE-REF", message("TN-USAGE-REF"));
    try {
      return parseYamlText(await git(["show", `${ref}:tenet.yaml`], { cwd }), "tenet.yaml");
    } catch (error) {
      if (typeof (error as { code?: unknown }).code === "string") throw error;
      throw policyError(
        "TN-POLICY-MISSING",
        message("TN-POLICY-MISSING"),
        { file: "tenet.yaml" },
      );
    }
  }

  try {
    return await readYaml(path.join(cwd, "tenet.yaml"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw policyError(
        "TN-POLICY-MISSING",
        message("TN-POLICY-MISSING"),
        { file: "tenet.yaml" },
      );
    }
    throw policyError(
      "TN-POLICY-SCHEMA",
      message("TN-POLICY-SCHEMA", { detail: `could not read tenet.yaml: ${(error as Error).message}` }),
      { file: "tenet.yaml" },
    );
  }
}

async function readCodeowners(ref: string | undefined, cwd: string): Promise<string | undefined> {
  for (const filename of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    if (ref) {
      try {
        return await git(["show", `${ref}:${filename}`], { cwd });
      } catch {}
    } else {
      try {
        return await readFile(path.join(cwd, ...filename.split("/")), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  return undefined;
}

function frontMatterOwner(text: string): string | undefined {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines[0] !== "---") return undefined;
  const end = lines.indexOf("---", 1);
  if (end < 0) return undefined;
  const front = parseYamlText(lines.slice(1, end).join("\n"), "spec front matter");
  if (!front || typeof front !== "object") return undefined;
  const tenet = (front as { tenet?: unknown }).tenet;
  if (!tenet || typeof tenet !== "object") return undefined;
  const owner = (tenet as { owner?: unknown }).owner;
  return typeof owner === "string" && owner.length > 0 ? owner : undefined;
}

async function readFrontMatterOwner(
  policy: Policy,
  ref: string | undefined,
  cwd: string,
  document: Policy["specs"]["documents"][number],
): Promise<readonly [string, string] | null> {
  const filename = `${policy.paths.records}/${document.path}`.replaceAll("\\", "/");
  let text: string | undefined;
  if (ref) {
    try {
      text = await git(["show", `${ref}:${filename}`], { cwd });
    } catch {}
  } else {
    try {
      text = await readFile(path.join(cwd, ...filename.split("/")), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const owner = text ? frontMatterOwner(text) : undefined;
  return owner ? [filename, owner] : null;
}

async function readFrontMatterOwners(
  policy: Policy,
  ref: string | undefined,
  cwd: string,
): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  if (ref) {
    for (const document of policy.specs.documents) {
      const owner = await readFrontMatterOwner(policy, ref, cwd, document);
      if (owner) owners.set(...owner);
    }
  } else {
    const found = await Promise.all(policy.specs.documents.map((document) =>
      readFrontMatterOwner(policy, ref, cwd, document)));
    for (const owner of found) {
      if (owner) owners.set(...owner);
    }
  }
  return owners;
}

function readPolicySync(cwd: string): TenetYaml | undefined {
  const filename = path.join(cwd, "tenet.yaml");
  try {
    const value = parseYamlText(readFileSync(filename, "utf8"), "tenet.yaml");
    return validate("tenet-yaml", value).ok ? (value as TenetYaml) : undefined;
  } catch {
    return undefined;
  }
}

function readCodeownersSync(cwd: string): string | undefined {
  for (const filename of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    try {
      return readFileSync(path.join(cwd, ...filename.split("/")), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return undefined;
}

export async function loadPolicy(options: PolicyOptions = {}): Promise<Policy> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const data = await readPolicy(options.ref, cwd);
  const checked = validate("tenet-yaml", data);
  if (!checked.ok) {
    const detail = checked.errors.map((error) => `${error.pointer || "/"} ${error.message}`).join("; ");
    throw policyError(
      "TN-POLICY-SCHEMA",
      message("TN-POLICY-SCHEMA", { detail }),
      { file: "tenet.yaml" },
    );
  }

  const policy = normalizePolicy(data as TenetYaml);
  if (!assureHoldout(policy)) {
    throw policyError("TN-POLICY-SCHEMA", message("TN-POLICY-SCHEMA", { detail: "assure requires holdout.mode external" }), { file: "tenet.yaml" });
  }
  // The external check and the App that runs it: an alpha standard keeps its old reading of `assure`.
  const refused = (detail: string) => policyError("TN-POLICY-SCHEMA", message("TN-POLICY-SCHEMA", { detail }), { file: "tenet.yaml" });
  if (policy.holdout?.app === actionsAppId) {
    throw refused("holdout.app cannot be the forge's own Actions app (15368)");
  }
  if (policy.level === "assure" && supportsAssure(policy.standard)) {
    if (!policy.holdout?.check) throw refused("assure requires holdout.check, the name of the external check");
    if (!policy.holdout.app) throw refused("assure requires holdout.app, the ID of the forge App that runs the external check");
  }
  checkApprovals(policy);
  if (options.ref) {
    const changed = await git(["diff", "--name-only", options.ref, "HEAD", "--", "tenet.yaml"], { cwd });
    if (changed.split(/\r?\n/).includes("tenet.yaml")) {
      policy.findings.push(
        finding(
          "TN-POLICY-BRANCH",
          "warning",
          message("TN-POLICY-BRANCH"),
          { file: "tenet.yaml" },
        ),
      );
    }
  }

  const codeowners = await readCodeowners(options.ref, cwd);
  const context: PolicyContext = { cwd };
  if (options.ref) context.ref = options.ref;
  if (codeowners) context.codeowners = codeowners;
  context.policy = policy;
  const frontMatterOwners = await readFrontMatterOwners(policy, options.ref, cwd);
  if (frontMatterOwners.size > 0) context.frontMatterOwners = frontMatterOwners;
  contexts.set(cwd, context);
  policyContexts.set(policy, context);
  lastContext = context;
  return policy;
}

export function ruleMode(policy: Pick<TenetYaml, "level" | "rules" | "standard">, rule: string): RuleMode {
  try {
    return resolveRuleMode(policy, rule);
  } catch (_error) {
    throw policyError(
      "TN-POLICY-RULE",
      message("TN-POLICY-RULE", { name: rule }),
      { rule },
    );
  }
}

function activeContext(cwd = process.cwd()): PolicyContext {
  const root = path.resolve(cwd);
  const saved = contexts.get(root);
  if (saved) return saved;
  if (lastContext) return lastContext;
  const context: PolicyContext = { cwd: root };
  const codeowners = readCodeownersSync(root);
  if (codeowners) context.codeowners = codeowners;
  return context;
}

export function codeownerEntries(text: string | undefined): Array<{ pattern: string; owners: string[]; line: number }> {
  if (!text) return [];
  const entries: Array<{ pattern: string; owners: string[]; line: number }> = [];
  let line = 0;
  for (const raw of text.split(/\r?\n/)) {
    line += 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    const pattern = parts.shift();
    if (!pattern) continue;
    entries.push({ pattern, owners: parts, line });
  }
  return entries;
}

export function codeownerPattern(pattern: string): string {
  const normalized = pattern.replace(/^\//, "");
  if (normalized.includes("/")) return normalized.endsWith("/") ? `${normalized}**` : normalized;
  return `**/${normalized}`;
}

function matchingArea(
  filename: string,
  policy: TenetYaml | undefined,
): { name: string; owners: string[] } | undefined {
  const areas = policy?.areas;
  if (areas && Object.keys(areas).some((name) => !name.startsWith("x-"))) {
    let selected: { name: string; owners: string[] } | undefined;
    for (const [name, area] of Object.entries(areas)) {
      if (name.startsWith("x-") || !area?.paths) continue;
      if (match(area.paths, filename)) selected = { name, owners: area.owners ?? [] };
    }
    return selected;
  }
  return undefined;
}

function hasConfiguredAreas(policy: TenetYaml | undefined): boolean {
  return Object.keys(policy?.areas ?? {}).some((name) => !name.startsWith("x-"));
}

function fallbackCodeowners(
  filename: string,
  context: PolicyContext,
): { name: string; owners: string[] } | undefined {
  let selected: { name: string; owners: string[] } | undefined;
  for (const entry of codeownerEntries(context.codeowners)) {
    if (match(codeownerPattern(entry.pattern), filename)) {
      selected = { name: entry.pattern, owners: entry.owners };
    }
  }
  return selected;
}

export function areaFor(filename: string): string | undefined {
  const context = activeContext();
  const policy = context.policy ?? readPolicySync(context.cwd);
  const configured = matchingArea(filename, policy);
  if (configured) return configured.name;
  if (hasConfiguredAreas(policy)) {
    throw policyError(
      "TN-GATE-UNKNOWN",
      message("TN-GATE-UNKNOWN", { missing: `an area matching ${filename}` }),
    );
  }
  const area = fallbackCodeowners(filename, context);
  return area?.name;
}

export function ownersFor(filename: string): string[] {
  const context = activeContext();
  const policy = context.policy ?? readPolicySync(context.cwd);
  const portable = filename.replaceAll("\\", "/").replace(/^\.\/+/, "");
  const records = policy?.paths?.records ?? "tenet";
  const document = (policy?.specs?.documents ?? []).find((document) => {
    const relative = document.path.replaceAll("\\", "/").replace(/^\.\/+/, "");
    return portable === relative || portable === `${records}/${relative}`;
  });
  const codeowner = fallbackCodeowners(filename, context);
  if (document) {
    const frontMatterOwner = context.frontMatterOwners?.get(portable);
    if (frontMatterOwner) return [frontMatterOwner];
    if (codeowner?.owners.length) return [...codeowner.owners];
    return ["Owner"];
  }
  const area = matchingArea(filename, policy);
  if (area?.owners.length) return [...area.owners];
  if (hasConfiguredAreas(policy)) {
    throw policyError(
      "TN-GATE-UNKNOWN",
      message("TN-GATE-UNKNOWN", { missing: `an area matching ${portable}` }),
    );
  }
  if (codeowner?.owners.length) return [...codeowner.owners];
  return ["Owner"];
}

export function registryRules(): readonly string[] {
  return Object.keys(ruleDefaults);
}

export function contextForPolicy(policy: Policy): PolicyContext {
  return policyContexts.get(policy) ?? activeContext();
}

export function healthAreaDefinitions(policy: Policy): Map<string, {
  source: "tenet.yaml" | "codeowners"; paths: string[]; patterns: string[]; owners: string[]; dependencies?: string[];
}> {
  if (hasConfiguredAreas(policy)) {
    const entries = Object.entries(policy.areas ?? {}).filter(([name, value]) => !name.startsWith("x-") && value.paths);
    return new Map(entries.map(([name, value], index) => {
      const patterns = value.paths ?? [];
      const later = entries.slice(index + 1).flatMap(([, area]) => area.paths ?? []);
      const shadowed = later.filter((pattern) => !pattern.startsWith("!") && patterns.some((include) =>
        include === pattern || include.endsWith("/**") && pattern.startsWith(include.slice(0, -2))));
      return [name, { source: "tenet.yaml", paths: [...patterns, ...shadowed.map((pattern) => "!" + pattern)],
        patterns, owners: value.owners ?? [], ...(value.dependencies ? { dependencies: value.dependencies } : {}) }];
    }));
  }
  const entries = codeownerEntries(policyContexts.get(policy)?.codeowners);
  return new Map(entries.map(({ pattern, owners }, index) => {
    const include = codeownerPattern(pattern);
    const shadowed = entries.slice(index + 1).filter((entry) => entry.pattern !== pattern)
      .map((entry) => codeownerPattern(entry.pattern))
      .filter((later) => include.endsWith("/**") && later.startsWith(include.slice(0, -2)));
    const ids = owners.map((owner) => {
      const account = owner.replace(/^@/, "");
      return policy.owners?.find((entry) => entry.id === account || entry.forge_accounts?.includes(account))?.id ?? account;
    });
    return [pattern, { source: "codeowners", paths: [include, ...shadowed.map((entry) => "!" + entry)],
      patterns: entries.filter((entry) => entry.pattern === pattern).map((entry) => entry.pattern), owners: ids }];
  }));
}
