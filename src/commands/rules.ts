import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { catFileBatch, git } from "../core/git.js";
import { writeAtomic } from "../core/fs.js";
import { errorFinding, exitCodeFor, fail, type Finding } from "../core/output.js";
import type {
  GateRuleMode,
  PolicyDecision,
} from "../types/cp0050-local-types.js";
import { loadPolicy } from "../policy/index.js";
import { requestedLevel } from "../policy/load.js";
import { anchorTarget } from "../verify/health-anchor.js";
import { decisionRecordFilter } from "../verify/decisions.js";
import { storedDecisionValid } from "../verify/person-present.js";
import {
  changeRule,
  isApprovedPolicyChange,
  PolicyPromotionError,
  ruleDefaults,
  ruleMode,
} from "../policy/modes.js";

type RulesOptions = {
  cwd?: string;
  now?: Date;
  decision?: PolicyDecision;
  policy?: {
    standard?: string;
    level: "observe" | "protect" | "verify" | "assure";
    rules?: Record<string, GateRuleMode>;
  };
  counts?: Record<string, { would_block_count: number; not_useful_count: number }>;
};

type RuleCounts = Record<string, { would_block_count: number; not_useful_count: number }>;
const recordsRef = "refs/tenet/records";

async function recordsTree(cwd: string): Promise<{ tip: string | null; paths: string[] }> {
  const clean = (await git([
    "for-each-ref",
    "--format=%(objectname)",
    recordsRef,
  ], { cwd })).trim();
  if (!clean) return { tip: null, paths: [] };
  const listing = await git(["ls-tree", "-r", "-z", "--name-only", clean], { cwd });
  return { tip: clean, paths: listing.split("\0").filter(Boolean) };
}

function records(value: string, filename: string): Array<Record<string, unknown>> {
  const lines = filename.endsWith(".jsonl")
    ? value.split(/\r?\n/).filter(Boolean)
    : [value];
  return lines.map((line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const finding = fail(
        "TN-POLICY-SCHEMA",
        `Stored policy record ${filename} is not valid JSON: ${detail}`,
        "Repair or replace the malformed record, then retry.",
      );
      throw Object.assign(new Error(finding.message), { finding });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const finding = fail(
        "TN-POLICY-SCHEMA",
        `Stored policy record ${filename} must be an object.`,
        "Repair or replace the malformed record, then retry.",
      );
      throw Object.assign(new Error(finding.message), { finding });
    }
    return parsed as Record<string, unknown>;
  });
}

function recordRule(row: Record<string, unknown>): string | undefined {
  if (typeof row.rule === "string") return row.rule;
  for (const key of ["data", "scope", "finding", "observation", "decision"]) {
    const nested = row[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested) &&
        typeof (nested as { rule?: unknown }).rule === "string") {
      return (nested as { rule: string }).rule;
    }
  }
  return undefined;
}

function isStoredPolicyRecord(itemPath: string): boolean {
  return /^decisions\/[^/]+\.json$/.test(itemPath) ||
    /^observations\/pr-\d+\/[^/]+\.json$/.test(itemPath);
}

function isPolicyDecisionSupport(itemPath: string): boolean {
  return itemPath.startsWith("decisions/requests/") || itemPath.startsWith("decisions/presentations/") ||
    itemPath.startsWith("decisions/challenges/");
}

async function repositoryName(cwd: string): Promise<string> {
  const url = await git(["config", "--get", "remote.origin.url"], { cwd }).then((value) => value.trim(), () => "");
  return /^(?:[a-z+]+:\/\/(?:[^@/]+@)?[^/]+\/|[^@/:]+@[^:/]+:)([^/]+\/[^/]+?)(?:\.git)?\/?$/iu.exec(url)?.[1]?.toLowerCase() ?? "";
}

function nestedRecord(
  row: Record<string, unknown>,
  key: "observation" | "decision",
): Record<string, unknown> {
  const nested = row[key];
  return nested && typeof nested === "object" && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : row;
}

