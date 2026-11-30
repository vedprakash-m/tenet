import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { migratePacket } from "../../../pkg/migrations/index.js";
import { jcs } from "../../../dist/core/hash.js";
import { validate, type SchemaName } from "../../../dist/core/schema.js";
import { check } from "../../../dist/specs/check.js";
import { packLoopFindings } from "../../../dist/specs/pack-loops.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const fixtureRoot = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const { work_types: workTypes } = parse(readFileSync(path.join(repo, "kit/packs/minimal/pack.yaml"), "utf8"));
const schemaNames = [
  "actor", "claim", "criteria", "decision", "event", "evidence", "loop",
  "step-assignment", "step-result", "subject", "work",
] as const;
type RecordInput = Record<string, unknown>;

function readFixture<T>(file: string): T {
  return parse(readFileSync(file, "utf8")) as T;
}

function local<T>(name: string): T {
  return readFixture(path.join(fixtureRoot, name + ".json"));
}

function expectSchema(schema: SchemaName, value: unknown, expected = true): void {
  const actual = validate(schema, value, { propertyPointers: true });
  assert.equal(actual.ok, expected, schema + ": " + JSON.stringify(actual.errors));
}

async function packAccepts(loop: unknown): Promise<boolean> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "tenet-loop-fixture-"));
  try {
    const loops = path.join(cwd, "kit", "loops");
    await mkdir(loops, { recursive: true });
    await writeFile(path.join(loops, "case.yaml"), JSON.stringify(loop));
    return (await packLoopFindings(cwd)).length === 0;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

for (const schema of schemaNames) {
  for (const [fixture, valid] of [
    ["minimal", true], ["full", true], ["unknown-key", false],
    ["missing-required", false], ["invalid-value", false],
  ] as const) {
    test("[CP-0049] " + schema + "/" + fixture, () => {
      expectSchema(schema, local(schema + "/" + fixture), valid);
    });
  }
}

test("[CP-0049] evidence preserves generic extension payloads and named payloads enforce review locations", () => {
  const minimal = local<RecordInput>("evidence/minimal");
  const full = local<RecordInput>("evidence/full");
  expectSchema("evidence", { ...minimal, payload: [1, null] });
  expectSchema("evidence", { ...minimal, kind: "x-special", payload: { items: 4 } });
  expectSchema("evidence", { ...minimal, kind: "unregistered" }, false);
  const payload = { ...(full.payload as RecordInput), status: "complete" };
  expectSchema("evidence", { ...full, payload }, false);
});

test("[CP-0049] assignment and result obey the approved integer bounds", () => {
  const assignment = local<RecordInput>("step-assignment/full");
  const result = local<RecordInput>("step-result/minimal");
  for (const value of [0, 1.5, 2 ** 53]) {
    expectSchema("step-assignment", { ...assignment, attempt: value }, false);
    expectSchema("step-assignment", { ...assignment, budget_tokens: value }, false);
    expectSchema("step-result", { ...result, attempt: value }, false);
  }
  expectSchema("step-result", { ...result, attempt: Number.MAX_SAFE_INTEGER });
});

test("[CP-0049] loop graph checks targets, backward fixes, stop order and counter direction", async () => {
  const loop = local<RecordInput>("loop/full");
  const steps = loop.steps as RecordInput[];
  assert.equal(await packAccepts(loop), true);
  for (const step of [
    { id: "bad", kind: "route", on: { advance: "missing", refuse: "stop", "human-gate": "stop" } },
    JSON.parse('{"id":"bad","kind":"set","set":{"rounds":"-1"},"then":"last"}'),
    { id: "bad", kind: "human_gate", decision: "approval", options: [{ option: "continue", goto: "last" }] },
    { id: "bad", kind: "route", on: { advance: "fix:author", refuse: "stop", "human-gate": "stop" } },
  ]) {
    const bad = { ...loop, steps: [step, ...steps] };
    expectSchema("loop", bad);
    assert.equal(await packAccepts(bad), false);
  }
});

test("[CP-0049] check --pack calls loop graph checks through the command's normal inputs", async () => {
  const scratch = await tmpRepo("pack-loops");
  try {
    await scratch.write("tenet.yaml", readFileSync(path.join(repo, "tenet.yaml")));
    await scratch.write("kit/packs/minimal/pack.yaml", readFileSync(path.join(repo, "kit/packs/minimal/pack.yaml")));
    const loop = local<RecordInput>("loop/full");
    const steps = loop.steps as RecordInput[];
    steps[1] = { ...steps[1], set: { steps: "+21" } };
    const file = "kit/loops/bad.yaml";
    await scratch.write(file, JSON.stringify(loop));
    const withoutPack = await check({ cwd: scratch.path, paths: [file] });
    const withPack = await check({ cwd: scratch.path, paths: [file], pack: true });
    assert.ok(!withoutPack.findings.some((finding) => finding.file === file));
    assert.ok(withPack.findings.some((finding) => finding.file === file && finding.message.includes("/steps/1/set/steps")));
  } finally {
    await scratch.cleanup();
  }
});

test("[CP-0049] the worked define and build loops pass schema and graph checks", async () => {
  const agents = readFileSync(path.join(repo, "tenet/specs/tech-spec/agents.md"), "utf8");
  const examples = [...agents.matchAll(/^```yaml\r?\n(loop: (?:define|build)[\s\S]*?)^```/gm)];
  assert.equal(examples.length, 2);
  for (const [, yaml] of examples) {
    const loop: unknown = parse(yaml);
    expectSchema("loop", loop);
    assert.equal(await packAccepts(loop), true);
  }
});

function migrate(old: unknown, sourcePath: string) {
  return migratePacket(old, { sourcePath, workTypes });
}

function validateMigration(value: ReturnType<typeof migrate>): void {
  if (value.work !== null) expectSchema("work", value.work);
  for (const event of value.events) expectSchema("event", event);
  for (const problem of value.problems) expectSchema("finding", problem);
}

test("[CP-0049] migration keeps the source and omits absent fields", () => {
  const old = local<RecordInput>("migration/legacy");
  const first = migrate(old, "fixtures/simple.yaml");
  validateMigration(first);
  assert.ok(first.work);
  assert.deepEqual(first.work["x-legacy-packet"], old);
  assert.notEqual(first.work["x-legacy-packet"], old);
  assert.ok(Object.isFrozen(first.work["x-legacy-packet"]));
  assert.equal(Object.hasOwn(first.work, "candidate"), false);
  assert.deepEqual(first.problems, []);
  assert.deepEqual(first.events[0]?.prev, []);
  assert.equal(first.events[0]?.type, "work.created");
});

test("[CP-0049] a valid parent campaign reaches both imported work and its creation event", () => {
  const old = local<RecordInput>("migration/legacy");
  const valid = migrate({ ...old, parent_campaign: "CP-1234" }, "fixtures/campaign.yaml");
  validateMigration(valid);
  assert.equal(valid.work?.parent_campaign, "CP-1234");
  assert.equal(valid.events[0]?.data.parent_campaign, "CP-1234");
  assert.ok(!valid.problems.some(({ message }) => message.includes("/parent_campaign")));
  const invalid = migrate({ ...old, parent_campaign: "invalid" }, "fixtures/campaign.yaml");
  validateMigration(invalid);
  assert.equal(invalid.work?.parent_campaign, undefined);
  assert.equal(invalid.events[0]?.data.parent_campaign, undefined);
  assert.equal(invalid.work?.["x-legacy-packet"].parent_campaign, "invalid");
  assert.ok(invalid.problems.some(({ code, message }) => code === "TN-MIG-LEGACY" && message.includes("/parent_campaign")));
});

test("[CP-0049] migration repeats byte for byte and warns only about incompatible values", () => {
  const old = local<RecordInput>("migration/repeat");
  const first = migrate(old, "fixtures/repeat.yaml");
  assert.equal(jcs(first), jcs(migrate(old, "fixtures/repeat.yaml")));
  validateMigration(first);
  assert.ok(first.work);
  assert.equal(first.work.type, null);
  assert.equal(first.work.work_type, null);
  assert.deepEqual(first.events.map(({ type }) => type), ["work.created", "work.moved", "work.status"]);
  assert.equal(first.problems.length, 5);
  assert.ok(first.problems.every(({ code, severity }) => code === "TN-MIG-LEGACY" && severity === "warning"));
});

test("[CP-0049] duplicate migration rows have distinct IDs and a causal chain", () => {
  const value = migrate(local("migration/duplicate-history"), "fixtures/duplicates.yaml");
  validateMigration(value);
  assert.equal(value.events.length, 3);
  assert.equal(new Set(value.events.map(({ id }) => id)).size, 3);
  for (let i = 1; i < value.events.length; i += 1) {
    assert.deepEqual(value.events[i]?.prev, [value.events[i - 1]?.id]);
  }
});

test("[CP-0049] malformed later rows are skipped without changing later original-index IDs", () => {
  const old = local<{ history: RecordInput[] }>("migration/malformed");
  const value = migrate(old, "fixtures/malformed.yaml");
  const healed = migrate({ ...old, history: [old.history[0], old.history[0], old.history[2]] }, "fixtures/malformed.yaml");
  validateMigration(value);
  assert.equal(value.events.length, 2);
  assert.equal(value.events[1]?.id, healed.events[2]?.id);
  assert.deepEqual(value.events[1]?.prev, [value.events[0]?.id]);
  const pointers = ["/history/1/at", "/history/1/by", "/history/1/to"];
  assert.equal(value.problems.length, pointers.length);
  for (const [index, pointer] of pointers.entries()) {
    assert.ok(value.problems[index]?.message.includes(pointer));
    assert.ok(value.problems[index]?.fix.includes(pointer));
  }
});

test("[CP-0049] holding creation targets, missing history and noncanonical later rows", () => {
  const old = local<{ history: RecordInput[] }>("migration/legacy");
  for (const to of ["blocked", "waiting-owner", "parked", "active", "cancelled", "superseded"]) {
    const value = migrate({ ...old, history: [{ ...old.history[0], to }] }, "fixtures/invalid-creation.yaml");
    validateMigration(value);
    assert.equal(value.work, null);
    assert.deepEqual(value.events, []);
    assert.equal(value.problems.length, 1);
    assert.ok(value.problems[0]?.message.endsWith("/history/0/to."));
  }
  assert.equal(migrate({ ...old, history: [] }, "fixtures/no-history.yaml").work, null);
  const bad = { ...old.history[0], reason: "\ud800" };
  const value = migrate({ ...old, history: [old.history[0], bad, old.history[0]] }, "fixtures/noncanonical.yaml");
  assert.equal(value.events.length, 2);
  assert.ok(value.problems[0]?.message.endsWith("/history/1."));
});

test("[CP-0049] pinned imported work ULID is domain separated from the creation event", () => {
  const old = local<{ history: RecordInput[] }>("migration/legacy");
  const value = migrate({ ...old, id: "CP-0049", history: [{ ...old.history[0], at: "2026-11-23T09:00Z" }] }, "fixtures/ulid.yaml");
  assert.equal(value.work?.ulid, "01M83T4CM0T565B590NMSSKTZD");
  assert.notEqual(value.work?.ulid, value.events[0]?.id);
});

test("[CP-0049] migration/all-current-packets validates twice with identical canonical bytes", () => {
  const base = path.join(repo, "tenet", "packets");
  const directories = readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  let count = 0;
  for (const { name } of directories) {
    const sourcePath = "tenet/packets/" + name + "/packet.yaml";
    const file = path.join(repo, sourcePath);
    if (!existsSync(file)) continue;
    const old = readFixture(file);
    const first = migrate(old, sourcePath);
    const second = migrate(old, sourcePath);
    assert.ok(first.work, sourcePath + " " + JSON.stringify(first.problems));
    assert.ok(second.work, sourcePath + " " + JSON.stringify(second.problems));
    assert.ok(first.problems.every(({ severity }) => severity === "warning"), sourcePath);
    validateMigration(first);
    validateMigration(second);
    assert.equal(jcs(first), jcs(second), sourcePath);
    count += 1;
  }
  assert.ok(count > 0);
});

const independentRoot = process.env.TENET_KERNEL_CASES_DIR ?? path.join(repo, "pkg", "conformance", "kernel-schemas");
const cases = readdirSync(independentRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  .map((entry) => entry.name).sort();
assert.ok(cases.length > 0, "independent kernel-schema cases are missing");

for (const name of cases) {
  test("[CP-0049 independent] " + name, async () => {
    const base = path.join(independentRoot, name);
    const inputName = existsSync(path.join(base, "input.json")) ? "input.json" : "input.yaml";
    const input = readFixture<RecordInput>(path.join(base, inputName));
    const expected = readFixture<RecordInput>(path.join(base, "expected.json"));
    if ("old" in input) {
      const sourcePath = "pkg/conformance/kernel-schemas/" + name + "/" + inputName;
      const actual = migrate(input.old, sourcePath);
      validateMigration(actual);
      const { valid, identical_across_repeats, ...projection } = expected;
      if (valid === false) {
        assert.equal(actual.work, null);
        assert.deepEqual(actual.events, []);
        assert.deepEqual(actual.problems, projection.problems);
      } else {
        assert.deepEqual(actual, projection);
      }
      if (identical_across_repeats === true) assert.equal(jcs(actual), jcs(migrate(input.old, sourcePath)));
      return;
    }
    if (Array.isArray(input.scenarios)) {
      const expectedScenarios = expected.scenarios as RecordInput[];
      for (const scenario of input.scenarios as RecordInput[]) {
        const pinned = expectedScenarios.find((record) => record.name === scenario.name);
        assert.ok(pinned, String(scenario.name));
        expectSchema((scenario.schema ?? "loop") as SchemaName, scenario.document, pinned.valid === true);
        if (pinned.pack_valid !== undefined) assert.equal(await packAccepts(scenario.document), pinned.pack_valid);
        if (pinned.effective_steps_limit !== undefined) {
          const { limits } = scenario.document as { limits: { steps?: number } };
          assert.equal(limits.steps ?? 20, pinned.effective_steps_limit);
        }
      }
      return;
    }
    if (inputName.endsWith(".yaml")) {
      expectSchema("loop", input, expected.valid === true);
      if (expected.valid === true) assert.equal(await packAccepts(input), true);
      return;
    }
    if ("document" in input) {
      expectSchema(input.schema as SchemaName, input.document, expected.valid === true);
      if (expected.invalid_ids) {
        const { payload } = input.document as { payload: { status: string; invalid: { id: string }[] } };
        assert.equal(payload.status, expected.status);
        assert.deepEqual(payload.invalid.map(({ id }) => id), expected.invalid_ids);
      }
      return;
    }
    if (typeof input.schema === "string" && Array.isArray(input.records)) {
      assert.equal(input.schema, expected.schema);
      const records = input.records as RecordInput[];
      for (const record of records) expectSchema(input.schema as SchemaName, record, expected.valid === true);
      if (expected.validated_ids) assert.deepEqual(records.map(({ id }) => id), expected.validated_ids);
      return;
    }
    const records = (input.records ?? input) as RecordInput;
    assert.ok(Object.keys(records).some((key) => schemaNames.includes(key.replaceAll("_", "-") as typeof schemaNames[number])));
    for (const [key, value] of Object.entries(records)) {
      const schema = key.replaceAll("_", "-") as typeof schemaNames[number];
      if (!schemaNames.includes(schema)) continue;
      const perRecord = (expected.results as Record<string, boolean> | undefined)?.[key];
      const valid = perRecord ?? expected.valid === true;
      const documents = Array.isArray(value) ? value : [value];
      for (const record of documents) expectSchema(schema, record, valid);
    }
    if (expected.kinds || expected.validated_ids) {
      const evidence = input.evidence as { id?: string; kind: string }[];
      if (expected.kinds) assert.deepEqual(evidence.map(({ kind }) => kind), expected.kinds);
      if (expected.validated_ids) assert.deepEqual(evidence.map(({ id }) => id), expected.validated_ids);
    }
  });
}
