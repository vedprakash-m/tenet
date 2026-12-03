import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { level } from "../../../dist/commands/level.js";
import { rules } from "../../../dist/commands/rules.js";
import { writeRefFiles } from "../../../dist/core/git.js";
import { evaluateGate, GatePolicyError, incompatiblePolicyGate, mergePolicy, validateBacktest } from "../../../dist/kernel/gate.js";
import type {
  BacktestManifest,
  GateInput,
  GateResult,
  PolicyDecision,
  PolicyLayer,
} from "../../../dist/types/cp0050-local-types.js";
import {
  changeLevel,
  changeRule,
  PolicyPromotionError,
  ruleMode,
} from "../../../dist/policy/modes.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { gateConclusion } from "../../../dist/verify/record.js";

const implementationRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const externalGateCases = process.env.TENET_GATE_CASES_DIR;
const conformanceRoots = [
  path.resolve(externalGateCases ?? path.join(implementationRoot, "pkg/conformance/gate")),
  path.join(implementationRoot, "test/kernel/gate"),
];

async function json(filename: string): Promise<unknown> {
  return JSON.parse(await readFile(filename, "utf8"));
}

function expectedSubset(actual: unknown, expected: unknown, where = "$"): void {
  if (expected === null || typeof expected !== "object") {
    assert.deepEqual(actual, expected, where);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${where} is not an array`);
    assert.equal(actual.length, expected.length, `${where} length`);
    expected.forEach((value, index) => {
      expectedSubset(actual[index], value, `${where}[${index}]`);
    });
    return;
  }
  assert.ok(actual !== null && typeof actual === "object" && !Array.isArray(actual), `${where} is not an object`);
  for (const [key, value] of Object.entries(expected)) {
    expectedSubset((actual as Record<string, unknown>)[key], value, `${where}.${key}`);
  }
}

function projection(value: GateResult) {
  return {
    verdict: value.verdict,
    disposition: value.disposition,
    next: {
      who: value.next.who,
      action: value.next.action,
      command: value.next.command ?? null,
    },
  };
}

async function evaluateFixture(input: Record<string, unknown>, expected: Record<string, unknown>) {
  if (input.op === "evaluateGate") {
    expectedSubset(evaluateGate(input as GateInput), expected);
    return;
  }
  if (input.op === "mergePolicy") {
    if ("error_code" in expected) {
      assert.throws(
        () => mergePolicy(input.layers as PolicyLayer[]),
        (error: unknown) => error instanceof GatePolicyError && error.code === expected.error_code,
      );
    } else {
      expectedSubset({ merged: mergePolicy(input.layers as PolicyLayer[]) }, expected);
    }
    return;
  }
  if (input.op === "mergePolicyAndGate") {
    assert.throws(
      () => mergePolicy(input.layers as PolicyLayer[]),
      (error: unknown) => error instanceof GatePolicyError &&
        error.code === expected.error_code,
    );
    expectedSubset(incompatiblePolicyGate(
      "2026-11-23T12:00:00Z",
      { policy_revision: null },
    ), expected.gate);
    return;
  }
  throw new Error(`Unknown gate fixture operation: ${String(input.op)}`);
}

async function fixtureCases(root: string): Promise<Array<{ name: string; root: string }>> {
  const cases: Array<{ name: string; root: string }> = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      await Promise.all([
        readFile(path.join(root, entry.name, "input.json")),
        readFile(path.join(root, entry.name, "expected.json")),
      ]);
      cases.push({ name: entry.name, root });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return cases;
}

test("[CP-0050] [R-031] independent gate cases match their projections", async (t) => {
  const cases = (await Promise.all(conformanceRoots.map(fixtureCases)))
    .flat()
    .sort((left, right) => left.root.localeCompare(right.root) || left.name.localeCompare(right.name));
  assert.ok(cases.length > 0, "gate fixture discovery found no cases");
  for (const fixture of cases) {
    await t.test(`${path.basename(fixture.root)}:${fixture.name}`, async () => {
      const input = await json(path.join(fixture.root, fixture.name, "input.json")) as Record<string, unknown>;
      const expected = await json(path.join(fixture.root, fixture.name, "expected.json")) as Record<string, unknown>;
      if (input.self_waiver) {
        expectedSubset(evaluateGate(input.self_waiver as GateInput), expected.self_waiver);
        const promotion = input.unapproved_rule_promotion as {
          initial_policy: { standard: string; level: "observe"; rules: Record<string, "observe" | "advise" | "enforce"> };
          decisions: PolicyDecision[];
          command: ["rules", string, "observe" | "advise" | "enforce"];
        };
        assert.throws(
          () => changeRule(
            promotion.initial_policy,
            promotion.command[1],
            promotion.command[2],
            promotion.decisions[0],
          ),
          (error: unknown) => error instanceof PolicyPromotionError &&
            error.code === (expected.unapproved_rule_promotion as { error_code: string }).error_code,
        );
        return;
      }
      if (input.base_case) {
        expectedSubset(
          evaluateGate(input.base_case as GateInput),
          expected.base_case,
        );
        expectedSubset(
          evaluateGate(input.with_extra_enforced_unsatisfied as GateInput),
          expected.with_extra_enforced_unsatisfied,
        );
        return;
      }
      if (input.waived_gate) {
        expectedSubset(evaluateGate(input.waived_gate as GateInput), expected.waived_gate);
        return;
      }
      if (input.scenarios) {
        const actual = [];
        for (const scenario of input.scenarios as Array<Record<string, unknown>>) {
          if (scenario.op === "evaluateGate") {
            if (Array.isArray(scenario.policies)) {
              const results = scenario.policies.map((policy) => {
                const selected = policy as {
                  label: string;
                  level: "observe" | "protect" | "verify" | "assure";
                  rules: Record<string, "observe" | "advise" | "enforce">;
                };
                const result = evaluateGate({
                  ...scenario,
                  policy: selected,
                } as GateInput);
                return {
                  label: selected.label,
                  verdict: result.verdict,
                  disposition: result.disposition,
                  lead: result.lead,
                  blocking: result.blocking ? { rule: result.blocking.rule } : null,
                };
              });
              actual.push({ name: scenario.name, results });
              continue;
            }
            const result = evaluateGate(scenario as GateInput);
            actual.push({ name: scenario.name, ...result });
            continue;
          }
          if (scenario.op === "validateBacktest") {
            actual.push({
              name: scenario.name,
              ...validateBacktest(scenario.manifest as BacktestManifest),
            });
            continue;
          }
          if (scenario.op === "rules") {
            const counts = scenario.counts as Record<
              string,
              { mode: "observe" | "advise" | "enforce"; would_block_count: number; not_useful_count: number }
            >;
            const result = await rules(scenario.rule_id as string, undefined, {
              policy: {
                level: "verify",
                rules: Object.fromEntries(Object.entries(counts).map(([rule, value]) => [rule, value.mode])),
              },
              counts: Object.fromEntries(Object.entries(counts).map(([rule, value]) => [
                rule,
                {
                  would_block_count: value.would_block_count,
                  not_useful_count: value.not_useful_count,
                },
              ])),
            });
            actual.push({ name: scenario.name, ...result });
            continue;
          }
          if (scenario.op === "gateConclusion") {
            const results = (scenario.cases as Array<{
              level: "observe" | "protect" | "verify" | "assure";
              gate: GateResult;
            }>).map(({ gate, level }) => {
              const result = gateConclusion(gate, level);
              return { conclusion: result.conclusion, degraded: result.degraded };
            });
            actual.push({ name: scenario.name, results });
            continue;
          }
          throw new Error(`Unknown scenario operation: ${String(scenario.op)}`);
        }
        expectedSubset({ scenarios: actual }, { scenarios: expected.scenarios });
        return;
      }
      if (input.initial_policy) {
        const policy = input.initial_policy as {
          standard: string;
          level: "observe";
          rules: Record<string, "observe" | "advise" | "enforce">;
          owners?: Array<{ id: string }>;
        };
        const decision = input.decision as PolicyDecision;
        const commands = input.commands as Array<["level" | "rules", string, string?]>;
        const levelResult = changeLevel(policy, commands[0]?.[1] as "observe" | "protect", decision);
        const updated = { ...policy, level: levelResult.level };
        const rulesResult = changeRule(
          updated,
          commands[1]?.[1] ?? "",
          commands[1]?.[2] as "observe" | "advise" | "enforce",
          decision,
        );
        expectedSubset(levelResult, expected.level_result);
        expectedSubset(rulesResult, expected.rules_result);
        expectedSubset(
          {
            level: updated.level,
            rules: { ...updated.rules, [rulesResult.rule]: rulesResult.mode },
          },
          expected.tenet_yaml,
        );
        return;
      }
      await evaluateFixture(input, expected);
    });
  }
});

test("[CP-0050] [R-215] ruleMode resolves alpha.1 explicit modes and level defaults purely", () => {
  assert.equal(ruleMode({ level: "observe" }, "tests-not-weakened"), "advise");
  assert.equal(ruleMode({ level: "protect" }, "tests-not-weakened"), "enforce");
  assert.equal(ruleMode({
    level: "protect",
    rules: { "acceptance-passed": "enforce" },
  }, "acceptance-passed"), "enforce");
  assert.equal(ruleMode({
    standard: "0.1.0-alpha.0",
    level: "protect",
    rules: { "acceptance-passed": "enforce" },
  }, "acceptance-passed"), "advise");
  assert.throws(
    () => ruleMode({ level: "verify" }, "unknown-rule"),
    (error: unknown) => (error as { code?: string }).code === "TN-POLICY-RULE",
  );
  assert.throws(
    () => ruleMode({
      level: "verify",
      rules: {},
    }, "unknown-rule"),
    (error: unknown) => (error as { code?: string }).code === "TN-POLICY-RULE",
  );
  assert.equal(ruleMode({
    standard: "0.1.0",
    level: "verify",
    rules: { "definition-approved": "enforce" },
  }, "definition-approved"), "enforce");
});

test("[CP-0050] [R-031] gate lead prefers an enforcing claim on a row tie", () => {
  const result = evaluateGate({
    evaluated_at: "2026-11-23T12:00:00Z",
    work: { id: "pr-10", station: "verify" },
    subject: { kind: "git-tree", digest: "sha256:subject" },
    policy: {
      level: "verify",
      rules: {
        "acceptance-passed": "enforce",
        "citations-valid": "advise",
      },
    },
    claims: [
      {
        id: "A-ADVISORY",
        type: "approve-citation",
        selector: { station: "verify" },
        class: "approval",
        methods: ["decision"],
        pass_rule: "binary",
        rule: "citations-valid",
      },
      {
        id: "Z-ENFORCED",
        type: "acceptance",
        selector: { station: "verify" },
        class: "functional",
        methods: ["integration"],
        pass_rule: "binary",
        rule: "acceptance-passed",
      },
    ],
    evidence: [],
    decisions: [],
  });
  assert.deepEqual(result.blocking, {
    row: 8,
    rule: "acceptance-passed",
    claim_id: "Z-ENFORCED",
    reason: "TN-GATE-CLAIM",
  });
  assert.deepEqual(result.next, {
    who: "ci",
    action: "wait-for-evidence",
    command: null,
  });
});

test("[CP-0050] [R-215] level and rules persist authorized promotions in order", async (t) => {
  const repo = await tmpRepo("cp0050-policy-commands");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", [
    "standard: \"~0.1\"",
    "level: observe",
    "rules:",
    "  acceptance-passed: advise",
  ].join("\n"));
  const decision: PolicyDecision = {
    id: "DEC-POL-1",
    kind: "approve",
    name: "change-policy",
    proof: { strength: "forge-verified" },
  };
  const levelResult = await level("protect", { cwd: repo.path, decision });
  const ruleResult = await rules("acceptance-passed", "enforce", {
    cwd: repo.path,
    decision,
  });
  const written = parse(await readFile(path.join(repo.path, "tenet.yaml"), "utf8")) as {
    level: string;
    rules: Record<string, string>;
  };
  assert.deepEqual(
    {
      level: levelResult.level,
      rule: ruleResult,
      written,
    },
    {
      level: "protect",
      rule: {
        rule: "acceptance-passed",
        previous_mode: "advise",
        mode: "enforce",
      },
      written: {
        standard: "~0.1",
        level: "protect",
        rules: { "acceptance-passed": "enforce" },
      },
    },
  );
});

test("[CP-0050] [R-031] frozen 100-PR backtest meets the release thresholds", async () => {
  const manifest = await json(path.resolve(
    implementationRoot,
    "test/kernel/gate/backtest/manifest.json",
  )) as BacktestManifest;
  const cohort = await readFile(path.resolve(
    implementationRoot,
    "pkg/evals/backtest/cohort-2026-11-29/cohort.yaml",
  ), "utf8");
  const cohortNumbers = [...cohort.matchAll(/^[ \t]+number:[ \t]+(\d+)[ \t]*\r?$/gm)]
    .map(([, number]) => Number(number));
  const ascending = (a: number, b: number) => a - b;

  assert.equal(manifest.cohort_size, 100);
  assert.equal(manifest.prs.length, 100);
  assert.deepEqual(manifest.prs.map(({ pr }) => pr).sort(ascending), cohortNumbers.sort(ascending));

  const result = validateBacktest(manifest);
  assert.equal(result.valid, true, result.error_code);
  assert.equal(result.passes_thresholds, true, JSON.stringify(result.summary));
});

test("[CP-0050] [R-031] backtest rejects a row without active minutes", () => {
  const frozenAt = "2026-11-29T00:00:00Z";
  const adjudicatedRow = {
    repository: "example/project",
    head_sha: "a".repeat(40),
    decided_at: frozenAt,
    policy_revision: "b".repeat(40),
    rules_triggered: [],
    enforced_refused: false,
    independent_adjudication: { warranted: false, reason: "No block warranted" },
  };
  const manifest: BacktestManifest = {
    schema_version: 1,
    frozen_at: frozenAt,
    cohort_size: 2,
    prs: [
      { ...adjudicatedRow, pr: 1, active_minutes: 1 },
      { ...adjudicatedRow, pr: 2 },
    ],
  };
  assert.deepEqual(validateBacktest(manifest), {
    valid: false,
    error_code: "TN-BACKTEST-INCOMPLETE",
  });
});

test("[CP-0050] [R-215] rules reads real record counts and stored change-policy decisions", async (t) => {
  const repo = await tmpRepo("cp0050-records");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", [
    "standard: \"0.1.1\"",
    "level: observe",
    "rules:",
    "  acceptance-passed: advise",
  ].join("\n"));
  repo.git(["add", "tenet.yaml"]);
  repo.git(["commit", "-qm", "policy"]);
  const records = {
    "rules/2026-11.jsonl": `${[
      JSON.stringify({
        evaluation_id: "one",
        rule: "acceptance-passed",
        mode: "enforce",
        would_block: true,
        at: "2026-11-01T00:00:00Z",
      }),
      JSON.stringify({
        evaluation_id: "two",
        rule: "acceptance-passed",
        mode: "enforce",
        would_block: true,
        not_useful: true,
        at: "2026-11-02T00:00:00Z",
      }),
      JSON.stringify({
        evaluation_id: "three",
        rule: "budget",
        mode: "advise",
        would_block: false,
        at: "2026-11-03T00:00:00Z",
      }),
    ].join("\n")}\n`,
    "decisions/DEC-POL-1.json": `${JSON.stringify({
      id: "DEC-POL-1",
      kind: "approve",
      name: "change-policy",
      actor: "ved",
      target: "acceptance-passed",
      proof: { strength: "forge-verified" },
    })}\n`,
    "observations/pr-10/not-useful.json": `${JSON.stringify({
      observation: {
        kind: "not-useful",
        rule: "acceptance-passed",
        finding_id: "FND-42",
      },
    })}\n`,
  };
  await writeRefFiles("refs/tenet/records", records, "tenet: policy records", {
    cwd: repo.path,
  });

  const listed = await rules(undefined, undefined, { cwd: repo.path });
  assert.ok("rules" in listed);
  assert.deepEqual(listed.rules.find((item) => item.rule === "acceptance-passed"), {
    rule: "acceptance-passed",
    mode: "advise",
    would_block_count: 2,
    not_useful_count: 2,
  });
  const changed = await rules("acceptance-passed", "enforce", { cwd: repo.path });
  assert.deepEqual(changed, {
    rule: "acceptance-passed",
    previous_mode: "advise",
    mode: "enforce",
  });
  assert.deepEqual(await level("protect", { cwd: repo.path }), {
    previous_level: "observe",
    level: "protect",
    mode_changes: [
      { rule: "tests-not-weakened", previous_mode: "advise", mode: "enforce" },
      { rule: "protected-surfaces", previous_mode: "advise", mode: "enforce" },
      { rule: "stop-threshold", previous_mode: "advise", mode: "enforce" },
      { rule: "review-converged", previous_mode: "observe", mode: "advise" },
      { rule: "spec-approval", previous_mode: "advise", mode: "enforce" },
      { rule: "distinguishing-evidence", previous_mode: "observe", mode: "advise" },
      { rule: "health-ratchet", previous_mode: "observe", mode: "advise" },
    ],
    warnings: [],
  });
});

test("[CP-0050] [R-215] result schemas accept listing and promotion shapes", async () => {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  const levelSchema = ajv.compile(JSON.parse(await readFile(
    path.join(implementationRoot, "kit/schemas/results/level.json"),
    "utf8",
  )));
  const rulesSchema = ajv.compile(JSON.parse(await readFile(
    path.join(implementationRoot, "kit/schemas/results/rules.json"),
    "utf8",
  )));
  assert.equal(levelSchema({
    previous_level: "observe",
    level: "protect",
    mode_changes: [{
      rule: "acceptance-passed",
      previous_mode: "advise",
      mode: "advise",
    }],
    warnings: [],
  }), true, JSON.stringify(levelSchema.errors));
  assert.equal(rulesSchema({
    rules: [{
      rule: "acceptance-passed",
      mode: "enforce",
      would_block_count: 2,
      not_useful_count: 1,
    }],
  }), true, JSON.stringify(rulesSchema.errors));
  assert.equal(rulesSchema({
    rule: "acceptance-passed",
    previous_mode: "advise",
    mode: "enforce",
  }), true, JSON.stringify(rulesSchema.errors));
});

test("[CP-0050] [R-202] recorder adapter maps enforced gate refusal to failure", () => {
  assert.deepEqual(
    gateConclusion({
      claims: [],
      verdict: "refuse",
      disposition: "blocks",
      lead: "TN-GATE-CLAIM",
      reasons: ["TN-GATE-CLAIM"],
      next: { who: "builder", action: "revise", command: null },
      evaluated_at: "2026-11-23T12:00:00Z",
      snapshot: null,
    }, "protect"),
    {
      conclusion: "failure",
      badge: "advisory",
      degraded: [],
    },
  );
  assert.deepEqual(
    gateConclusion({
      verdict: "refuse",
      disposition: "advises",
      lead: "TN-GATE-CLAIM",
    }, "protect"),
    {
      conclusion: "neutral",
      badge: "advisory",
      degraded: [],
    },
  );
  assert.deepEqual(
    gateConclusion({
      verdict: "refuse",
      disposition: "blocks",
    }, "verify"),
    {
      conclusion: "failure",
      badge: "advisory",
      degraded: [],
    },
  );
});

async function evaluateTrial(filename: string, expectedFile: string) {
  const trial = await json(filename) as {
    work: GateInput["work"];
    policy: GateInput["policy"];
    claims: GateInput["claims"];
    evidence: GateInput["evidence"];
    decisions: GateInput["decisions"];
    evaluations: Array<{
      id: string;
      evaluated_at: string;
      subject: GateInput["subject"];
      inputs: Record<string, string>;
      heads: string[];
      applicable_claims: string[];
      evidence: string[];
      decisions: string[];
      modes: Record<string, "observe" | "advise" | "enforce">;
      rounds_remaining?: number;
    }>;
  };
  const expected = await json(expectedFile) as {
    evaluations: Array<{ id: string; verdict: string; disposition: string; next: Record<string, unknown> }>;
  };
  const claimById = new Map(trial.claims.map((claim) => [claim.id, claim]));
  const evidenceById = new Map(trial.evidence.map((evidence) => [evidence.id, evidence]));
  const decisionById = new Map(trial.decisions.map((decision) => [decision.id, decision]));
  return {
    actual: {
      evaluations: trial.evaluations.map((evaluation) => {
        const gate = evaluateGate({
          evaluated_at: evaluation.evaluated_at,
          work: {
            ...trial.work,
            ...(evaluation.rounds_remaining === undefined ? {} : {
              rounds_remaining: evaluation.rounds_remaining,
            }),
          },
          subject: evaluation.subject,
          policy: {
            ...trial.policy,
            evaluation_inputs: evaluation.inputs,
            rules: evaluation.modes,
          },
          claims: evaluation.applicable_claims.flatMap((id) => {
            const claim = claimById.get(id);
            return claim ? [claim] : [];
          }),
          evidence: evaluation.evidence.flatMap((id) => {
            const evidence = evidenceById.get(id);
            return evidence ? [evidence] : [];
          }),
          decisions: evaluation.decisions.flatMap((id) => {
            const decision = decisionById.get(id);
            return decision ? [decision] : [];
          }),
          conflict: evaluation.heads.length > 1 ? { ids: evaluation.heads } : null,
        });
        const result = projection(gate);
        return { id: evaluation.id, ...result, next: { ...result.next, command: null } };
      }),
    },
    expected,
  };
}

async function trialCases(root: string): Promise<Array<{ history: string; expected: string }>> {
  const result: Array<{ history: string; expected: string }> = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(root, entry.name);
    try {
      await Promise.all([
        readFile(path.join(directory, "history.yaml")),
        readFile(path.join(directory, "expected.json")),
      ]);
      result.push({
        history: path.join(directory, "history.yaml"),
        expected: path.join(directory, "expected.json"),
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  try {
    await Promise.all([
      readFile(path.join(root, "history.yaml")),
      readFile(path.join(root, "expected.json")),
    ]);
    result.push({
      history: path.join(root, "history.yaml"),
      expected: path.join(root, "expected.json"),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return result.sort((left, right) => left.history.localeCompare(right.history));
}

test("[CP-0050] [R-031] evaluator trial projections remain canonical", async () => {
  const root = externalGateCases
    ? path.join(path.dirname(path.resolve(externalGateCases)), "evaluator-trial")
    : path.join(implementationRoot, "pkg/conformance/evaluator-trial");
  const cases = await trialCases(root);
  assert.ok(cases.length > 0, "evaluator trial discovery found no cases");
  for (const { history, expected } of cases) {
    const result = await evaluateTrial(history, expected);
    expectedSubset(result.actual, result.expected);
  }
});