export async function ruleCounts(cwd: string): Promise<RuleCounts> {
  const tree = await recordsTree(cwd);
  if (!tree.tip) return {};
  const paths = tree.paths.filter((itemPath) =>
    /^rules\/\d{4}-\d{2}\.jsonl$/.test(itemPath) ||
    isStoredPolicyRecord(itemPath));
  const blobs = await catFileBatch(tree.tip, paths, { cwd });
  const result: RuleCounts = {};
  for (const [filename, bytes] of blobs) {
    for (const row of records(bytes.toString("utf8"), filename)) {
      const observation = nestedRecord(row, "observation");
      const rule = recordRule(observation);
      if (!rule) continue;
      const counts = result[rule] ?? { would_block_count: 0, not_useful_count: 0 };
      result[rule] = counts;
      if (observation.would_block === true) counts.would_block_count += 1;
      if (observation.not_useful === true || observation.kind === "not-useful") {
        counts.not_useful_count += 1;
      }
    }
  }
  return result;
}

export async function storedPolicyDecision(
  cwd: string,
  rule?: string,
  now = new Date(),
): Promise<PolicyDecision | undefined> {
  const tree = await recordsTree(cwd);
  if (!tree.tip) return undefined;
  const paths = tree.paths.filter((itemPath) => isStoredPolicyRecord(itemPath) || isPolicyDecisionSupport(itemPath));
  const blobs = await catFileBatch(tree.tip, paths, { cwd });
  const parsed = [...blobs].flatMap(([itemPath, bytes]) =>
    records(bytes.toString("utf8"), itemPath).map((row) => [itemPath, row] as const));
  const active = decisionRecordFilter(parsed);
  const repository = await repositoryName(cwd);
  // A policy that cannot be read is judged by the strictest level: it grants nothing extra.
  const level = await loadPolicy({ cwd }).then(requestedLevel, () => "assure");
  const candidates: Array<{ decision: PolicyDecision; at: string }> = [];
  for (const [itemPath, row] of parsed) {
    const decision = nestedRecord(row, "decision") as PolicyDecision & {
      at?: string;
      created_at?: string;
      recorded_at?: string;
      expiry?: string;
      data?: { rule?: string };
      scope?: { rule?: string };
      proof?: { strength?: string; via?: string };
    };
    const target = decision.data?.rule ?? decision.scope?.rule ?? decision.target;
    // The approval of a starting commit is about that commit only, never a rule or the level.
    if (decision.target === anchorTarget) continue;
    if (!isApprovedPolicyChange(decision) || rule && target && target !== rule) continue;
    if (!storedDecisionValid(parsed, decision, { repository, level })) continue;
    if (decision.expiry && Date.parse(decision.expiry) <= now.getTime()) continue;
    if (decision.proof?.via === "review" && !active.known(itemPath, row)) {
      const finding = fail("TN-POLICY-SCHEMA", `Stored policy approval ${itemPath} is review-backed, but its review observation or state is missing.`,
        "Restore the matching review observation, or record a new approval before retrying.");
      throw Object.assign(new Error(finding.message), { finding });
    }
    if (!active(itemPath, row)) continue;
    const id = decision.id || itemPath;
    candidates.push({
      decision: { ...decision, id },
      at: decision.recorded_at ?? decision.created_at ?? decision.at ?? id,
    });
  }
  return candidates.sort((left, right) =>
    left.at.localeCompare(right.at))[candidates.length - 1]?.decision;
}

