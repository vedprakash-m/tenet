import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { validate } from "../../dist/core/schema.js";
import { workAssign, workResult } from "../../dist/work/assignments.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { sharedApproval } from "../helpers/sharedApproval.ts";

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

const packetDirectory = "tenet/packets/CP-0001-test";
const eventId = (number: string) => `01JDF0000000000000000000${number}`;
const hash = (value: string) => `sha256:${sha256(value)}`;

async function roleFixture(t: import("node:test").TestContext, role: "builder" | "judge",
  options: { pin?: boolean; writer?: boolean; builder?: boolean; judgeAsked?: boolean } = {}) {
  const repo = await fixture(t, role === "judge" ? "verify" : "build");
  await sharedApproval(repo);
  const commit = repo.git(["rev-parse", "HEAD"]).trim();
  const tree = repo.git(["rev-parse", "HEAD^{tree}"]).trim();
  const approval = hash("approval");
  const base = { kind: "careful-result", station: "define", step: "tests", attempt: 1, assignment_digest: hash("assignment"),
    card_digest: hash("card"), actor: "writer", result_digest: hash("result"), approval_ref: { request_id: approval, decision_key: "d".repeat(64) },
    definition_digest: hash("definition"), criteria_digest: hash("criteria") };
  let prev: string[] = [];
  const event = async (id: string, type: string, data: Record<string, unknown>) => {
    await repo.write(`${packetDirectory}/events/${id}.json`, JSON.stringify({ id, prev, type, work: "CP-0001",
      time: "2026-12-23T10:00:00Z", by: "fixture", data }));
    prev = [id];
  };
  if (options.pin !== false) {
    await event(eventId("80"), "evidence.recorded", { kind: "pin", pin: "old", digest: hash("old") });
    await event(eventId("70"), "evidence.recorded", { kind: "pin", pin: "new", digest: hash("new") });
  }
  if (options.writer !== false) {
    await event(eventId("60"), "evidence.recorded", { ...base, role: "test-writer", cases: [], outputs: [] });
    await event(eventId("50"), "evidence.recorded", { ...base, role: "test-writer", cases: [], outputs: [] });
  }
  if (role === "judge" && options.builder !== false) {
    await event(eventId("40"), "evidence.recorded", { ...base, role: "builder", pin_event: eventId("70"), pin_id: "new",
      pin_digest: hash("new"), writer_result_event: eventId("50"), outputs: [] });
    await event(eventId("30"), "evidence.recorded", { ...base, role: "builder", pin_event: eventId("70"), pin_id: "new",
      pin_digest: hash("new"), writer_result_event: eventId("50"), outputs: [] });
  }
  const assignment = { work: "CP-0001", station: role === "judge" ? "verify" : "build", step: role === "judge" ? "inspect" : "work",
    attempt: 1, card: role, inputs: [], allowed_paths: ["tenet/packets/CP-0001-test/**"], budget_tokens: 1000,
    deadline: "2026-12-23T12:00:00Z" };
  if (role === "judge") {
    if (options.judgeAsked !== false) Object.assign(assignment, { "x-judge": { required: true, instruction: "Return x-judge." } });
    const prior = { work: "CP-0001", step: "work", attempt: 1, assignment_digest: hash("prior"), outputs: [], proposed_events: [] };
    const digest = hash(jcs(prior));
    const accepted = { ...prior, accepted_at: "2026-12-23T10:00:00Z", digest };
    await repo.write(".tenet/runs/CP-0001/results/verify-work-1.json", JSON.stringify(accepted, null, 2) + "\n");
    await repo.write(`.tenet/runs/CP-0001/journal/${sha256(digest)}.json`, JSON.stringify({ result: accepted,
      result_path: ".tenet/runs/CP-0001/results/verify-work-1.json", events: [] }, null, 2) + "\n");
    const card = { work: "CP-0001", result: { digest }, tested_revision: commit };
    const cardPath = ".tenet/runs/CP-0001/card.json";
    await repo.write(cardPath, JSON.stringify(card));
    Object.assign(assignment, { inputs: [{ name: "card", source: cardPath, trust: "repository",
      hash: hash(JSON.stringify(card)) }] });
  }
  const assignmentDigest = hash(jcs(assignment));
  const assignmentPath = `.tenet/runs/CP-0001/assignments/${assignment.station}-${assignment.step}-1`;
  await repo.write(`${assignmentPath}.json`, JSON.stringify(assignment));
  await repo.write(`${assignmentPath}.receipt.json`, JSON.stringify({ assignment_digest: assignmentDigest, fence: null,
    actor: role, card: { name: role, digest: hash(role) }, inputs: assignment.inputs, checked_at: "2026-12-23T10:00:00Z" }));
  const result = (extra: Record<string, unknown> = {}) => ({ work: "CP-0001", step: assignment.step, attempt: 1,
    assignment_digest: assignmentDigest, outputs: [], proposed_events: [], ...extra });
  return { repo, commit, tree, result, event };
}

