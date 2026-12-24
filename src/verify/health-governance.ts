import { jcs } from "../core/hash.js";
import { message } from "../core/messages.js";
import { match } from "../policy/index.js";
import { ruleMode } from "../policy/modes.js";
import type { TenetYaml } from "../types/generated.js";
import { ascii, resolveHealthOwners, type ChangedPath, type HealthFacts, type HealthResult, type Indicator } from "./health.js";
import { attributedStrength } from "./person-present.js";

const day = 86_400_000;

export type HealthWaiver = {
  id?: string;
  kind: string;
  name: string;
  evaluation_id: string;
  target: string;
  scope: { area: string; indicator: string };
  actor: { forge_account?: string };
  proof: { strength: string };
  reason: string;
  expiry?: string;
};
type WaiverInput = {
  policy: HealthFacts["policy"];
  area: HealthFacts["areas"] extends ReadonlyMap<string, infer A> ? A | undefined : never;
  indicator: Indicator;
  subject: { evaluation_id: string; author: string; committers: string[]; bots: string[] };
  claim: { id: string; area: string; status: HealthResult["status"] };
  decision: HealthWaiver;
  evaluatedAt: Date;
};
export type WaiverResult =
  | { disposition: "waived"; label?: "self-waived"; verifiedCredit: 0 }
  | { code: string; diagnostics?: { code: string; message: string }[]; status?: "regressed"; claimResult?: "failed";
      verdict?: "refuse"; disposition?: "blocks"; gateCredit?: 0; reasons?: string[] };

export function defaultHealthWaiverExpiry(issuedAt: Date, maximumDays = 30): string {
  return new Date(issuedAt.getTime() + Math.min(30, maximumDays) * day).toISOString().replace(".000Z", "Z");
}

export function evaluateHealthWaiver(input: WaiverInput): WaiverResult {
  const { claim, decision, policy, subject } = input;
  const owners = resolveHealthOwners(policy, input.area, input.indicator);
  if (!owners.length) return { code: "TN-GATE-UNKNOWN" };
  if (!decision.actor.forge_account ||
      !policy.owners?.some((owner) => owners.includes(owner.id) && owner.forge_accounts?.includes(decision.actor.forge_account ?? ""))) {
    return { code: "TN-DEC-ACTOR" };
  }
  if (claim.status !== "regressed" || decision.kind !== "waive" || decision.name !== "accept-health-regression" ||
    decision.target !== claim.id || decision.scope.indicator !== claim.id || decision.scope.area !== claim.area ||
    !decision.reason.trim() || !attributedStrength(decision.proof.strength, policy.level)) {
    return { code: "TN-DEC-ACTOR" };
  }
  const self = [subject.author, ...subject.committers, ...subject.bots].includes(decision.actor.forge_account);
  if (self && (policy.level === "verify" || policy.level === "assure")) return { code: "TN-GATE-SELF-WAIVE" };
  const expiry = Date.parse(decision.expiry ?? "");
  if (!Number.isFinite(expiry) || expiry <= input.evaluatedAt.getTime()) return { code: "TN-WAIVER-EXPIRED" };
  if (decision.evaluation_id !== subject.evaluation_id) {
    return {
      status: "regressed", claimResult: "failed", verdict: "refuse", disposition: "blocks",
      gateCredit: 0, reasons: ["TN-GATE-CLAIM"], code: "TN-HEALTH-REGRESSED",
      diagnostics: [{ code: "TN-DEC-STALE", message: message("TN-DEC-STALE", {
        actual: decision.evaluation_id, expected: subject.evaluation_id,
      }).message }],
    };
  }
  return { disposition: "waived", verifiedCredit: 0, ...(self ? { label: "self-waived" as const } : {}) };
}

export type HealthObservation = {
  work_id: string;
  indicator: string;
  fp_key?: string;
  surfaced_at: string;
  not_useful?: boolean;
  adjudicated_false_block?: boolean;
  waived?: boolean;
  override?: boolean;
};