export async function rules(
  ruleId?: string,
  mode?: GateRuleMode,
  options: RulesOptions = {},
) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const policy = options.policy ?? await loadPolicy({ cwd });
  const counts = options.counts ?? await ruleCounts(cwd);
  if (ruleId === undefined) {
    return {
      rules: Object.keys(ruleDefaults).sort().map((rule) => ({
        rule,
        mode: ruleMode(policy, rule),
        would_block_count: counts[rule]?.would_block_count ?? 0,
        not_useful_count: counts[rule]?.not_useful_count ?? 0,
      })),
    };
  }
  if (mode === undefined) {
    return {
      rules: [{
        rule: ruleId,
        mode: ruleMode(policy, ruleId),
        would_block_count: counts[ruleId]?.would_block_count ?? 0,
        not_useful_count: counts[ruleId]?.not_useful_count ?? 0,
      }],
    };
  }
  const decision = options.decision ??
    await storedPolicyDecision(cwd, ruleId, options.now ?? new Date());
  const result = changeRule(policy, ruleId, mode, decision);
  const filename = path.join(cwd, "tenet.yaml");
  const document = parseDocument(await readFile(filename, "utf8"), {
    merge: false,
    uniqueKeys: true,
  });
  if (document.errors.length > 0) throw document.errors[0] ?? new Error("Invalid tenet.yaml");
  document.setIn(["rules", ruleId], mode);
  await writeAtomic(filename, document.toString({ lineWidth: 0 }));
  return result;
}

function commandFinding(error: unknown): Finding {
  const finding = errorFinding(error);
  if (finding) return finding;
  if (error instanceof PolicyPromotionError) {
    return {
      ...fail(
        error.code,
        error.message,
        "Record an approved `change-policy` decision first, then re-run `tenet rules`.",
      ),
      rule: error.rule,
      file: "tenet.yaml",
    };
  }
  if ((error as { code?: unknown })?.code === "TN-POLICY-LOOSEN") {
    const rule = typeof (error as { rule?: unknown }).rule === "string"
      ? (error as { rule: string }).rule
      : null;
    const floor = typeof (error as { floor?: unknown }).floor === "string"
      ? (error as { floor: string }).floor
      : null;
    return {
      ...fail(
        "TN-POLICY-LOOSEN",
        error instanceof Error ? error.message : "Cannot loosen rule below active level floor.",
        floor
          ? `Keep ${rule ?? "the rule"} at ${floor} or stricter for the active level.`
          : "Choose a mode at or above the active level floor.",
      ),
      rule,
      file: "tenet.yaml",
    };
  }
  if ((error as { code?: unknown })?.code === "TN-POLICY-RULE") {
    return {
      ...fail(
        "TN-POLICY-RULE",
        error instanceof Error ? error.message : "Unknown policy rule.",
        "Choose a registered policy rule.",
      ),
      rule: typeof (error as { rule?: unknown }).rule === "string"
        ? (error as { rule: string }).rule
        : null,
    };
  }
  if (error instanceof Error && (error as Error & { finding?: Finding }).finding) {
    return (error as Error & { finding: Finding }).finding;
  }
  return fail(
    "TN-USAGE-RULES",
    error instanceof Error ? error.message : String(error),
    "Run `tenet rules [rule] [observe|advise|enforce]`.",
  );
}

type RulesDependencies = { rules?: typeof rules };

export function makeRulesCommand(dependencies: RulesDependencies = {}): CommandSpec {
  const update = dependencies.rules ?? rules;
  return {
    ...commandHelp.rules,
    async run(context) {
      const [ruleId, mode, ...extra] = context.args;
      if (extra.length > 0 || mode !== undefined &&
          !["observe", "advise", "enforce"].includes(mode)) {
        return { findings: [fail(
          "TN-USAGE-RULES",
          "Use zero, one, or two rule arguments.",
          "Run `tenet rules [rule] [observe|advise|enforce]`.",
        )] };
      }
      try {
        const value = await update(ruleId, mode as GateRuleMode | undefined, {
          cwd: context.cwd,
          now: context.now(),
        });
        if (!context.json) {
          if ("rules" in value) {
            context.stdout.write(`${value.rules.map((item) =>
              `${item.rule} ${item.mode} · would block ${item.would_block_count} · not useful ${item.not_useful_count}`)
              .join("\n")}\n`);
          } else {
            context.stdout.write(`${value.rule} ${value.previous_mode} → ${value.mode}.\n`);
          }
        }
        return { result: context.json ? value : null, findings: [] };
      } catch (error) {
        const finding = commandFinding(error);
        return {
          findings: [finding],
          exitCode: exitCodeFor([finding]),
        };
      }
    },
  };
}

export const rulesCommand = makeRulesCommand();
