import { forgeRepository } from "../core/git.js";
import type { ReceiptKey } from "../core/sign.js";
import { approvalsTable, type ApprovalsTable } from "../policy/approvals-table.js";
import { listAreas, type Area } from "../policy/areas.js";
import { loadPolicy, ruleMode } from "../policy/index.js";
import type { Policy } from "../policy/types.js";
import { protectedCoverage, protectedTarget, runEvidence, signedAreaHealth, signedRunList, type RunEvidence, type RunList } from "./readiness-evidence.js";

/** R-143. Reading only: nothing here runs a check or stops work. */
export type Criterion = "met" | "missing" | "unknown" | "not-claimed";
export type ReadinessState = "ready" | "unknown" | "declined";
type CriterionName = "owner" | "checks" | "protected-paths" | "environment" | "checks-speed-stability" | "health";
export type AreaReport = {
  name: string;
  source: Area["source"];
  owners: string[];
  state: ReadinessState;
  criteria: Record<CriterionName, Criterion>;
  lanes_held: ("express" | "quick")[];
  /** Present only for an area that configures readiness checks. */
  evidence?: {
    mode: "report only"; window: Pick<RunEvidence, "from" | "to"> | null; runs: number; successful_runs: number;
    listed_to: string | null; missing: string[];
  };
};
export type ReadinessReport = { areas: AreaReport[]; approvals: ApprovalsTable; notes?: string[] };
export type EvidenceOptions = { asOf?: Date; key?: ReceiptKey | null };

function stateOf(criteria: AreaReport["criteria"], holding: ReadinessState | undefined): ReadinessState {
  return holding === "declined"
    ? "declined"
    : Object.values(criteria).every((value) => value === "met" || value === "not-claimed") ? "ready" : "unknown";
}

function healthCriterion(holding: ReadinessState | undefined): Criterion {
  return holding === "ready" ? "met" : holding === "declined" ? "missing" : "unknown";
}

function lanesHeld(state: ReadinessState): AreaReport["lanes_held"] {
  return state === "ready" ? [] : ["express", "quick"];
}

export async function readinessReport(
  cwd: string,
  health: Readonly<Record<string, ReadinessState>> = {},
  evidence: EvidenceOptions = {},
): Promise<ReadinessReport> {
  const policy = await loadPolicy({ cwd });
  if (policy.readiness?.areas) return evidencedReport(cwd, policy, health, evidence);
  const pinned = Object.keys(policy.checks ?? {}).some((name) => !name.startsWith("x-"));
  const guarded = ruleMode(policy, "protected-surfaces") === "enforce";
  const areas = listAreas(policy).map((area): AreaReport => {
    const holding = health[area.name];
    const criteria: AreaReport["criteria"] = {
      owner: area.owners.length ? "met" : "missing",
      checks: pinned ? "met" : "missing",
      "protected-paths": guarded ? "met" : "missing",
      // Nothing records these without configured checks, so they are never assumed.
      environment: "unknown",
      "checks-speed-stability": "unknown",
      health: healthCriterion(holding),
    };
    const state = stateOf(criteria, holding);
    return { name: area.name, source: area.source, owners: area.owners, state, criteria, lanes_held: lanesHeld(state) };
  });
  return { areas, approvals: approvalsTable(policy) };
}

/** An owner resolves when the policy knows the person the area names. */
function resolves(policy: Policy, owner: string): boolean {
  const name = owner.replace(/^@/, "").toLowerCase();
  return (policy.owners ?? []).some((entry) => [entry.id, entry.name, ...entry.forge_accounts ?? []]
    .some((value) => value?.toLowerCase() === name));
}

