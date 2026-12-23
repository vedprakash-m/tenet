import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { workAssign, workResult } from "../../dist/work/assignments.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function fixture(t: import("node:test").TestContext, stage = "define") {
  const repo = await tmpRepo("careful-records");
  t.after(repo.cleanup);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\n");
  await repo.write("tenet/packets/CP-0001-test/packet.yaml",
    `id: CP-0001\ntitle: Test\ntype: feature\nlane: careful\nstage: ${stage}\nstatus: active\nhistory: []\n`);
  await repo.write("tenet/packets/CP-0001-test/definition.md", "## Acceptance\nImplements: R-1\n- [AB-1] greeting\n");
  await repo.write("tenet/packets/CP-0001-test/criteria.json", JSON.stringify({
    schema_version: 1, work: "CP-0001", implements: ["R-1"],
    acceptance: [{ id: "AB-1", text: "greeting", class: "behavior", methods: ["test"], pass_rule: "binary", test_ids: ["AB-1"] }],
  }));
  repo.git(["add", "."]); repo.git(["commit", "-qm", "fixture"]);
  return repo;
}

test("CP73-A: accepting the writer emits a reserved careful-result event and reuses it", async (t) => {
  const repo = await fixture(t);
  const assignment = (await workAssign("CP-0001", { step: "tests" }, { cwd: repo.path, actor: "writer" })).result;
  const filename = "tenet/packets/CP-0001-test/greeting.test.ts";
  const source = 'test("[AB-1] greeting", () => {});\n';
  await repo.write(filename, source);
  const body = { work: "CP-0001", step: "tests", attempt: assignment.assignment.attempt, assignment_digest: assignment.digest,
    outputs: [`${filename}@sha256:${sha256(Buffer.from(source))}`], proposed_events: [] };
  await repo.write(".tenet/result.json", JSON.stringify(body));
  const accepted = await workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: "writer" });
  const events = await Promise.all(accepted.result.events.map(async (id) =>
    JSON.parse(await readFile(path.join(repo.path, "tenet/packets/CP-0001-test/events", `${id}.json`), "utf8"))));
  const careful = events.find((event) => event.data?.kind === "careful-result");
  assert.ok(careful);
  assert.equal(careful.data.role, "test-writer");
  assert.equal(careful.data.assignment_digest, assignment.digest);
  assert.equal(careful.data.result_digest, `sha256:${sha256(jcs(body))}`);
  assert.deepEqual(careful.data.cases, ["AB-1"]);
  assert.deepEqual(careful.data.outputs, [{ path: filename, digest: `sha256:${sha256(Buffer.from(source))}` }]);
  const repeated = await workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: "writer" });
  assert.deepEqual(repeated.result.events, accepted.result.events);
});

test("CP73-A: agents cannot propose reserved careful-result events", async (t) => {
  const repo = await fixture(t);
  const assignment = (await workAssign("CP-0001", { step: "tests" }, { cwd: repo.path, actor: "writer" })).result;
  await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-0001", step: "tests", attempt: assignment.assignment.attempt,
    assignment_digest: assignment.digest, outputs: [], proposed_events: [{ type: "evidence.recorded", data: { kind: "careful-result" } }] }));
  await assert.rejects(workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: "writer" }),
    (error: { code?: string }) => error.code === "TN-WORK-AUTHORITY");
});

test("CP73-A: judge assignment tells the judge to return typed x-judge", async (t) => {
  const repo = await fixture(t, "verify");
  const assignment = { work: "CP-0001", step: "work", attempt: 1, assignment_digest: `sha256:${"a".repeat(64)}`, outputs: [], proposed_events: [] };
  const digest = `sha256:${sha256(jcs(assignment))}`;
  const accepted = { ...assignment, accepted_at: "2026-12-23T10:00:00Z", digest };
  await repo.write(".tenet/runs/CP-0001/results/verify-work-1.json", JSON.stringify(accepted, null, 2) + "\n");
  await repo.write(`.tenet/runs/CP-0001/journal/${sha256(digest)}.json`, JSON.stringify({ result: accepted,
    result_path: ".tenet/runs/CP-0001/results/verify-work-1.json", events: [] }, null, 2) + "\n");
  await repo.write(".tenet/runs/CP-0001/card.json", JSON.stringify({ work: "CP-0001", result: { digest },
    tested_revision: repo.git(["rev-parse", "HEAD"]).trim() }));
  await repo.write("tenet/packets/CP-0001-test/criteria.json", JSON.stringify({
    schema_version: 1, work: "CP-0001", implements: ["R-1"], acceptance: [],
  }));
  const definition = await readFile(path.join(repo.path, "tenet/packets/CP-0001-test/definition.md"));
  const criteria = await readFile(path.join(repo.path, "tenet/packets/CP-0001-test/criteria.json"));
  await repo.write("tenet/packets/CP-0001-test/events/01JDF000000000000000000071.json", JSON.stringify({
    id: "01JDF000000000000000000071", prev: [], type: "decision.made", work: "CP-0001",
    time: "2026-12-23T10:00:00Z", by: "Owner", data: { kind: "approve", name: "approve-definition", option: "approve",
      request: "01JDF000000000000000000070", definition_digest: `sha256:${sha256(definition)}`, criteria_digest: `sha256:${sha256(criteria)}` },
  }));
  await repo.write("tenet/packets/CP-0001-test/events/01JDF000000000000000000070.json", JSON.stringify({
    id: "01JDF000000000000000000070", prev: [], type: "decision.requested", work: "CP-0001",
    time: "2026-12-23T09:00:00Z", by: "Owner", data: { name: "approve-definition", proof: "local",
      definition_digest: `sha256:${sha256(definition)}`, criteria_digest: `sha256:${sha256(criteria)}` },
  }));
  const judge = (await workAssign("CP-0001", { step: "inspect" }, { cwd: repo.path, actor: "judge" })).result.assignment;
  assert.ok(JSON.stringify(judge).includes("x-judge"));
});
