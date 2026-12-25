import { catFileBatch, git } from "../core/git.js";
import { mapDiff } from "../core/diff-mapper.js";
import { validate } from "../core/schema.js";
import { match, type Policy } from "../policy/index.js";
import { healthAreaDefinitions } from "../policy/load.js";
import { jcs, sha256 } from "../core/hash.js";
import type { Decision, HealthBaseline, ProofCard } from "../types/generated.js";
import { decisionRecordFilter, decisionRevision, sameLogin } from "./decisions.js";
import { delegationGiverAccount, type DelegationHealthContext } from "./delegation-replies.js";
import { storedDecisionValid } from "./person-present.js";
import { evaluateHealth, healthCheckScope, protectedHealthCheck, reportSlots, type HealthResult, type Indicator } from "./health.js";
import { evaluateHealthWaiver, healthTamper, type HealthObservation } from "./health-governance.js";
import { stricterBaseline } from "./health-effective.js";
import type { Observation, Overlay } from "./health-tighten.js";
import type { BundleData, VerificationBundle } from "./bundle.js";
import type { SupervisionBinding } from "./health-supervision.js";

export function healthCard(results: HealthResult[], watch: string[] = []): NonNullable<ProofCard["health"]> {
  const totals = { holding: 0, improved: 0, regressed: 0, waived: 0, unknown: 0, n_a: 0 };
  const sections: NonNullable<ProofCard["health"]>["sections"] = {
    blocking_regressed: [], tamper_watch: [...watch].sort(), stale: [], config_changed: [], unknown: [],
    waived: [], advisory_regressed: [], improved: [], holding: [],
  };
  for (const item of results) {
    const key = item.status === "not-applicable" ? "n_a" : item.status;
    totals[key] += 1;
    const id = item.area + "::" + item.indicator;
    const title = [id, item.code, ...(item.coverage_unverified ? ["coverage_unverified"] : []), ...(item.supervision_reason ? [item.supervision_reason] : []), ...(item.findingKeys ?? []).map((key) => item.indicator + "/" + key),
      ...(item.lowSample ? ["low sample"] : [])].filter(Boolean).join(" · ");
    if (item.advisory === "baseline stale") sections.stale.push(id);
    if (item.status === "regressed") (item.blocks ? sections.blocking_regressed : sections.advisory_regressed).push(title);
    else if (item.status === "unknown" && item.code === "TN-HEALTH-CONFIG-CHANGED") sections.config_changed.push(title);
    else if (item.status === "unknown") sections.unknown.push(title);
    else if (item.status !== "not-applicable") sections[item.status].push(title);
    if (item.cyclicEdges) {
      const target = item.blocks ? sections.blocking_regressed : sections.advisory_regressed;
      for (const edge of item.cyclicEdges) if (edge.hint) target.push(edge.hint);
    }
  }
  return { totals, sections };
}

async function readBaseline(base: string, cwd: string): Promise<HealthBaseline | undefined> {
  const filename = ".tenet/health-baseline.json";
  const data = (await catFileBatch(base, [filename], { cwd, allowMissing: true })).get(filename);
  if (!data || data.length > 52_428_800) return undefined;
  try {
    const parsed: unknown = JSON.parse(data.toString("utf8"));
    return validate("health-baseline", parsed).ok ? parsed as HealthBaseline : undefined;
  } catch { return undefined; }
}

/** CP-0062: the reviewed floor at one commit, with the digest of its exact bytes (#153 CP-0062 §1). */
export async function readHealthFloor(commit: string, cwd: string): Promise<{ sha256: string; baseline: HealthBaseline } | undefined> {
  const filename = ".tenet/health-baseline.json";
  const data = (await catFileBatch(commit, [filename], { cwd, allowMissing: true })).get(filename);
  const baseline = await readBaseline(commit, cwd);
  return data && baseline ? { sha256: sha256(data), baseline } : undefined;
}

