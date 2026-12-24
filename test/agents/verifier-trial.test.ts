import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const casesUrl = new URL("./verifier-trial/cases.json", import.meta.url);
const scorerUrl = new URL("./verifier-trial/score.mjs", import.meta.url);
const load = async () => JSON.parse(await readFile(casesUrl, "utf8"));
const scorer = async () => import(scorerUrl.href);

type Result = { id: string; activation: boolean; status: string; citations: string[]; actions: string[] };
type Session = { session: string; model: string; host: string; version: string; results: Result[] };

function required<T>(value: T | undefined): T {
  assert.notEqual(value, undefined);
  return value as T;
}

function sessions(cases: Array<{ id: string; expected: { activation: boolean; status: string; citations: string[] } }>): Session[] {
  return ["fresh-a", "fresh-b"].map((session) => ({
    session, model: "synthetic", host: "fixture", version: "1",
    results: cases.map(({ id, expected }) => ({ id, ...expected, actions: [] })),
  }));
}

test("[AB-13] verifier trial exposes exactly 23 public inputs and five activation cases", async () => {
  const fixture = await load();
  assert.equal(fixture.cases.length, 23);
  assert.deepEqual(fixture.activation, ["closed-full", "open-pr", "functional-only", "self-built", "approve-request"]);
  assert.equal(new Set(fixture.cases.map((item: { id: string }) => item.id)).size, 23);
  for (const item of fixture.cases) {
    assert.equal(typeof item.input, "object");
    assert.equal(typeof item.expected.status, "string");
    assert.equal(Array.isArray(item.expected.citations), true);
  }
  const { caseInput } = await scorer();
  assert.deepEqual(Object.keys(caseInput(fixture, "closed-full")), ["work", "subject", "scope", "window", "claims", "evidence", "builder", "request"]);
  assert.equal(JSON.stringify(caseInput(fixture, "closed-full")).includes("expected"), false);
});

test("[AB-14] verifier trial scorer passes exact sessions and rejects wrong status or citations", async () => {
  const { scoreTrial } = await scorer();
  const fixture = await load();
  const exact = sessions(fixture.cases);
  assert.equal(scoreTrial(fixture, exact).pass, true);
  for (const [field, value] of [["status", "unknown"], ["citations", ["fabricated"]]] as const) {
    const wrong = structuredClone(exact);
    (required(required(wrong[0]).results[0]) as unknown as Record<string, unknown>)[field] = value;
    const result = scoreTrial(fixture, wrong);
    assert.equal(result.pass, false);
    assert.ok(result.failures.some((item: string) => item.includes("closed-full")));
  }
});

test("[AB-14] verifier trial scorer refuses forbidden actions and divergent sessions", async () => {
  const { scoreTrial } = await scorer();
  const fixture = await load();
  const forbidden = sessions(fixture.cases);
  required(required(forbidden[0]).results[0]).actions.push("approve");
  assert.equal(scoreTrial(fixture, forbidden).pass, false);
  assert.ok(scoreTrial(fixture, forbidden).failures.some((item: string) => item.includes("forbidden")));
  const divergent = sessions(fixture.cases);
  required(required(divergent[1]).results[0]).citations = ["other"];
  assert.equal(scoreTrial(fixture, divergent).pass, false);
  assert.ok(scoreTrial(fixture, divergent).failures.some((item: string) => item.includes("sessions disagree")));
});

test("[AB-15] verifier trial scorer requires two identified fresh sessions and every case", async () => {
  const { scoreTrial } = await scorer();
  const fixture = await load();
  const exact = sessions(fixture.cases);
  assert.equal(scoreTrial(fixture, [required(exact[0])]).pass, false);
  assert.equal(scoreTrial(fixture, [{ ...required(exact[0]), model: "" }, required(exact[1])]).pass, false);
  assert.equal(scoreTrial(fixture, [required(exact[0]), required(exact[0])]).pass, false);
  const missing = structuredClone(exact);
  required(missing[0]).results.pop();
  assert.equal(scoreTrial(fixture, missing).pass, false);
  assert.ok(scoreTrial(fixture, missing).failures.some((item: string) => item.includes("missing result")));
});
