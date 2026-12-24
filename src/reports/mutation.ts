// CP-0036 (R-151): reads a mutation report into the evidence §1 `mutation_counts` names. Tenet never runs a
// mutation tool. The input is the open mutation-testing-report-schema JSON (non-normative example: Stryker).
// A count the report cannot supply is left out: unknown is never zero.

import { malformedReport } from "./errors.js";

export type MutationCounts = Partial<Record<
  "eligible" | "generated" | "executed" | "killed" | "survived" | "invalid" | "equivalent" | "timed_out" | "excluded"
  | "x-no_coverage" | "x-pending", number>>;
export type MutationSummary = { counts: MutationCounts; catching_tests?: { value: number; unit: "test case" } };

const names = ["eligible", "generated", "executed", "killed", "survived", "invalid", "equivalent", "timed_out", "excluded"] as const;
const statuses = ["Killed", "Survived", "NoCoverage", "CompileError", "RuntimeError", "Timeout", "Ignored", "Pending"] as const;
type Status = (typeof statuses)[number];

function require(condition: unknown): asserts condition {
  if (!condition) throw new Error("invalid mutation report");
}

function object(value: unknown): Record<string, unknown> {
  require(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function checkDepth(value: unknown, depth: number): void {
  if (typeof value !== "object" || value === null) return;
  require(depth <= 64);
  for (const child of Object.values(value)) checkDepth(child, depth + 1);
}

function repositoryPath(file: string): string {
  const portable = file.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
  require(portable && !portable.startsWith("/") && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(portable) &&
    !portable.includes("\0") && !portable.split("/").includes(".."));
  return portable;
}

function read(bytes: Uint8Array): MutationSummary {
  require(bytes.byteLength <= 52_428_800);
  const data = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown);
  checkDepth(data, 1);
  require(typeof data.schemaVersion === "string");
  const found = new Map<Status, number>(statuses.map((status) => [status, 0]));
  const files = new Set<string>();
  const catching = new Set<string>();
  let attributed = true;
  let generated = 0;
  for (const [name, file] of Object.entries(object(data.files))) {
    const relative = repositoryPath(name);
    require(!files.has(relative));
    files.add(relative);
    const mutants = object(file).mutants;
    require(Array.isArray(mutants));
    const ids = new Set<string>();
    for (const value of mutants) {
      require(++generated <= 20_000);
      const mutant = object(value);
      require(typeof mutant.id === "string" && !ids.has(mutant.id));
      ids.add(mutant.id);
      const status = mutant.status as Status;
      require(found.has(status));
      found.set(status, (found.get(status) ?? 0) + 1);
      if (status !== "Killed") continue;
      const killers = mutant.killedBy;
      require(killers === undefined || Array.isArray(killers) && killers.every((test) => typeof test === "string" && test));
      if (!killers?.length) attributed = false;
      for (const test of (killers ?? []) as string[]) catching.add(test);
    }
  }
  const count = (status: Status) => found.get(status) ?? 0;
  const pending = count("Pending");
  const counts: MutationCounts = {
    generated,
    // While mutants are pending, what ran and how it ended is not yet known.
    ...(pending ? { "x-pending": pending } : {
      executed: count("Killed") + count("Survived") + count("Timeout"),
      killed: count("Killed"), survived: count("Survived"), timed_out: count("Timeout"),
    }),
    invalid: count("CompileError") + count("RuntimeError"),
    excluded: count("Ignored"),
    "x-no_coverage": count("NoCoverage"),
  };
  return { counts, ...(!pending && attributed ? { catching_tests: { value: catching.size, unit: "test case" } } : {}) };
}

export function readMutationReport(bytes: Uint8Array, shownPath = "mutation report"): MutationSummary {
  try {
    return read(bytes);
  } catch {
    throw malformedReport(shownPath, "mutation");
  }
}

/** Every denominator on its own line, `unknown` where the report supplies none. */
export function describeMutation(summary: MutationSummary): string[] {
  const { counts, catching_tests: catching } = summary;
  return [
    ...names.map((name) => `${name}: ${counts[name] ?? "unknown"}`),
    ...(["x-no_coverage", "x-pending"] as const).flatMap((name) => counts[name] ? [`${name.slice(2)}: ${counts[name]}`] : []),
    `catching_tests: ${catching ? `${catching.value} (unit: ${catching.unit})` : "unknown"}`,
    ...countProblems(counts),
  ];
}

/** Contradictions between supplied counts. An unknown count is never assumed to be zero or anything else. */
export function countProblems(counts: MutationCounts): string[] {
  const problems: string[] = [];
  const atMost = (parts: Array<keyof MutationCounts>, whole: keyof MutationCounts) => {
    const total = parts.reduce((sum, name) => sum + (counts[name] ?? 0), 0);
    const limit = counts[whole];
    if (limit !== undefined && total > limit) problems.push(`counts do not add up: ${parts.join(" + ")} exceeds ${whole}`);
  };
  atMost(["executed", "invalid", "excluded", "x-no_coverage", "x-pending"], "generated");
  atMost(["killed", "survived", "timed_out"], "executed");
  // Every executed mutant ends in one of the three, so with all of them known a shortfall is a contradiction too.
  const { executed, killed, survived, timed_out: timedOut } = counts;
  if (executed !== undefined && killed !== undefined && survived !== undefined && timedOut !== undefined &&
      killed + survived + timedOut < executed) {
    problems.push("counts do not add up: killed + survived + timed_out is less than executed");
  }
  return problems;
}