async function send(repo: Awaited<ReturnType<typeof tmpRepo>>, role: string, value: unknown) {
  await repo.write(".tenet/result.json", JSON.stringify(value));
  return workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: role });
}

test("CP73-A: accepting the writer emits a reserved careful-result event and reuses it", async (t) => {
  const repo = await fixture(t);
  const approval = await sharedApproval(repo);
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
  assert.deepEqual(careful.data.approval_ref, approval);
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

test("CP73-A2: writer records only cases declared by its own output", async (t) => {
  const repo = await fixture(t);
  await sharedApproval(repo);
  const assignment = (await workAssign("CP-0001", { step: "tests" }, { cwd: repo.path, actor: "writer" })).result;
  const filename = "tenet/packets/CP-0001-test/greeting.test.ts";
  const source = 'test("[AB-9] unrelated", () => {});\n';
  await repo.write(filename, source);
  await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-0001", step: "tests", attempt: assignment.assignment.attempt,
    assignment_digest: assignment.digest, outputs: [`${filename}@sha256:${sha256(Buffer.from(source))}`], proposed_events: [] }));
  const accepted = await workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: "writer" });
  const events = await Promise.all(accepted.result.events.map(async (id) => JSON.parse(await readFile(path.join(repo.path,
    "tenet/packets/CP-0001-test/events", `${id}.json`), "utf8"))));
  const careful = events.find((event) => event.data?.kind === "careful-result");
  assert.deepEqual(careful?.data.cases, ["AB-9"]);
});

test("CP73-A3: local-only approval accepts the writer without a counted event", async (t) => {
  const repo = await fixture(t);
  const definition = await readFile(path.join(repo.path, packetDirectory, "definition.md"));
  const criteria = await readFile(path.join(repo.path, packetDirectory, "criteria.json"));
  await repo.write(`${packetDirectory}/events/${eventId("99")}.json`, JSON.stringify({
    id: eventId("99"), prev: [], type: "decision.made", work: "CP-0001", time: "2026-12-23T10:00:00Z",
    by: "Owner", data: { name: "approve-definition", option: "approve", request: "local",
      definition_digest: `sha256:${sha256(definition)}`, criteria_digest: `sha256:${sha256(criteria)}` },
  }));
  const assignment = (await workAssign("CP-0001", { step: "tests" }, { cwd: repo.path, actor: "writer" })).result;
  await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-0001", step: "tests", attempt: assignment.assignment.attempt,
    assignment_digest: assignment.digest, outputs: [], proposed_events: [] }));
  const accepted = await workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: "writer" });
  assert.equal(accepted.result.accepted, true);
  assert.deepEqual(accepted.result.events, []);
  assert.match(accepted.findings[0]?.message ?? "", /not count as a verified outcome.*shared approval/i);
  assert.equal(accepted.findings[0]?.severity, "warning");
  const retry = await workResult("CP-0001", ".tenet/result.json", { cwd: repo.path, actor: "writer" });
  assert.match(retry.findings.map((finding) => finding.message).join(" "), /not count as a verified outcome.*shared approval/i);
});

test("CP73-A3: missing pin, writer and builder receipts warn without blocking", async (t) => {
  for (const [role, options, reason] of [
    ["builder", { pin: false }, /pin/i],
    ["builder", { writer: false }, /writer/i],
    ["judge", { builder: false }, /builder/i],
  ] as const) {
    const { repo, result, commit, tree } = await roleFixture(t, role, options);
    const accepted = await send(repo, role, result(role === "judge" ? { "x-judge": {
      judged_commit: commit, judged_tree: tree, verdict: "accept", findings: [] } } : {}));
    assert.equal(accepted.result.accepted, true);
    assert.deepEqual(accepted.result.events, []);
    assert.match(accepted.findings[0]?.message ?? "", /not count as a verified outcome/i);
    assert.match(accepted.findings[0]?.message ?? "", reason);
  }
});

test("CP73-A3: a legacy judge assignment does not require x-judge", async (t) => {
  const { repo, result } = await roleFixture(t, "judge", { judgeAsked: false });
  const accepted = await send(repo, "judge", result());
  assert.equal(accepted.result.accepted, true);
  assert.deepEqual(accepted.result.events, []);
  assert.match(accepted.findings[0]?.message ?? "", /not count as a verified outcome.*assignment.*x-judge/i);
});

