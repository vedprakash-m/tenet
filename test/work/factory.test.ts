import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { workNew, recordRun } from "../../dist/work/operations.js";
import { factoryPurpose } from "../../dist/work/factory.js";
import { validate } from "../../dist/core/schema.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const now = () => new Date("2026-12-23T21:00:00Z");
const factory = {
  workers: { builder: { role: "builder", agent_definition: "agents/builder.md", model: "example" } },
  routing: { default: "builder" },
};

async function repository() {
  const repo = await tmpRepo("factory-work");
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\npaths: {records: tenet}\n");
  await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
    "id: CP-1234", "title: Test work", "type: feature", "lane: careful", "stage: build", "status: active",
    "history: [{at: 2026-12-01T00:00Z, to: intake, by: Owner}]", "",
  ].join("\n"));
  repo.git(["add", "."]);
  repo.git(["commit", "--quiet", "-m", "fixture"]);
  return repo;
}

test("factory packets state a purpose and an improvement needs evidence", async () => {
  const repo = await repository();
  try {
    const base = { title: "Factory work", type: "factory", workType: "factory", base: "HEAD" };
    await assert.rejects(workNew(base, { cwd: repo.path, now }), (error: unknown) => (error as { code?: string }).code === "TN-USAGE-WORK");
    await assert.rejects(workNew({ ...base, purpose: "invalid" }, { cwd: repo.path, now }), (error: unknown) => (error as { code?: string }).code === "TN-USAGE-WORK");
    await assert.rejects(workNew({ ...base, purpose: "improvement" }, { cwd: repo.path, now }), (error: unknown) => (error as { code?: string }).code === "TN-USAGE-WORK");
    const result = await workNew({ ...base, purpose: "improvement", improvement: "R-127 evidence" }, { cwd: repo.path, now });
    const packet = parse(await readFile(path.join(repo.path, "tenet", "packets", "CP-0001-factory-work", "packet.yaml"), "utf8"));
    assert.equal(packet.type, "factory");
    assert.equal(packet.purpose, "improvement");
    assert.equal(packet.improvement, "R-127 evidence");
    assert.ok(result.result.work);
    for (const purpose of ["mandatory-replacement", "containment", "restoration"]) {
      const next = await workNew({ ...base, title: `Factory ${purpose}`, purpose }, { cwd: repo.path, now });
      assert.ok(next.result.work);
    }
  } finally {
    await repo.cleanup();
  }
});