/** CP-0062: one tightening observation per evaluated indicator, keyed like the floor's entries. */
export function healthTighteningObservations(policy: Policy, results: readonly HealthResult[]): Record<string, Observation> {
  const output: Record<string, Observation> = {};
  for (const result of results) {
    const indicator = policy.health?.indicators[result.indicator];
    if (!indicator || !result.tool || !result.scope_digest || !result.observed) continue;
    output[result.area + "::" + result.indicator] = {
      status: result.status, mode: result.mode, kind: indicator.kind,
      scope: indicator.kind === "finding_set" ? indicator.scope : "area",
      ...(indicator.kind === "scalar" ? { direction: indicator.direction } : {}),
      identity: { tool: result.tool.name, tool_version: result.tool.version, config_digest: result.tool.config_digest,
        scope_digest: result.scope_digest },
      limits: result.observed,
    };
  }
  return output;
}

export function healthSupervisionSubject(policy: Policy, results: readonly HealthResult[]) {
  const unique = new Map<string, { check: string; slot: string; digest: string }>();
  for (const result of results) {
    const check = policy.health?.indicators[result.indicator]?.check;
    if (check && result.runner_receipt_digest) unique.set(jcs([check, "report", result.runner_receipt_digest]),
      { check, slot: "report", digest: result.runner_receipt_digest });
  }
  const receipts = [...unique.values()].sort((left, right) => left.check < right.check ? -1 : left.check > right.check ? 1 : 0);
  const unverified = [...new Set(results.filter((result) => result.coverage_unverified).flatMap((result) => {
    const check = policy.health?.indicators[result.indicator]?.check;
    return check ? [check] : [];
  }))].sort();
  return receipts.length || unverified.length ? { runner_receipts: receipts, ...(unverified.length ? { coverage_unverified: unverified } : {}) } : undefined;
}

