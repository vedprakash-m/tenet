import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { level } from "../../../dist/commands/level.js";
import { rules } from "../../../dist/commands/rules.js";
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

const conformance = path.resolve("pkg/conformance/gate");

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

test("[CP-0050] [R-031] independent gate cases match their projections", async (t) => {
  const directories = (await readdir(conformance, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const directory of directories) {
    await t.test(directory, async () => {
      const input = await json(path.join(conformance, directory, "input.json")) as Record<string, unknown>;
      const expected = await json(path.join(conformance, directory, "expected.json")) as Record<string, unknown>;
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
      degraded: false,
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

test("[CP-0050] [R-031] evaluator trial projections remain canonical", async () => {
  const root = path.resolve("pkg/conformance/evaluator-trial");
  for (const [history, expected] of [
    [
      path.join(root, "history.yaml"),
      path.join(root, "expected.json"),
    ],
    [
      path.join(root, "evaluator-trial-revise-decision-and-conflict", "history.yaml"),
      path.join(root, "evaluator-trial-revise-decision-and-conflict", "expected.json"),
    ],
  ]) {
    const result = await evaluateTrial(history, expected);
    expectedSubset(result.actual, result.expected);
  }
});
