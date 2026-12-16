import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { writeRefFiles } from "../../dist/core/git.js";
import { serveMcp } from "../../dist/mcp/index.js";
import { reconstructWork } from "../../dist/views/reconstruction.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const work = "pr-144";
const head = "a".repeat(40);
const tested = "b".repeat(40);
const other = "c".repeat(40);
const evaluation = "0123456789abcdef";
const requestId = `sha256:${"1".repeat(64)}`;
const proofPath = `proof/${work}/${evaluation}/491-1.json`;
const requestPath = `decisions/requests/${requestId}.json`;
const presentationPath = `decisions/presentations/${"2".repeat(64)}.json`;
const observationPath = `observations/${work}/${"3".repeat(64)}.json`;
const now = "2026-12-09T16:30:20Z";

type Json = Record<string, unknown>;

function fixture(): Record<string, Json> {
  const subject = { kind: "change", digest: head };
  return {
    [`proof/${work}/latest`]: { id: "491", attempt: 1, startedAt: "2026-12-09T16:00:00Z", evaluation_id: evaluation },
    [proofPath]: {
      schema_version: 1, evaluation_id: evaluation,
      tested: { kind: "merge-candidate", head, commit: tested, base: other },
      tests: { report: "ok", total: 4, passed: 3, failed: 0, skipped: 1, failing: [] },
      rules: [], badge: "advisory", degraded: [],
    },
    [requestPath]: {
      request_id: requestId, repository: "fixture/project", work, target: "findings", subject,
      evaluation_id: evaluation, decision_kind: "approve", allowed_actors: ["ved"],
      policy_revision: "policy", expires_at: "2026-12-09T17:00:00Z",
    },
    [presentationPath]: {
      request_id: requestId, repository: "fixture/project", work, evaluation_id: evaluation, commit: head,
      presented_at: "2026-12-09T16:00:00Z", visible_source_id: "shown", proof: {},
    },
    [observationPath]: {
      kind: "decision-observation", schema_version: 1, data: {
        repository: "fixture/project", pr: 144, source_kind: "pull_request_review", request_id: requestId,
        decision: { kind: "approve", actor: "ved", target: "findings", subject, request_id: requestId,
          evaluation_id: evaluation, proof: { strength: "forge-verified", via: "review", policy_revision: "policy" } },
        observation: { created_at: now, reviewed_commit: head, state: "approved" },
      },
    },
  };
}

function data(files: Record<string, Json>): Json {
  return files[observationPath]?.data as Json;
}

function decision(files: Record<string, Json>): Json {
  return data(files).decision as Json;
}

function observation(files: Record<string, Json>): Json {
  return data(files).observation as Json;
}

async function keep(cwd: string, files: Record<string, Json>): Promise<string> {
  return writeRefFiles("refs/tenet/records", Object.fromEntries(Object.entries(files).map(([name, value]) =>
    [name, `${JSON.stringify(value)}\n`])), "fixture reconstruction", { cwd });
}

test("reconstructs an exact request, presentation, evaluation and PR head; reports the tested candidate separately", async (t) => {
  const repo = await tmpRepo("reconstruct");
  t.after(repo.cleanup);
  const files = fixture();
  const tip = await keep(repo.path, files);
  const result = await reconstructWork(repo.path, work);
  assert.deepEqual(result.authorization, { state: "authorized", actor: "ved", target: "findings",
    tested_revision: head, request_id: requestId, source: observationPath });
  assert.deepEqual(result.checks, { state: "passed", evaluation_id: evaluation, tested_revision: tested,
    total: 4, passed: 3, failed: 0, skipped: 1, badge: "advisory", degraded: [], source: proofPath });
  assert.equal(result.records_revision, tip);
  assert.equal(result.disposition.may_proceed, true);
  assert.deepEqual(result.unknowns, []);
  assert.deepEqual(new Set(result.sources), new Set([`proof/${work}/latest`, proofPath,
    observationPath, requestPath, presentationPath]));
});