test("factory purpose is explicit and the work and packet schemas preserve it", () => {
  for (const purpose of ["mandatory-replacement", "containment", "restoration"]) {
    assert.deepEqual(factoryPurpose({ type: "factory", purpose }), { purpose });
  }
  assert.throws(() => factoryPurpose({ type: "feature", purpose: "restoration" }));
  const work = { schema_version: 1, alias: "CP-1234", ulid: "01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "Factory", type: "factory", work_type: "factory", created: "2026-12-23T21:00:00Z" };
  assert.equal(validate("work", work).ok, false);
  assert.equal(validate("work", { ...work, purpose: "restoration" }).ok, true);
  assert.equal(validate("work", { ...work, purpose: "improvement" }).ok, false);
  assert.equal(validate("work", { ...work, purpose: "improvement", improvement: "R-127: fixture" }).ok, true);
});

test("run records retain a factory digest and selected routing without executing it", async () => {
  const repo = await repository();
  try {
    const request = {
      schema_version: 1, type: "run.started", work: "CP-1234", by: "runner", run_id: "run-1", seq: 0,
      data: {
        actor_chain: ["runner", "command", "card-1"],
        environment: { adapter: "command", host_version: "1.2.3", platform: "win32", tested: true, allow_untested: false, usd_cap: null },
      },
    };
    await repo.write("request.json", JSON.stringify(request));
    const without = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
    const filename = (id: string) => path.join(repo.path, "tenet", "packets", "CP-1234-test", "events", id + ".json");
    assert.equal(JSON.parse(await readFile(filename(without.result.events[0] ?? ""), "utf8")).data.factory, undefined);
    await repo.write("factory.yaml", JSON.stringify(factory));
    await repo.write("request.json", JSON.stringify({ ...request, run_id: "run-2", data: { ...request.data, role: "builder" } }));
    const withFactory = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
    const event = JSON.parse(await readFile(filename(withFactory.result.events[0] ?? ""), "utf8"));
    assert.match(event.data.factory.digest, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(event.data.factory.route, { worker: "builder", role: "builder", agent_definition: "agents/builder.md", model: "example" });
    assert.equal(event.data.factory.path, "factory.yaml");
    assert.equal(event.data.role, "builder");
    assert.equal(event.data.factory.definition, undefined);
    await repo.write("request.json", JSON.stringify({ ...request, type: "run.steered", seq: 1, run_id: "run-2", data: { recovery_action: "continue" } }));
    const steered = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
    const followup = JSON.parse(await readFile(filename(steered.result.events[0] ?? ""), "utf8"));
    assert.equal(followup.data.factory.digest, event.data.factory.digest);
    assert.deepEqual(followup.data.factory.route, event.data.factory.route);
  } finally {
    await repo.cleanup();
  }
});

test("explicit route persists from the start and factory text is refused before event writes", async () => {
  const repo = await repository();
  try {
    const base = {
      schema_version: 1, work: "CP-1234", by: "runner", run_id: "run-3",
      data: {
        actor_chain: ["runner", "command", "card-1"],
        environment: { adapter: "command", host_version: "1.2.3", platform: "win32", tested: true, allow_untested: false, usd_cap: null },
      },
    };
    const definition = {
      workers: {
        builder: { role: "builder", agent_definition: "agents/builder.md", model: "example" },
        deep: { role: "builder", agent_definition: "agents/deep.md", harness: "deep" },
      },
      routing: { default: "builder", rules: [{ complexity: "high", worker: "deep" }] },
    };
    await repo.write("factory.yaml", JSON.stringify(definition));
    await repo.write("request.json", JSON.stringify({ ...base, type: "run.started", seq: 0, data: { ...base.data, route: { complexity: "high" } } }));
    const started = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
    const filename = (id: string) => path.join(repo.path, "tenet", "packets", "CP-1234-test", "events", id + ".json");
    const start = JSON.parse(await readFile(filename(started.result.events[0] ?? ""), "utf8"));
    assert.equal(start.data.factory.route.worker, "deep");
    await repo.write("request.json", JSON.stringify({ ...base, type: "run.steered", seq: 1, data: { recovery_action: "continue" } }));
    const steered = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
    const followup = JSON.parse(await readFile(filename(steered.result.events[0] ?? ""), "utf8"));
    assert.deepEqual(followup.data.factory, start.data.factory);
    await repo.write("factory.yaml", "workers: [\n");
    await repo.write("request.json", JSON.stringify({ ...base, type: "run.ended", seq: 2, data: {
      usage: null, cost: { amount: null, unit: null, status: "unknown" }, state: "done", subrun_summaries: [],
    } }));
    const ended = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
    const final = JSON.parse(await readFile(filename(ended.result.events[0] ?? ""), "utf8"));
    assert.deepEqual(final.data.factory, start.data.factory);
    await repo.write("factory.yaml", JSON.stringify({ ...definition, workers: { builder: { ...definition.workers.builder, model: "ghp_" + "a".repeat(5000) } } }));
    await repo.write("request.json", JSON.stringify({ ...base, run_id: "run-4", type: "run.started", seq: 0 }));
    await assert.rejects(recordRun("CP-1234", "request.json", { cwd: repo.path, now }), (error: unknown) =>
      (error as { code?: string }).code === "TN-SCHEMA" || (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  } finally {
    await repo.cleanup();
  }
});

test("factory field and run selector table accepts ordinary names and refuses every credential shape", async () => {
  const repo = await repository();
  try {
    const reference = "builder@sha256:" + "a".repeat(64);
    const accepted = ["task-runner", "risk-reviewer", "desk-agent", "tokenizer", "documentationwriter", "secrets-scanner",
      "agents/secrets-scanner.md", "token-counter", reference, "npm_audit", "sk-reviewer"];
    const refused = [
      ["ghp_", "abcd"], ["github_pat_", "abcdefgh"], ["xoxb-", "abcdefgh"],
      ["sk-proj-", "abcdefgh"], ["sk-ant-", "abcdefgh"], ["sk-svcacct-", "abcdefgh"], ["sk-admin-", "abcdefgh"],
      ["sk-", "abcdefghijklmnop"], ["sk_live_", "abcdefgh"], ["rk_test_", "abcdefgh"],
      ["npm_", "abcdefghijklmnop"], ["AIza", "abcdefghijklmnopqrst"], ["AKIA", "A".repeat(16)], ["eyJ", "abcdefghijklmnop."],
    ];
    const base = { schema_version: 1, work: "CP-1234", by: "runner", type: "run.started", seq: 0, data: {
      actor_chain: ["runner", "command", "card-1"],
      environment: { adapter: "command", host_version: "1.2.3", platform: "win32", tested: true, allow_untested: false, usd_cap: null },
    } };
    const worker = { role: "builder", agent_definition: "agents/builder.md", model: "example" };
    await repo.write("factory.yaml", JSON.stringify({ workers: { builder: worker }, routing: { default: "builder" } }));
    for (const value of accepted) {
      for (const field of ["worker", "role", "agent_definition", "model", "harness"] as const) {
        const key = field === "worker" ? value : "builder";
        const entry = field === "worker" ? worker : { ...worker, [field]: value };
        const checked = validate("factory", { workers: { [key]: entry } });
        assert.equal(checked.ok, true, `${field}: ${value}: ${JSON.stringify(checked.errors)}`);
      }
      for (const field of ["role", "complexity"] as const) {
        assert.equal(validate("factory", { workers: { builder: worker }, routing: { rules: [{ worker: "builder", [field]: value }] } }).ok, true, `${field}: ${value}`);
      }
      const run_id = `run-${accepted.indexOf(value) + 10}`;
      await repo.write("request.json", JSON.stringify({ ...base, run_id, data: { ...base.data, role: value, complexity: value } }));
      const result = await recordRun("CP-1234", "request.json", { cwd: repo.path, now });
      const event = JSON.parse(await readFile(path.join(repo.path, "tenet", "packets", "CP-1234-test", "events", result.result.events[0] + ".json"), "utf8"));
      assert.equal(event.data.role, value);
      assert.equal(event.data.complexity, value);
    }
    for (const [index, [prefix, body]] of refused.entries()) {
      const value = prefix + body;
      for (const field of ["worker", "role", "agent_definition", "model", "harness"] as const) {
        const key = field === "worker" ? value : "builder";
        const entry = field === "worker" ? worker : { ...worker, [field]: value };
        const checked = validate("factory", { workers: { [key]: entry } });
        assert.equal(checked.ok, false, `${field}: ${value}`);
      }
      for (const field of ["role", "complexity"] as const) {
        assert.equal(validate("factory", { workers: { builder: worker }, routing: { rules: [{ worker: "builder", [field]: value }] } }).ok, false, `${field}: ${value}`);
      }
      await repo.write("request.json", JSON.stringify({ ...base, run_id: `run-${index + 100}`, data: { ...base.data, role: value } }));
      await assert.rejects(recordRun("CP-1234", "request.json", { cwd: repo.path, now }), (error: unknown) =>
        (error as { code?: string }).code === "TN-WORK-AUTHORITY" || (error as { code?: string }).code === "TN-SCHEMA");
    }
  } finally {
    await repo.cleanup();
  }
});