export function healthCounters(observations: HealthObservation[], owners: string[], now: Date) {
  const works = new Set<string>();
  const findings = new Set<string>();
  const unhelpful = new Set<string>();
  const falseBlocks = new Set<string>();
  const waived = new Set<string>();
  const overrides = new Set<string>();
  for (const observation of observations) {
    const at = Date.parse(observation.surfaced_at);
    if (!Number.isFinite(at) || at > now.getTime() || at <= now.getTime() - 30 * day) continue;
    works.add(observation.work_id);
    const key = jcs([observation.work_id, observation.indicator, observation.fp_key ?? null]);
    if (observation.fp_key !== undefined) {
      findings.add(key);
      if (observation.not_useful) unhelpful.add(key);
    }
    if (observation.adjudicated_false_block) falseBlocks.add(observation.work_id);
    if (observation.waived) waived.add(key);
    if (observation.override) overrides.add(key);
  }
  const enough = works.size >= 20 && findings.size >= 10;
  return {
    owners: [...new Set(owners)].sort(ascii), evaluatedChanges: works.size, surfacedFindings: findings.size,
    notUseful: unhelpful.size, adjudicatedFalseBlocks: falseBlocks.size, waived: waived.size,
    overrides: overrides.size, status: enough ? "measured" : "insufficient-sample",
    demotionFlag: enough && (unhelpful.size * 10 > findings.size || falseBlocks.size * 100 > works.size * 2),
  };
}

const trustPatterns = [".tenet/health-baseline.json", "tenet.yaml", "tenet.lock", ".gitattributes",
  "CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS", ".github/workflows/**"];
const mechanics = ["**/*.{test,spec}.{ts,tsx,js,jsx,mjs,cjs}", "**/test_*.py", "**/*_test.{go,py}",
  "**/*Test.java", "**/tests/**", "**/tsconfig*.json", "**/biome.json", "**/package-lock.json",
  "**/package.json", "scripts/**", "**/*config.*"];
type TamperChange = Omit<ChangedPath, "hunks"> & { hunks: (ChangedPath["hunks"][number] & { added?: string[] })[] };
type TamperPolicy = Pick<TenetYaml, "protect"> & HealthFacts["policy"];
export function healthTamper(policy: TamperPolicy, changes: TamperChange[], weakened: string[]) {
  const protectedPaths = new Set<string>();
  const suppressions = new Set<string>();
  const watch = new Set<string>();
  const patterns = Object.values(policy.health?.indicators ?? {}).flatMap((indicator) => {
    if (ruleMode(policy, "health-ratchet") === "observe" || (indicator.mode ?? "observe") === "observe") return [];
    return policy.checks?.[indicator.check]?.suppression_patterns ?? [];
  });
  for (const change of changes) {
    const paths = [...new Set([change.before, change.after].filter((file): file is string => Boolean(file)))];
    for (const file of paths) {
      if (match([...trustPatterns, ...(policy.protect ?? [])], file)) protectedPaths.add(file);
    }
    const file = change.after;
    if (!file || protectedPaths.has(file)) continue;
    const lines = change.hunks.flatMap((hunk) => hunk.added ?? []);
    if (patterns.some((pattern) => lines.some((line) => line.includes(pattern)))) suppressions.add(file);
    else if (lines.some((line) => /\b(?:disable|ignore|suppress|ts-nocheck)\b/i.test(line)) || match(mechanics, file)) watch.add(file);
  }
  const rules = [
    ...(protectedPaths.size ? ["protected-surfaces"] : []),
    ...(suppressions.size || weakened.length ? ["tests-not-weakened"] : []),
  ];
  return {
    rules, protectedPaths: [...protectedPaths].sort(ascii), suppressionPaths: [...suppressions].sort(ascii),
    watch: [...watch].sort(ascii), section: watch.size ? "! Tamper watch:" : undefined,
    blocks: rules.some((rule) => ruleMode(policy, rule) === "enforce"),
    ...(protectedPaths.size ? { decision: "change-policy" } : {}),
  };
}