test("does not authorize unbound, stale, expired or conflicting records", async (t) => {
  const mutations: Array<[string, (files: Record<string, Json>) => void]> = [
    ["missing request", (files) => { delete files[requestPath]; }],
    ["missing presentation", (files) => { delete files[presentationPath]; }],
    ["other request ID", (files) => { files[requestPath] = { ...files[requestPath], request_id: `sha256:${"4".repeat(64)}` }; }],
    ["other request work", (files) => { files[requestPath] = { ...files[requestPath], work: "pr-145" }; }],
    ["other request evaluation", (files) => { files[requestPath] = { ...files[requestPath], evaluation_id: "other" }; }],
    ["other request target", (files) => { files[requestPath] = { ...files[requestPath], target: "other" }; }],
    ["other request subject", (files) => { files[requestPath] = { ...files[requestPath], subject: { kind: "change", digest: other } }; }],
    ["other presentation request", (files) => { files[presentationPath] = { ...files[presentationPath], request_id: `sha256:${"4".repeat(64)}` }; }],
    ["other presentation evaluation", (files) => { files[presentationPath] = { ...files[presentationPath], evaluation_id: "other" }; }],
    ["other presentation work", (files) => { files[presentationPath] = { ...files[presentationPath], work: "pr-145" }; }],
    ["other presentation commit", (files) => { files[presentationPath] = { ...files[presentationPath], commit: tested }; }],
    ["other presentation repository", (files) => { files[presentationPath] = { ...files[presentationPath], repository: "other/project" }; }],
    ["other decision evaluation", (files) => { decision(files).evaluation_id = "other"; }],
    ["other decision subject", (files) => { decision(files).subject = { kind: "change", digest: tested }; }],
    ["other decision target", (files) => { decision(files).target = "other"; }],
    ["other decision policy", (files) => { decision(files).proof = { policy_revision: "other" }; }],
    ["other observation binding", (files) => { data(files).request_id = `sha256:${"4".repeat(64)}`; }],
    ["other observation repository", (files) => { data(files).repository = "other/project"; }],
    ["other reviewed commit", (files) => { observation(files).reviewed_commit = tested; }],
    ["stale observation", (files) => { observation(files).stale = true; }],
    ["unapproved observation", (files) => { observation(files).state = "dismissed"; }],
    ["not an allowed actor", (files) => { decision(files).actor = "other"; }],
    ["presentation after answer", (files) => { files[presentationPath] = { ...files[presentationPath], presented_at: "2026-12-09T17:00:00Z" }; }],
    ["answer at expiry", (files) => { observation(files).created_at = "2026-12-09T17:00:00Z"; }],
    ["missing proof head", (files) => { (files[proofPath]?.tested as Json).head = ""; }],
    ["other proof evaluation", (files) => { files[proofPath] = { ...files[proofPath], evaluation_id: "other" }; }],
    ["missing proof evaluation", (files) => { delete files[proofPath]?.evaluation_id; }],
  ];
  for (const [label, mutate] of mutations) {
    await t.test(label, async (t) => {
      const repo = await tmpRepo("reconstruct-binding");
      t.after(repo.cleanup);
      const files = fixture();
      mutate(files);
      await keep(repo.path, files);
      const result = await reconstructWork(repo.path, work);
      assert.equal(result.authorization.state, "unknown");
      assert.equal(result.authorization.source, null);
      assert.equal(result.disposition.may_proceed, null);
      assert.ok(result.unknowns.some(({ question }) => question.includes("authorization") || question.includes("proof")));
    });
  }
});

