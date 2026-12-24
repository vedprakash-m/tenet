import assert from "node:assert/strict";
import { readFile, symlink } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { validate } from "../../dist/core/schema.js";
import { loadFactory, routeFactory } from "../../dist/policy/factory.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { changedSurfaces } from "../../dist/verify/record.js";
import type { Policy } from "../../dist/policy/types.js";

const definition = {
  schema_version: 1,
  workers: {
    normal: { role: "builder", agent_definition: "agents/builder.md", model: "model-a", harness: "harness-a" },
    critic: { role: "critic", agent_definition: "agents/critic.md", model: "model-b" },
    deep: { role: "builder", agent_definition: "agents/deep.md", harness: "harness-b" },
  },
  routing: {
    default: "normal",
    rules: [
      { lane: "careful", worker: "normal" },
      { role: "critic", worker: "critic" },
      { complexity: "high", worker: "deep" },
      { lane: "deep", role: "builder", worker: "deep" },
    ],
  },
  environments: { local: { image: "example/image" } },
  identities: { bot: { owner: "example" } },
  channels: { decisions: { kind: "pull-request" } },
  triggers: { manual: { kind: "manual" } },
  scorers: { quality: { kind: "example" } },
  comparison_suites: { baseline: { kind: "example" } },
  critic_model_families: ["family-a", "family-b"],
  engine_adapter: "example-adapter",
};

test("factory schema validates the definition and rejects malformed workers and routes", () => {
  assert.deepEqual(validate("factory", definition), { ok: true, errors: [] });
  for (const value of [
    {},
    { ...definition, workers: {} },
    { ...definition, workers: { bad: { role: "builder" } } },
    { ...definition, routing: { rules: [{ role: "critic", worker: "missing" }] } },
    { ...definition, routing: { rules: [{ worker: "normal" }] } },
    { ...definition, engine_adapter: 42 },
  ]) assert.equal(validate("factory", value).ok, false);
});