/** The project configured limits, so each area is projected from the default branch's policy and its evidence. */
async function evidencedReport(
  cwd: string,
  workspace: Policy,
  health: Readonly<Record<string, ReadinessState>>,
  options: EvidenceOptions,
): Promise<ReadinessReport> {
  const target = await protectedTarget(cwd, workspace.health?.integration_anchor?.default_branch);
  const governed = target ? await loadPolicy({ cwd, ref: target.commit }) : undefined;
  const policy = governed ?? workspace;
  const limits = governed?.readiness?.areas ?? {};
  const declared = { ...workspace.readiness?.areas, ...limits };
  const repository = await forgeRepository(cwd) ?? policy.health?.integration_anchor?.repository?.toLowerCase();
  const asOf = options.asOf ?? new Date();
  const found: RunList | undefined = options.key && governed && repository
    ? target && await signedRunList(cwd, options.key, repository, asOf, target.commit) : undefined;
  const observedHealth = options.key && governed && target && repository
    ? await signedAreaHealth(cwd, options.key, repository, target, asOf) : {};
  const listed = listAreas(policy);
  const coverage = target && governed
    ? await protectedCoverage(cwd, target.commit, governed, ruleMode(governed, "protected-surfaces") === "enforce") : undefined;
  const areas: AreaReport[] = [];
  for (const area of listed) {
    const holding = health[area.name] ?? observedHealth[area.name];
    const limit = limits[area.name]?.max_run_minutes;
    const anyPinned = Object.keys(policy.checks ?? {}).some((name) => !name.startsWith("x-"));
    const criteria: AreaReport["criteria"] = {
      owner: !governed ? "unknown" : area.owners.some((owner) => resolves(governed, owner)) ? "met" : "missing",
      checks: !governed ? "unknown" : anyPinned ? "met" : "missing",
      "protected-paths": coverage?.state ?? "unknown",
      // Nothing is claimed about the machines the runs used.
      environment: "not-claimed",
      "checks-speed-stability": "unknown",
      health: healthCriterion(holding),
    };
    let shown: AreaReport["evidence"];
    if (declared[area.name]) {
      const missing: string[] = [];
      shown = { mode: "report only", window: null, runs: 0, successful_runs: 0, listed_to: null, missing };
      if (!target || !governed) {
        missing.push("the default branch is not known here; run git remote set-head origin <branch>");
      } else if (limit === undefined) missing.push("the default branch policy sets no run time limit for this area");
      else if (!repository) missing.push("this repository has no repository identity");
      else if (!found) missing.push("no key to verify the signed list of test runs is available here");
      else {
        const sample = await runEvidence({
          cwd, target, workflow: governed.ci?.test_workflow ?? "Tenet tests", maxRunMinutes: limit, found, asOf,
        });
        criteria["checks-speed-stability"] = sample.state;
        shown.window = { from: sample.from, to: sample.to };
        shown.runs = sample.runs;
        shown.successful_runs = sample.successful_runs;
        shown.listed_to = sample.listed_to;
        missing.push(...sample.missing);
      }
      missing.push(...coverage?.missing ?? []);
      if (criteria.health === "unknown") missing.push("health: no protected area result is available to this report");
    }
    const state = stateOf(criteria, holding);
    areas.push({ name: area.name, source: area.source, owners: area.owners, state, criteria,
      lanes_held: lanesHeld(state), ...(shown ? { evidence: shown } : {}) });
  }
  const unknown = Object.keys(declared).filter((name) => !listed.some((area) => area.name === name));
  return { areas, approvals: approvalsTable(policy),
    ...(unknown.length ? { notes: unknown.map((name) => `readiness.areas.${name} names no area`) } : {}) };
}

export function readinessText(report: ReadinessReport): string {
  const table = report.approvals;
  const lines = report.areas.length ? [] : ["No areas: declare `areas` in tenet.yaml or add a CODEOWNERS file."];
  for (const area of report.areas) {
    const open = Object.entries(area.criteria).filter(([, value]) => value !== "met" && value !== "not-claimed");
    lines.push(`${area.name}: ${area.state} (owners: ${area.owners.join(", ") || "none"})`);
    if (open.length) lines.push(`  not met: ${open.map(([name, value]) => `${name} ${value}`).join(", ")}`);
    if (area.lanes_held.length) {
      lines.push(`  not ready for ${area.lanes_held.join(" or ")} work (report only; Tenet does not stop it)`);
    }
    if (area.evidence) {
      const { mode, window, runs, successful_runs, listed_to, missing } = area.evidence;
      lines.push(`  evidence: ${mode}${window ? ` · ${window.from} to ${window.to}` : ""} · ` +
        `${runs} completed runs, ${successful_runs} successful${listed_to ? ` · listed to ${listed_to}` : ""} · environment not claimed`);
      if (missing.length) lines.push(`  missing: ${missing.join("; ")}`);
    }
  }
  lines.push(...report.notes ?? []);
  lines.push(`Human decisions by lane: express ${table.express}, quick ${table.quick}, careful ${table.careful}, ` +
    `deep ${table.deep}; protected changes ${table.protected} (report only)`);
  return lines.join("\n") + "\n";
}
