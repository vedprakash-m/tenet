import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { built, repository } from "../build.ts";

const { computeCloseEndpoint, replay, replayCandidate } = await import(built("kernel/replay.js"));
const { observeTrust } = await import(built("verify/trust.js"));
const { requiredOutcome } = await import(built("verify/safe-failure.js"));
const root = path.join(repository, "pkg", "conformance", "replay-trust");

type Row = Record<string, unknown>;

function json(filename: string): Promise<Row> {
  return readFile(filename, "utf8").then((source) => JSON.parse(source) as Row);
}

function subset(actual: Row, expected: Row, label: string): void {
  for (const [key, value] of Object.entries(expected)) {
    if (key === "name" || key.endsWith("_includes")) continue;
    const actualRows = actual[key];
    if (Array.isArray(value) && value.length && typeof value[0] === "object" &&
        Array.isArray(actualRows)) {
      for (const [index, row] of value.entries()) {
        subset((actualRows[index] ?? {}) as Row, row as Row, `${label}.${key}[${index}]`);
      }
    } else if (value !== undefined) {
      assert.deepEqual(actual[key], value, `${label}.${key}`);
    }
  }
  for (const [key, expectedText] of Object.entries(expected)) {
    if (!key.endsWith("_includes")) continue;
    assert.ok((actual[key.replace(/_includes$/, "")] as string[]).includes(String(expectedText)),
      `${label}.${key}`);
  }
}

async function runCase(input: Row): Promise<Row> {
  if (input.op === "observeTrust") {
    return observeTrust((input.observation ?? input) as Row, String(input.as_of));
  }
  if (input.op === "observeTrustAndDecision") {
    return requiredOutcome({ ...input, situation: "all-clear", level: input.level ?? "verify" });
  }
  if (input.op === "requiredOutcome") {
    if (Array.isArray(input.scenarios)) {
      return {
        scenarios: (input.scenarios as Row[]).map((scenario) => ({
          name: scenario.name,
          ...requiredOutcome({ ...input, ...scenario }),
        })),
      };
    }
    return requiredOutcome(input);
  }
  if (input.op === "replay") {
    if (Array.isArray(input.evaluations)) {
      return {
        evaluations: (input.evaluations as string[]).map((asOf) => ({
          as_of: asOf,
          ...replay(input.history as Parameters<typeof replay>[0], {
            ...input,
            pending_hours: input.pending_hours as number,
          }, asOf),
        })),
      };
    }
    const snapshot = input.snapshot && typeof input.snapshot === "object"
      ? input.snapshot as Row
      : {};
    const result = replay(
      input.history as Parameters<typeof replay>[0],
      { ...snapshot, ...input },
      String(input.as_of),
    );
    return { ...result, ok: !result.transitions.some(({ status }) => status === "unjustified") };
  }
  if (input.op === "replayCandidate") {
    return replayCandidate(input as unknown as Parameters<typeof replayCandidate>[0]);
  }
  if (input.op === "replayPair") {
    const history = [
      {
        id: "01JDF000000000000000000071",
        prev: [],
        type: "work.created",
        work: "pr-17",
        time: String(input.earlier_eval_at),
        data: { station: "build" },
      },
      {
        id: "01JDF000000000000000000072",
        prev: ["01JDF000000000000000000071"],
        type: "gate",
        work: "pr-17",
        time: input.earlier_eval_at,
        data: {
          verdict: "advance",
          evaluated_at: String(input.earlier_eval_at),
          argument: [{ claim: "AB-1", evidence: "EV-LATE" }],
        },
      },
      {
        id: "01JDF000000000000000000073",
        prev: ["01JDF000000000000000000072"],
        type: "work.moved",
        work: "pr-17",
        time: input.earlier_eval_at,
        data: { station: "verify" },
      },
      {
        id: "01JDF000000000000000000074",
        prev: ["01JDF000000000000000000073"],
        type: "gate",
        work: "pr-17",
        time: String(input.later_eval_at),
        data: {
          verdict: "advance",
          evaluated_at: String(input.later_eval_at),
          argument: [{ claim: "AB-1", evidence: "EV-LATE" }],
        },
      },
      {
        id: "01JDF000000000000000000075",
        prev: ["01JDF000000000000000000074"],
        type: "work.moved",
        work: "pr-17",
        time: input.later_eval_at,
        data: { station: "attest" },
      },
    ];
    const snapshot = {
      evidence_store: [{
        id: "EV-LATE",
        result: "pass",
        recorded_at: String(input.evidence_recorded_at),
        valid_until: "2026-11-23T23:59:59Z",
      }],
    };
    const earlier = replay(history, snapshot, String(input.earlier_eval_at));
    const later = replay(history, snapshot, String(input.later_eval_at));
    return {
      earlier_eval_justified: earlier.transitions[0]?.status === "justified",
      later_eval_justified: later.transitions[1]?.status === "justified",
    };
  }
  if (Array.isArray(input.scenarios)) {
    return {
      scenarios: (input.scenarios as Row[]).map((scenario) => ({
        name: scenario.name,
        state: { endpoint: computeCloseEndpoint(scenario) },
      })),
    };
  }
  throw new Error(`unsupported replay-trust fixture: ${String(input.op)}`);
}

for (const name of (await readdir(root, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()) {
  test(`[CP-0042 independent] ${name}`, async () => {
    const input = await json(path.join(root, name, "input.json"));
    const expected = await json(path.join(root, name, "expected.json"));
    subset(await runCase(input), expected, name);
  });
}