test("CP73-A3: a current judge assignment still requires x-judge", async (t) => {
  const { repo, result } = await roleFixture(t, "judge");
  await assert.rejects(send(repo, "judge", result()), (error: { code?: string }) => error.code === "TN-SCHEMA");
});

test("CP73-A2: careful output and approval objects have only their exact fields", () => {
  const base = { id: eventId("99"), prev: [], type: "evidence.recorded", work: "CP-0001", data: {
    kind: "careful-result", role: "test-writer", station: "define", step: "tests", attempt: 1,
    assignment_digest: hash("assignment"), card_digest: hash("card"), actor: "writer", result_digest: hash("result"),
    definition_digest: hash("definition"), criteria_digest: hash("criteria"), cases: [],
    approval_ref: { request_id: hash("request"), decision_key: "d".repeat(64) }, outputs: [{ path: "test.ts", digest: hash("test") }],
  } };
  assert.equal(validate("event", base).ok, true);
  assert.equal(validate("event", { ...base, data: { ...base.data, outputs: [{ path: "test.ts", digest: hash("test"), extra: true }] } }).ok, false);
  assert.equal(validate("event", { ...base, data: { ...base.data, outputs: [{ path: "test.ts", digest: "wrong" }] } }).ok, false);
  assert.equal(validate("event", { ...base, data: { ...base.data, approval_ref: { ...base.data.approval_ref, extra: true } } }).ok, false);
});

test("CP73-A2: builder refuses malformed output rather than filtering it", async (t) => {
  const { repo, result } = await roleFixture(t, "builder");
  await assert.rejects(send(repo, "builder", result({ outputs: ["not-a-digest"] })),
    (error: { code?: string; message?: string }) => error.code === "TN-WORK-STALE" && /path@sha256/.test(error.message ?? ""));
});

test("CP73-A2: newest pin and roles follow prev, not the event filename", async (t) => {
  const { repo, result } = await roleFixture(t, "builder");
  const accepted = await send(repo, "builder", result());
  const event = JSON.parse(await readFile(path.join(repo.path, packetDirectory, "events", `${accepted.result.events[0]}.json`), "utf8"));
  assert.equal(event.data.pin_event, eventId("70"));
  assert.equal(event.data.writer_result_event, eventId("50"));
});

test("CP73-A2: competing packet heads refuse acceptance", async (t) => {
  const { repo, result } = await roleFixture(t, "builder");
  const id = eventId("90");
  await repo.write(`${packetDirectory}/events/${id}.json`, JSON.stringify({ id, prev: [], type: "claim.stated", work: "CP-0001",
    time: "2026-12-23T10:00:00Z", by: "fixture", data: {} }));
  await assert.rejects(send(repo, "builder", result()),
    (error: { code?: string; message?: string }) => error.code === "TN-WORK-STALE" && /heads/.test(error.message ?? ""));
});

test("CP73-A2: judge checks commit, tree and assignment revision", async (t) => {
  const { repo, commit, tree, result } = await roleFixture(t, "judge");
  const judge = (judged_commit: string, judged_tree: string) => ({ "x-judge": { judged_commit, judged_tree, verdict: "accept", findings: [] } });
  for (const values of [[commit, "f".repeat(40)], ["e".repeat(40), tree]] as const) {
    await assert.rejects(send(repo, "judge", result(judge(...values))),
      (error: { code?: string; message?: string }) => error.code === "TN-WORK-STALE" && /named revision/.test(error.message ?? ""));
  }
  const cardPath = ".tenet/runs/CP-0001/card.json";
  const card = JSON.parse(await readFile(path.join(repo.path, cardPath), "utf8"));
  await repo.write(cardPath, JSON.stringify({ ...card, tested_revision: "e".repeat(40) }));
  await assert.rejects(send(repo, "judge", result(judge(commit, tree))),
    (error: { code?: string; message?: string }) => error.code === "TN-WORK-STALE" && /named revision/.test(error.message ?? ""));
  await repo.write(cardPath, JSON.stringify(card));
  const accepted = await send(repo, "judge", result(judge(commit, tree)));
  const event = JSON.parse(await readFile(path.join(repo.path, packetDirectory, "events", `${accepted.result.events[0]}.json`), "utf8"));
  assert.equal(event.data.builder_result_event, eventId("30"));
  assert.equal(event.data.judged_tree, tree);
});