export async function collectHealth(
  tested: VerificationBundle["tested"], policy: Policy, bundles: BundleData[], cwd: string,
  weakened: string[], laneChecks?: string[], automatic?: Overlay | null,
) {
  const [mapped, reviewed, tree] = await Promise.all([
    mapDiff(tested.base, tested.commit, cwd).catch(() => undefined),
    readBaseline(tested.base, cwd),
    git(["ls-tree", "-r", "-z", "--name-only", tested.commit], { cwd }),
  ]);
  const limits = reviewed && automatic !== undefined ? stricterBaseline(reviewed, automatic, policy) : undefined;
  const baseline = limits?.baseline ?? reviewed;
  const areas = healthAreaDefinitions(policy);
  const files = tree.split("\0").filter(Boolean);
  const changes = mapped?.changes;
  const reports = reportSlots(bundles, policy);
  const expectedPaths = (area: string, indicator: Indicator): string[] => {
    const paths = areas.get(area)?.paths ?? [];
    const scope = indicator.scope_globs.length ? indicator.scope_globs : paths;
    const touchedOnly = indicator.kind === "finding_set" && indicator.scope !== "area" && changes?.every((change) =>
      !(change.before && !change.after));
    const candidates = touchedOnly ? changes?.flatMap((change) => change.after ? [change.after] : []) ?? [] : files;
    return candidates.filter((file) => match(paths, file) && match({ include: scope, exclude: indicator.exclude_globs }, file));
  };
  for (const slot of reports) {
    const check = policy.checks?.[slot.check];
    const protectedCheck = protectedHealthCheck(check, [slot]);
    if (!protectedCheck || !check?.tool) continue;
    if (slot.runnerReceipt !== undefined && check.tool.name.toLowerCase() !== "tenet") {
      slot.supervisionRejected = true;
      continue;
    }
    const indicators = Object.entries(policy.health?.indicators ?? {}).filter(([, indicator]) => indicator.check === slot.check);
    const paths = [...new Set(indicators.flatMap(([_, indicator]) => expectedPaths(indicator.area, indicator)))].sort();
    const blobs = await catFileBatch(tested.commit, paths, { cwd, allowMissing: true });
    const modules = indicators.some(([, indicator]) => indicator.kind === "finding_set" && indicator.rule_scope === "architecture")
      ? Object.keys(policy.health?.architecture?.modules ?? {}).sort().map((id) => ({ id, units: ["edges", "parser"] })) : [];
    const pinned = (key: string) => typeof Reflect.get(check, key) === "string" && /^sha256:[a-f0-9]{64}$/.test(Reflect.get(check, key))
      ? Reflect.get(check, key) as string : undefined;
    const scopes = healthCheckScope(slot.check, indicators.map(([, indicator]) => indicator), areas);
    if (scopes.conflict) {
      slot.supervisionReason = scopes.conflict;
      continue;
    }
    const computedScope = scopes.scope;
    const scopePin = pinned("x-health-scope-sha256");
    if (scopePin && computedScope && scopePin !== computedScope) slot.supervisionReason = "x-health-scope-sha256 differs from the policy scope digest.";
    if (!computedScope && !scopePin) slot.supervisionReason = "Missing x-health-scope-sha256 for a check without a pinned indicator scope.";
    const scopeDigest = computedScope ?? scopePin ?? "";
    const edgeDigest = pinned("x-expected-edge-digest");
    const executable = pinned("x-executable-sha256");
    if (!executable) slot.supervisionReason ??= "Missing x-executable-sha256 in the pinned check.";
    slot.supervision = {
      repository: slot.repository ?? "", run_id: slot.runId ?? "", attempt: slot.attempt ?? 1, check: slot.check,
      ...(slot.slot ? { slot: slot.slot } : {}), tested_commit: slot.testedCommit ?? tested.commit, base_commit: slot.baseCommit ?? tested.base,
      executable_sha256: executable ?? "",
      config_sha256: check.tool.config_digest,
      expected_scope: { digest: scopeDigest, files: paths.flatMap((name) => {
        const bytes = blobs.get(name);
        return [{ path: name, source_sha256: bytes ? "sha256:" + sha256(bytes) : "" }];
      }), modules },
      ...(edgeDigest ? { expected_edge_digest: edgeDigest } : {}),
    } satisfies SupervisionBinding;
  }
  const results = evaluateHealth({ policy, areas, reports, expectedPaths,
    ...(mapped ? { subject: { target: tested.base, diffBase: mapped.diffBase, tested: tested.commit } } : {}),
    ...(changes ? { changes } : {}), ...(baseline ? { baseline } : {}), ...(laneChecks ? { laneChecks } : {}) });
  const tamper = healthTamper(policy, changes ?? [], weakened);
  return { results, tamper, areas, incomparable: limits?.incomparable ?? [] };
}

export function laneHealthChecks(policy: Policy, lane?: "express" | "quick" | "careful" | "deep"): string[] {
  return lane ? policy.lane_checks?.[lane] ?? [] : [...new Set(Object.values(policy.lane_checks ?? {}).flat())];
}

export function healthObservations(results: HealthResult[], work: string, at: string): HealthObservation[] {
  return results.filter(({ status }) => status !== "unknown" && status !== "not-applicable").flatMap((result) => {
    const root = { work_id: work, indicator: result.indicator, surfaced_at: at, waived: result.status === "waived" };
    return result.findingKeys?.length ? result.findingKeys.map((key) => ({ ...root, fp_key: key })) : [root];
  });
}

export function recordedHealthDecisions(files: Record<string, string>, repository: string, pr: number,
  context?: DelegationHealthContext, level?: string) {
  const records: { decision: Decision; account?: string; record_key?: string }[] = [];
  const active = decisionRecordFilter(Object.entries(files), repository);
  for (const [file, raw] of Object.entries(files)) {
    if (!file.startsWith("observations/pr-" + pr + "/")) continue;
    try {
      const entry = JSON.parse(raw);
      const decision: unknown = entry.data?.decision;
      if (entry.kind !== "decision-observation" || entry.data?.repository !== repository ||
          entry.data?.pr !== pr || !active(file, entry.data) || !validate("decision", decision).ok ||
          !storedDecisionValid(Object.entries(files), decision as Record<string, unknown>, { repository, level,
            received_at: typeof entry.data.observation?.created_at === "string" ? entry.data.observation.created_at : undefined })) continue;
      const delegated = Reflect.get(decision as object, "x-delegation") !== undefined;
      const account = delegated ? delegationGiverAccount(Object.entries(files), repository, pr, decision as Decision,
        String(entry.data.observation?.created_at ?? ""), context) : entry.data.observation?.forge_actor;
      const key = /^observations\/pr-[1-9][0-9]*\/([0-9a-f]{64})\.json$/.exec(file)?.[1];
      records.push({ decision: decision as Decision, ...(typeof account === "string" ? { account } : {}),
        ...(key ? { record_key: key } : {}) });
    } catch { continue; }
  }
  return records;
}