test("factory is optional, hashes original bytes and refuses duplicate YAML and dangling references", async () => {
  const repo = await tmpRepo("factory-policy");
  try {
    assert.equal(await loadFactory(repo.path), null);
    const text = JSON.stringify(definition, null, 2);
    await repo.write("factory.yaml", text);
    const first = await loadFactory(repo.path);
    assert.deepEqual(first?.definition, definition);
    assert.match(first?.digest ?? "", /^sha256:[a-f0-9]{64}$/);
    assert.equal(first?.path, "factory.yaml");
    const changed = text.replaceAll("\n", "\r\n");
    await repo.write("factory.yaml", changed);
    assert.notEqual((await loadFactory(repo.path))?.digest, first?.digest);
    await repo.write("factory.yaml", "workers: {}\nworkers: {}\n");
    await assert.rejects(loadFactory(repo.path), (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
    await repo.write("factory.yaml", JSON.stringify({ ...definition, routing: { default: "absent" } }));
    await assert.rejects(loadFactory(repo.path), (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
    await repo.write("factory.yaml", JSON.stringify({ ...definition, workers: { a: { ...definition.workers.normal, environment: "missing" } } }));
    await assert.rejects(loadFactory(repo.path), (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
  } finally {
    await repo.cleanup();
  }
});

test("factory routing selects specific matches, defaults only on a miss and refuses equal ambiguity", () => {
  assert.deepEqual(routeFactory(definition, { lane: "deep", role: "builder" }), {
    worker: "deep", role: "builder", agent_definition: "agents/deep.md", harness: "harness-b",
  });
  assert.equal(routeFactory(definition, { role: "critic" })?.model, "model-b");
  assert.equal(routeFactory(definition, { complexity: "high" })?.worker, "deep");
  assert.equal(routeFactory(definition, { lane: "quick" })?.worker, "normal");
  assert.equal(routeFactory({ workers: definition.workers }, { lane: "quick" }), null);
  assert.throws(() => routeFactory({
    ...definition, routing: { rules: [{ lane: "deep", worker: "normal" }, { role: "critic", worker: "critic" }] },
  }, { lane: "deep", role: "critic" }), (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
});

test("published platform mappings are non-normative and validate against the factory schema", async () => {
  for (const filename of ["warp-factories.md", "symphony-dispatcher.md"]) {
    const markdown = await readFile(path.join("docs", "mappings", filename), "utf8");
    assert.match(markdown, /non-normative/i);
    assert.match(markdown, /conformance/i);
    const example = /```yaml\n([\s\S]*?)```/.exec(markdown)?.[1];
    assert.ok(example, filename);
    assert.deepEqual(validate("factory", parse(example)), { ok: true, errors: [] }, filename);
    if (filename === "warp-factories.md") {
      const factory = parse(example);
      assert.equal(routeFactory(factory, { lane: "careful", role: "builder" })?.worker, "builder");
      assert.equal(routeFactory(factory, { lane: "careful", role: "critic" })?.worker, "critic");
    }
  }
});

test("factory text used in run events is bounded and schema-shaped", () => {
  for (const [field, value] of [
    ["model", "ghp_" + "a".repeat(5000)],
    ["model", "a".repeat(257)],
    ["harness", "bad value"],
    ["role", "a".repeat(257)],
    ["agent_definition", "bad value"],
  ] as const) {
    const workers = { builder: { ...definition.workers.normal, [field]: value } };
    assert.equal(validate("factory", { ...definition, workers }).ok, false, field);
  }
  assert.equal(validate("factory", { ...definition, routing: { rules: [
    { lane: "careful", role: "critic", worker: "normal" },
    { lane: "careful", role: "critic", worker: "critic" },
  ] } }).ok, false);
});

test("ordinary factory names remain valid while real key shapes are refused", () => {
  for (const name of ["task-runner", "risk-reviewer", "desk-agent", "tokenizer", "documentationwriter"]) {
    assert.equal(validate("factory", { workers: { [name]: { ...definition.workers.normal, role: name, model: name, harness: name } }, routing: { default: name } }).ok, true, name);
  }
  assert.equal(validate("factory", { workers: { builder: { ...definition.workers.normal, agent_definition: "agents/secrets-scanner.md" } } }).ok, true);
  for (const key of ["ghp_abcd1234", "github_pat_abcd1234", "sk-abcdefghijklmnop", "npm_abcd1234efgh5678", "AKIA" + "A".repeat(16)]) {
    assert.equal(validate("factory", { workers: { builder: { ...definition.workers.normal, model: key } } }).ok, false, key);
  }
});

test("factory reader refuses symlinks to outside files", async (context) => {
  const repo = await tmpRepo("factory-safe");
  const outside = await tmpRepo("factory-outside");
  try {
    await outside.write("outside.yaml", "workers: {builder: {role: builder}}\n");
    let linked = false;
    try {
      await symlink(path.join(outside.path, "outside.yaml"), path.join(repo.path, "factory.yaml"), "file");
      linked = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") context.skip("file symlinks unavailable");
      else throw error;
    }
    if (linked) {
      await assert.rejects(loadFactory(repo.path), (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
    }
  } finally {
    await repo.cleanup();
    await outside.cleanup();
  }
});

test("factory reader caps size and never echoes YAML source in errors", async () => {
  const limit = await tmpRepo("factory-limit");
  try {
    await limit.write("factory.yaml", "x".repeat(65_537));
    await assert.rejects(loadFactory(limit.path), (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
    await limit.write("factory.yaml", "workers: {}\nsecret-sentinel-unsafe: [\n");
    await assert.rejects(loadFactory(limit.path), (error: unknown) => {
      const message = (error as { message?: string }).message ?? "";
      return (error as { code?: string }).code === "TN-SCHEMA" && !message.includes("secret-sentinel-unsafe") &&
        /line \d+, column \d+/.test(message);
    });
  } finally {
    await limit.cleanup();
  }
});

test("the root factory definition is a protected change", async () => {
  const repo = await tmpRepo("factory-protected");
  try {
    await repo.write("initial", "initial");
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "initial"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    await repo.write("factory.yaml", JSON.stringify(definition));
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "factory"]);
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const policy: Policy = { standard: "0.1.0-alpha.0", kit_path: null, paths: { records: "tenet" }, level: "observe", rules: {}, specs: { id_prefix: "R", documents: [] }, findings: [] };
    assert.deepEqual(await changedSurfaces({ base, commit: head, head, kind: "head" }, policy, repo.path), {
      protected: ["factory.yaml"], workflow_changed: false, firstSetup: false,
    });
  } finally {
    await repo.cleanup();
  }
});