test("CP73-VOID: a newer unrecorded writer voids its older result and retry is idempotent", async (t) => {
  const repo = await fixture(t);
  await sharedApproval(repo);
  const assignment = (await workAssign("CP-0001", { step: "tests" }, { cwd: repo.path, actor: "writer" })).result;
  const body = (attempt: number, assignmentDigest: string) => ({ work: "CP-0001", step: "tests", attempt,
    assignment_digest: assignmentDigest, outputs: [], proposed_events: [] });
  const first = await send(repo, "writer", body(1, assignment.digest));
  assert.equal(first.result.events.length, 1);
  const next = (await workAssign("CP-0001", { step: "tests", attempt: 2 }, { cwd: repo.path, actor: "writer" })).result;
  repo.git(["update-ref", "-d", "refs/tenet/records"]);
  const value = body(2, next.digest);
  const accepted = await send(repo, "writer", value);
  assert.equal(accepted.result.accepted, true);
  assert.equal(accepted.result.events.length, 1);
  const id = accepted.result.events[0]!;
  const event = JSON.parse(await readFile(path.join(repo.path, packetDirectory, "events", `${id}.json`), "utf8"));
  assert.deepEqual(event.data, { kind: "careful-result-void", role: "test-writer", station: "define", step: "tests",
    attempt: 2, assignment_digest: next.digest, result_digest: hash(jcs(value)), replaces: first.result.events[0],
    reason: "no shared approval reference is recorded" });
  const retry = await send(repo, "writer", value);
  assert.deepEqual(retry.result.events, accepted.result.events);
});

test("CP73-VOID: builder and legacy judge void their own older result, not another role", async (t) => {
  for (const role of ["builder", "judge"] as const) {
    const { repo, event, result, commit, tree } = await roleFixture(t, role, { judgeAsked: false });
    const base = { kind: "careful-result", role, station: role === "judge" ? "verify" : "build",
      step: role === "judge" ? "inspect" : "work", attempt: 1, assignment_digest: hash("old"), card_digest: hash("old"),
      actor: role, result_digest: hash("old"), approval_ref: { request_id: hash("approval"), decision_key: "d".repeat(64) },
      definition_digest: hash("definition"), criteria_digest: hash("criteria") };
    await event(eventId("20"), "evidence.recorded", role === "builder" ? { ...base, pin_event: eventId("70"), pin_id: "new",
      pin_digest: hash("new"), writer_result_event: eventId("50"), outputs: [] } : { ...base, pin_event: eventId("70"),
      pin_id: "new", pin_digest: hash("new"), writer_result_event: eventId("50"), builder_result_event: eventId("30"),
      judged_commit: commit, judged_tree: tree, verdict: "accept", findings: [], findings_digest: hash(jcs([])), blocking_count: 0 });
    if (role === "builder") repo.git(["update-ref", "-d", "refs/tenet/records"]);
    const value = result();
    const accepted = await send(repo, role, value);
    assert.equal(accepted.result.events.length, 1);
    const id = accepted.result.events[0]!;
    const written = JSON.parse(await readFile(path.join(repo.path, packetDirectory, "events", `${id}.json`), "utf8"));
    assert.equal(written.data.kind, "careful-result-void");
    assert.equal(written.data.role, role);
    assert.equal(written.data.replaces, eventId("20"));
    assert.equal(written.data.result_digest, hash(jcs(value)));
    assert.match(written.data.reason, role === "builder" ? /shared approval/ : /x-judge/);
    assert.deepEqual((await send(repo, role, value)).result.events, accepted.result.events);
  }
});

test("CP73-VOID: agents cannot propose a careful-result-void", async (t) => {
  const repo = await fixture(t);
  const assignment = (await workAssign("CP-0001", { step: "tests" }, { cwd: repo.path, actor: "writer" })).result;
  const value = { work: "CP-0001", step: "tests", attempt: assignment.assignment.attempt, assignment_digest: assignment.digest,
    outputs: [], proposed_events: [{ type: "evidence.recorded", data: { kind: "careful-result-void" } }] };
  await assert.rejects(send(repo, "writer", value), (error: { code?: string }) => error.code === "TN-WORK-AUTHORITY");
});

test("CP73-VOID: writer and builder voids cannot bind later roles", async (t) => {
  for (const role of ["builder", "judge"] as const) {
    const { repo, event, result, commit, tree } = await roleFixture(t, role);
    const priorRole = role === "builder" ? "test-writer" : "builder";
    await event(eventId("20"), "evidence.recorded", { kind: "careful-result-void", role: priorRole, station: "define",
      step: priorRole === "builder" ? "work" : "tests", attempt: 2, assignment_digest: hash("old"),
      result_digest: hash("old"), replaces: eventId(role === "builder" ? "50" : "30"), reason: "unrecorded" });
    const value = result(role === "judge" ? { "x-judge": { judged_commit: commit, judged_tree: tree, verdict: "accept", findings: [] } } : {});
    const accepted = await send(repo, role, value);
    assert.equal(accepted.result.accepted, true);
    assert.deepEqual(accepted.result.events, []);
    assert.match(accepted.findings[0]?.message ?? "", role === "builder" ? /writer receipt/ : /builder receipt/);
  }
});