test("does not use an older evaluation or a different work item", async (t) => {
  const repo = await tmpRepo("reconstruct-old");
  t.after(repo.cleanup);
  const files = fixture();
  files[`proof/${work}/latest`] = { ...files[`proof/${work}/latest`], evaluation_id: "ffffffffffffffff" };
  files[`proof/${work}/ffffffffffffffff/492-1.json`] = { ...files[proofPath],
    evaluation_id: "ffffffffffffffff", tested: { kind: "head", head: other, commit: other, base: head } };
  files[`proof/${work}/latest`] = { ...files[`proof/${work}/latest`], id: "492" };
  files[`observations/pr-145/${"4".repeat(64)}.json`] = files[observationPath] ?? {};
  await keep(repo.path, files);
  const result = await reconstructWork(repo.path, work);
  assert.equal(result.checks.state, "passed");
  assert.equal(result.checks.tested_revision, other);
  assert.equal(result.authorization.state, "unknown");
  assert.equal(result.disposition.may_proceed, null);
  assert.equal(result.sources.some((source) => source.includes("pr-145")), false);
});

test("reports missing local ref, missing proof, unknown checks and failed checks without fetching", async (t) => {
  const repo = await tmpRepo("reconstruct-unknown");
  t.after(repo.cleanup);
  repo.git(["remote", "add", "origin", "invalid://must-not-fetch"]);
  let result = await reconstructWork(repo.path, work);
  assert.equal(result.records_revision, null);
  assert.equal(result.checks.state, "unknown");
  assert.equal(result.authorization.state, "unknown");
  assert.deepEqual(result.sources, []);
  assert.deepEqual(result.unknowns[0], { question: "the local records ref is missing", resolver: "records ref maintainer" });
  await keep(repo.path, { [`proof/${work}/latest`]: fixture()[`proof/${work}/latest`] ?? {} });
  result = await reconstructWork(repo.path, work);
  assert.equal(result.checks.state, "unknown");
  assert.equal(result.checks.source, null);
  assert.ok(result.unknowns.some(({ question }) => question === "exact-head proof is missing"));
  const files = fixture();
  files[proofPath] = { ...files[proofPath], tests: { report: "missing", total: 0, passed: 0, failed: 0, skipped: 0 } };
  await keep(repo.path, files);
  result = await reconstructWork(repo.path, work);
  assert.equal(result.checks.state, "unknown");
  assert.equal(result.authorization.state, "authorized");
  assert.equal(result.disposition.may_proceed, null);
  files[proofPath] = { ...files[proofPath], tests: { report: "ok", total: 1, passed: 0, failed: 1, skipped: 0 } };
  await keep(repo.path, files);
  result = await reconstructWork(repo.path, work);
  assert.equal(result.checks.state, "failed");
  assert.equal(result.disposition.may_proceed, false);
  assert.ok(result.unknowns.some(({ resolver }) => resolver === "change author and check owner"));
});

test("MCP validates input and returns the reconstruction result and schema", async (t) => {
  const repo = await tmpRepo("reconstruct-mcp");
  t.after(repo.cleanup);
  await keep(repo.path, fixture());
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tenet_reconstruct", arguments: { work } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "tenet_reconstruct", arguments: { work: "main" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "tenet_reconstruct", arguments: { work, fetch: true } } },
  ];
  const output: string[] = [];
  await serveMcp({ cwd: repo.path, stdin: Readable.from(requests.map((item) => `${JSON.stringify(item)}\n`)),
    stdout: { write: (value) => output.push(String(value)) }, stderr: { write: () => undefined } });
  const responses = output.join("").trim().split("\n").map((line) => JSON.parse(line));
  const tool = responses[0].result.tools.find((entry: { name: string }) => entry.name === "tenet_reconstruct");
  assert.equal(tool.inputSchema.required[0], "work");
  assert.equal(tool.outputSchema.properties.authorization.properties.tested_revision.type[1], "null");
  assert.equal(responses[1].result.isError, false);
  assert.equal(responses[1].result.structuredContent.authorization.state, "authorized");
  const validate = new Ajv2020().compile(tool.outputSchema);
  assert.equal(validate(responses[1].result.structuredContent), true, JSON.stringify(validate.errors));
  assert.equal(responses[2].error.code, -32602);
  assert.equal(responses[3].error.code, -32602);
});
