import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";

const addFormats = formatsModule as unknown as (instance: Ajv2020) => Ajv2020;
const sha = `sha256:${"a".repeat(64)}`;
const eventId = "01H00000000000000000000000";

async function schemas() {
  const ajv = addFormats(new Ajv2020({ allErrors: true, strict: true }));
  for (const name of ["event", "step-assignment", "subject", "evidence", "proof-card", "health-input", "bundle"]) {
    const schema = JSON.parse(await readFile(`kit/schemas/${name}.json`, "utf8"));
    ajv.addSchema(schema);
  }
  const common = JSON.parse(await readFile("kit/schemas/results/work-common.json", "utf8"));
  ajv.addSchema(common);
  return ajv;
}

test("work command result schemas accept the exact public shapes", async () => {
  const ajv = await schemas();
  const compiled = new Map<string, ReturnType<typeof ajv.compile>>();
  const command = async (name: string) => {
    const existing = compiled.get(name);
    if (existing) return existing;
    const schema = JSON.parse(await readFile(`kit/schemas/results/${name}.json`, "utf8"));
    const validate = ajv.compile(schema);
    compiled.set(name, validate);
    return validate;
  };
  const work = {
    alias: "CP-1234",
    id: eventId,
    station: "build",
    status: "active",
    lane: "careful",
    endpoint: null,
  };
  const mutation = {
    work,
    events: [eventId],
    next: { who: "agent", action: "run-loop", command: "tenet status --work CP-1234" },
  };
  for (const name of ["move", "task", "close", "decide", "resolve", "release"]) {
    const validate = await command(name);
    assert.equal(validate(mutation), true, `${name}: ${JSON.stringify(validate.errors)}`);
  }
  assert.equal((await command("new"))({ ...mutation, branch: "tenet/CP-1234-change" }), true);
  assert.equal((await command("lease"))({
    ...mutation,
    lease: { id: eventId, expires: "2026-12-12T00:00:00Z" },
  }), true);
  assert.equal((await command("escalate"))({
    ...mutation,
    report: "tenet/packets/CP-1234-change/escalations/report.md",
  }), true);
  assert.equal((await command("resume"))({
    ...mutation,
    actions: [{ effect: "host", state: "not-launched", action: "none" }],
  }), true);
  assert.equal((await command("result"))({ ...mutation, accepted: true }), true);
  const record = await command("record");
  assert.equal(record(mutation), true);
  assert.equal(record({
    ...mutation,
    pin: { id: "a".repeat(64), digest: sha },
  }), true);

  const next = {
    records_revision: "b".repeat(40),
    work,
    next_actions: [{
      who: "agent",
      action: "assign",
      command: "tenet assign --step work --work CP-1234",
      card: {
        tested_revision: "c".repeat(40),
        run: "local",
        attempt: 1,
        conclusion: "success",
        locator: ".tenet/runs/CP-1234/card.json",
      },
    }],
  };
  assert.equal((await command("status"))({
    work,
    next: next.next_actions,
    open_requests: [],
    leases: [],
    conflicts: [],
  }), true);
  assert.equal((await command("next"))(next), true);
  assert.equal((await command("assign"))({
    assignment: {
      work: "CP-1234",
      station: "build",
      step: "work",
      attempt: 1,
      card: "builder",
      inputs: [{ name: "definition", source: "tenet/definition.md", trust: "repository", hash: sha }],
      allowed_paths: ["src/**"],
      budget_tokens: 20_000,
      deadline: "2026-12-12T01:00:00Z",
    },
    digest: sha,
    path: ".tenet/runs/CP-1234/assignments/build-work-1.json",
  }), true);
  assert.equal((await command("inspect"))({
    work,
    events: [],
    claims: [],
    decisions: [],
    leases: [],
    runs: [],
    pins: [],
  }), true);
  assert.equal((await command("skill"))({
    skills: [{
      name: "work-a-change",
      source: "project",
      path: ".tenet/skills/work-a-change/SKILL.md",
      digest: "d".repeat(64),
      overrides: "e".repeat(64),
    }],
  }), true);
  assert.equal((await command("build"))({
    wrote: ["AGENTS.md"],
    unchanged: [".mcp.json"],
    collisions: [],
    capabilities: [{
      host: "claude",
      capability: "instructions",
      level: "declared",
    }],
  }), true);

  const move = await command("move");
  assert.equal(move({ ...mutation, unexpected: true }), false);
});

test("verify result schema accepts a local work-bound proof result", async () => {
  const ajv = await schemas();
  const schema = JSON.parse(await readFile("kit/schemas/results/verify.json", "utf8"));
  const validate = ajv.compile(schema);
  const tested = {
    commit: "f".repeat(40),
    kind: "head",
    head: "f".repeat(40),
    base: "0".repeat(40),
  };
  assert.equal(validate({
    card: {
      schema_version: 1,
      evaluation_id: "0123456789abcdef",
      tested,
      acceptance_digest: "1".repeat(64),
      requirements: [],
      items: [],
      tests: { report: "ok", total: 0, passed: 0, failed: 0, skipped: 0, failing: [] },
      weakening: { found: false, by: [], not_checked: [] },
      workflow_changed: false,
      protected: [],
      blessings_changed: [],
      deltas: [],
      rules: [],
      badge: "advisory",
      why: [],
      degraded: [],
      "x-local-preview": true,
    },
    markdown: "# Local proof",
    conclusion: "success",
    bundle: {
      schema_version: 1,
      run: { id: "1", attempt: 1, workflow: "Tenet tests", job: "local", index: 0 },
      tested,
      checks: [],
    },
    written: [".tenet/runs/CP-1234/card.json"],
  }), true, JSON.stringify(validate.errors));
});