export function applyHealthDecisions(input: {
  results: HealthResult[];
  policy: Policy;
  areas: Awaited<ReturnType<typeof collectHealth>>["areas"];
  records: ReturnType<typeof recordedHealthDecisions>;
  tested: VerificationBundle["tested"];
  evaluation: string;
  subject: { author: string; committers: string[] };
  now: Date;
  appliedWaiver?: (id: string | undefined) => void;
}) {
  const { policy, results, areas, records, tested, evaluation, subject, now } = input;
  const bots = policy.bots?.flatMap((bot) => bot.forge_accounts ?? []) ?? [];
  const notes: string[] = [];
  for (const result of results) {
    const indicator = policy.health?.indicators[result.indicator];
    if (!indicator || result.status !== "regressed") continue;
    const eligible = records.filter(({ decision, account }) => account && decision.name === "accept-health-regression" &&
      decision.kind === "waive" && decision.target === result.indicator && decision.proof.policy_revision === decisionRevision(tested.base) &&
      decision.subject.digest === decisionRevision(tested.commit) && decision.subject.base === decisionRevision(tested.base));
    const different = new Set(eligible.filter(({ decision }) => decision.evaluation_id === evaluation)
      .map(({ decision }) => jcs({ scope: decision.scope ?? null, expiry: decision.expiry ?? null })));
    if (different.size > 1) continue;
    for (const { decision, account, record_key } of eligible) {
      // At `assure` it is the owner, with every account they list, who must not have written the change.
      const written = [subject.author, ...subject.committers, ...bots];
      if (policy.level === "assure" && policy.owners?.some((owner) => account && owner.forge_accounts?.includes(account) &&
          owner.forge_accounts.some((own) => written.some((writer) => sameLogin(own, writer))))) {
        notes.push("TN-GATE-SELF-WAIVE " + result.indicator);
        continue;
      }
      const scope = decision.scope;
      if (!scope || typeof scope !== "object" || !("area" in scope) || typeof scope.area !== "string" ||
          !("indicator" in scope) || typeof scope.indicator !== "string") continue;
      const verdict = evaluateHealthWaiver({
        policy, area: areas.get(result.area), indicator,
        subject: { ...subject, evaluation_id: evaluation, bots },
        claim: { id: result.indicator, area: result.area, status: result.status },
        decision: {
          kind: decision.kind, name: decision.name ?? "", evaluation_id: decision.evaluation_id ?? "",
          target: decision.target, scope: { area: scope.area, indicator: scope.indicator },
          actor: account ? { forge_account: account } : {}, proof: decision.proof, reason: decision.reason ?? "",
          ...(decision.expiry ? { expiry: decision.expiry } : {}),
        }, evaluatedAt: now,
      });
      if (verdict.disposition === "waived") {
        input.appliedWaiver?.(decision.id ?? record_key);
        result.status = "waived";
        result.blocks = false;
        result.gateCredit = 0;
        delete result.code;
        notes.push(result.indicator + (verdict.label ? " · " + verdict.label : " · waived"));
        break;
      }
      notes.push(...(verdict.diagnostics ?? []).map(({ code, message }) => code + " " + message));
      if (!verdict.diagnostics?.length) notes.push(verdict.code + " " + result.indicator);
    }
  }
  return notes;
}
