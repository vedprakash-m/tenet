import assert from "node:assert/strict";
import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { applyPromiseDecision, keepPromiseObservation, mergedPromiseObservations, projectStoredPromise, promiseDecisionEvidence } from "../../dist/verify/promise-records.js";
import { workClose } from "../../dist/work/operations.js";
import { GitRecords, keepRecord, readProofRecord } from "../../dist/verify/records.js";
import { workAssign, workResult } from "../../dist/work/assignments.js";
import { continuingPromiseImpact } from "../../dist/verify/continuing-promises.js";
import { record } from "../../dist/verify/record.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { sha256 } from "../../dist/core/hash.js";
import { parseAcceptance } from "../../dist/reports/index.js";
import { emptyDeps } from "./build.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const at = "2026-12-24T01:00:00Z";

test("[AB-1] recorder is not a verifier and old recorder observations cannot defeat a promise", async (t) => {
  const origin = await tmpRepo("b5-actor-origin");
  const repo = await tmpRepo("b5-actor");
  t.after(origin.cleanup);
  t.after(repo.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  const store = new GitRecords(repo.path);
  const observation = { id: "old", promiseId: "promise", kind: "failure" as const, source: "audit:1", observedAt: at };
  await assert.rejects(keepPromiseObservation(store, "CP-1234", observation, "tenet-recorder"),
    (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  const path = `promises/CP-1234/observations/${sha256(JSON.stringify(["CP-1234", observation.id]))}.json`;
  assert.equal(await store.write({ tip: null, files: {} }, { [path]: JSON.stringify({ ...observation, actor: "tenet-recorder",
    repository: "fixture/checkout", policy_revision: "sha1:" + "a".repeat(40), filed_by: "Recorder" }) + "\n" }, "old"), true);
  await assert.rejects(projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at,
    { repository: "fixture/checkout", policyRevision: "sha1:" + "a".repeat(40) }),
    (error: unknown) => (error as { code?: string }).code === "TN-SCHEMA");
});

test("[AB-2] owner IDs and forge accounts identify the same owner for promise decisions", () => {
  const promise = { id: "promise", owner: "owner-id", proving_cases: ["AB-1"], promoted_at: "2026-12-24T00:00:00Z" };
  const owners = [{ id: "owner-id", name: "Owner", forge_accounts: ["owner-login"] }];
  assert.equal(applyPromiseDecision(promise, { name: "retire-promise", kind: "approve", actor: "owner-login",
    at, proof: { strength: "forge-verified" }, owners }).state, "retired");
  assert.throws(() => applyPromiseDecision(promise, { name: "retire-promise", kind: "approve", actor: "other",
    at, proof: { strength: "forge-verified" }, owners }), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
});

test("[AB-3] verifier work results admit promise observations and builder results cannot", async (t) => {
  const repo = await tmpRepo("b5-verifier-result");
  const origin = await tmpRepo("b5-verifier-origin");
  t.after(repo.cleanup);
  t.after(origin.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  const loop = path.join(repo.path, "kit", "loops", "build.yaml");
  await writeFile(loop, (await readFile(loop, "utf8")) +
    "  - {id: verify, kind: agent, card: verifier, inputs: [], outputs: [result], tools: read-only}\n");
  await repo.write("tenet.yaml", "standard: 0.1.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\n");
  await repo.write("tenet/packets/CP-1234-test/packet.yaml",
    "id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: build\nstatus: active\nhistory: []\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  const store = new GitRecords(repo.path);
  const context = { repository: "fixture/checkout", policyRevision: "sha1:" + "a".repeat(40) };
  const data = { kind: "x-promise-observation", "x-id": "observation-1", "x-promise": "promise",
    "x-kind": "failure", "x-source": "audit:1", "x-observed-at": at };
  const proof = `proof/pr-1/${"a".repeat(16)}/7-1.json`;
  const evidence = { kind: "promise-evidence", promise: "promise", case: "AB-1", result: "pass", "x-recorder-proof": proof };
  const submit = async (step: string, proposed = [data]) => {
    const assignment = (await workAssign("CP-1234", { step }, { cwd: repo.path, actor: step === "work" ? "Builder" : "Verifier" })).result;
    assert.equal(assignment.assignment.step, step);
    assert.equal(path.basename(assignment.path), `build-${step}-1.json`);
    assert.ok((await readdir(path.join(repo.path, ".tenet/runs/CP-1234/assignments"))).includes(path.basename(assignment.path)));
    await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-1234", step, attempt: assignment.assignment.attempt,
      assignment_digest: assignment.digest, outputs: [], proposed_events: proposed.map((item) => ({ type: "evidence.recorded", data: item })) }));
    return workResult("CP-1234", ".tenet/result.json", { cwd: repo.path, actor: step === "work" ? "Builder" : "Verifier",
      promiseStore: store, promiseContext: context });
  };
  await assert.rejects(submit("work"), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  await assert.rejects(submit("work", [evidence]), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  const admitted = await submit("verify", [data, evidence]);
  assert.equal(admitted.result.accepted, true);
  const evidencePath = path.join(repo.path, "tenet/packets/CP-1234-test/events", admitted.result.events[1] + ".json");
  const evidenceEvent = JSON.parse(await readFile(evidencePath, "utf8"));
  assert.equal(evidenceEvent.by, "verifier");
  assert.equal(evidenceEvent.data["x-verifier"], true);
  assert.equal(evidenceEvent.data["x-actor"], "Verifier");
  const global = await store.read(["promises/CP-1234/observations/"]);
  const value = Object.values(global.files).map((raw) => JSON.parse(raw))[0];
  assert.equal(value?.actor, "verifier");
  assert.equal(value?.source, "audit:1");
  assert.equal(value?.filed_by, "Verifier");
});

test("[AB-4] a null area list is unknown rather than unaffected", () => {
  assert.equal(continuingPromiseImpact({ area: { name: "src" } }, { areas: null } as never), "unknown");
});

test("[AB-5] real recorder imports admitted observations only from the merged commit and keeps them once", async (t) => {
  const repo = await tmpRepo("b5-merged-observation");
  const origin = await tmpRepo("b5-merged-origin");
  t.after(repo.cleanup);
  t.after(origin.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["branch", "-m", "main"]);
  repo.git(["remote", "add", "origin", origin.path]);
  await repo.write("tenet.yaml", "standard: 0.1.1\nlevel: observe\npaths: {records: tenet}\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-qb", "change"]);
  await repo.write("src/fixture.ts", "export const value = 1;\n");
  const first = "01JDF000000000000000000011";
  const second = "01JDF000000000000000000012";
  const third = "01JDF000000000000000000013";
  const old = "01JDF000000000000000000014";
  const observation = (id: string, by = "verifier", marker = true) => ({
    id, prev: [], type: "evidence.recorded", work: "CP-1234", by, time: at,
    data: { kind: "x-promise-observation", "x-promise": "promise", "x-kind": "failure",
      "x-source": "audit:" + id, "x-observed-at": at, "x-actor": "Verifier", ...(marker ? { "x-verifier": true } : {}) },
  });
  const folder = "tenet/packets/CP-1234-test/events/";
  await repo.write(folder + old + ".json", JSON.stringify(observation(old)));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "old observation"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-q", "main"]);
  const premerge = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["merge", "--no-ff", "-qm", "merge old event", "change"]);
  const priorMerge = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-qb", "next-change"]);
  await repo.write(folder + first + ".json", JSON.stringify(observation(first)));
  await repo.write(folder + second + ".json", JSON.stringify(observation(second, "builder")));
  await repo.write(folder + third + ".json", JSON.stringify(observation(third, "verifier", false)));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "new observations"]);
  const nextHead = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "-q", "main"]);
  repo.git(["merge", "--no-ff", "-qm", "merge new events", "next-change"]);
  const merge = repo.git(["rev-parse", "HEAD"]).trim();
  assert.notEqual(priorMerge, merge);
  const store = new GitRecords(repo.path);
  const run = { id: "42", attempt: 1, workflow: "Tenet tests", head: merge, repository: "fixture/checkout",
    startedAt: at, event: "push", branch: "main", default_branch: "main", conclusion: "success" };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const bundle = decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": "fixture/checkout", run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: merge, head: merge, base: priorMerge, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 2, report: "report.xml",
        report_sha256: sha256(xml), inputs: [] }],
    }))],
    ["report.xml", xml],
  ]));
  const pr = { number: 1, title: "Merged change", head: nextHead, base: priorMerge, body: "## Acceptance\n- [AB-1] passes",
    createdAt: at, mergedAt: at, mergeCommit: merge, lastEditedAt: null };
  const policy = { level: "observe", specs: { id_prefix: "C" }, paths: { records: "tenet" }, checks: { unit: { report: "junit" } } };
  const options = { cwd: repo.path, now: () => new Date(at), version: "0.4.5", render: () => "card", publishCheck: false,
    policyBlob: async () => base, checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    records: store, forge: { getPullRequest: async () => pr, downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle] }) } };
  const deps = { ...emptyDeps, policy: async () => policy, verifyLock: async () => {},
    specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }) };
  const event = { kind: "workflow_run" as const, repository: "fixture/checkout", run, pulls: [1], base: priorMerge };
  const result = await record(event, deps as never, options as never);
  assert.equal(result.wrote, true);
  assert.ok(result.card.why.some(({ text }) => text.includes("unadmitted promise observation") && text.includes(second)));
  assert.ok(result.card.why.some(({ text }) => text.includes("unadmitted promise observation") && text.includes(third)));
  const snapshot = await store.read(["promises/"]);
  assert.equal(Object.keys(snapshot.files).length, 1, "only the new verifier event is admitted");
  const value = JSON.parse(Object.values(snapshot.files)[0] ?? "");
  assert.equal(value.id, first);
  assert.equal(value.actor, "verifier");
  assert.equal(value.repository, "fixture/checkout");
  assert.equal(value.policy_revision, "sha1:" + priorMerge);
  assert.equal(value.filed_by, "Verifier");
  assert.equal(value.source, "audit:" + first);
  const tip = snapshot.tip;
  assert.equal((await record(event, deps as never, options as never)).wrote, true);
  assert.equal((await store.read(["promises/"])).tip, tip);
  assert.equal(head, repo.git(["rev-parse", "main~1^2"]).trim());
  assert.equal(premerge, base);
});

test("[AB-6] stored observations bind repository, active policy and provenance and reject wrong paths", async (t) => {
  const origin = await tmpRepo("b5-bound-origin");
  const repo = await tmpRepo("b5-bound");
  t.after(origin.cleanup);
  t.after(repo.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  const store = new GitRecords(repo.path);
  const observation = { id: "bound", promiseId: "promise", kind: "failure" as const, source: "audit:1", observedAt: at };
  const context = { repository: "fixture/checkout", policyRevision: "sha1:" + "a".repeat(40), filedBy: "Verifier" };
  await assert.rejects(keepPromiseObservation(store, "CP-1234", observation, "verifier", {}),
    (error: unknown) => (error as { code?: string; message?: string }).code === "TN-SCHEMA" &&
      /repository|policy|actor/i.test((error as { message: string }).message));
  const kept = await keepPromiseObservation(store, "CP-1234", observation, "verifier", context);
  assert.equal((await projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at,
    context)).state, "defeated");
  assert.deepEqual((await projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at,
    { ...context, repository: "other/checkout" })).observations, []);
  const changedPolicy = { ...context, policyRevision: "sha1:" + "b".repeat(40) };
  assert.equal((await projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at,
    changedPolicy)).state, "defeated");
  assert.equal((await projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at,
    { repository: context.repository })).state, "defeated");
  const restored = "2026-12-24T02:00:00Z";
  await keepPromiseObservation(store, "CP-1234", { ...observation, id: "restore", kind: "restore", observedAt: restored },
    "verifier", changedPolicy);
  assert.equal((await projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, restored,
    changedPolicy)).state, "held");
  const filename = "promises/CP-1234/observations/" + "b".repeat(64) + ".json";
  const snapshot = await store.read([kept.path]);
  assert.equal(await store.write(snapshot, { [filename]: JSON.stringify({ ...observation, actor: "verifier",
    repository: context.repository, policy_revision: context.policyRevision, filed_by: context.filedBy }) + "\n" }, "wrong"), true);
  await assert.rejects(projectStoredPromise(store, "CP-1234", { id: "promise", promotedAt: "2026-12-24T00:00:00Z" }, at, context),
    (error: unknown) => (error as { code?: string; message?: string }).code === "TN-SCHEMA" &&
      /Invalid stored promise observation/.test((error as { message: string }).message));
});

test("[AB-10] conflicting promise records never discard proof or outcome and do not block other observations", async (t) => {
  const origin = await tmpRepo("b5-conflict-origin");
  const repo = await tmpRepo("b5-conflict");
  t.after(origin.cleanup);
  t.after(repo.cleanup);
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  repo.git(["remote", "add", "origin", origin.path]);
  const store = new GitRecords(repo.path);
  const context = { repository: "fixture/checkout", policyRevision: "sha1:" + "a".repeat(40), filedBy: "Verifier" };
  const observation = { id: "conflict", promiseId: "promise", kind: "failure" as const, source: "audit:1", observedAt: at };
  const prior = await keepPromiseObservation(store, "CP-1234", observation, "verifier", context);
  const expected = JSON.parse(await readFile("pkg/conformance/card/p01-clean-pass-success/expected.json", "utf8")).card;
  const acceptance = parseAcceptance("## Acceptance\n- [AB-1] passes");
  const head = "a".repeat(40);
  const evaluation = "a".repeat(16);
  const card = { ...expected, evaluation_id: evaluation, acceptance_digest: acceptance.digest,
    tested: { ...expected.tested, commit: head, head, base: head } };
  const now = new Date("2026-12-24T02:00:00Z");
  assert.equal(await keepRecord(store, {
    work: "pr-1", run: { id: "7", attempt: 1 }, startedAt: at, at: now.toISOString(), card,
    outcome: { run: { head, branch: "main", default_branch: "main", conclusion: "success" },
      pull: { number: 1, title: "Merged change", createdAt: "2026-12-23T23:00:00Z", mergedAt: at, mergeCommit: head, lastEditedAt: null },
      acceptance, touchesPacket: false, unavailable: false, checkFailedAfterPass: false, ruleModes: {}, level: "protect", now, signed: false },
    promiseObservations: [{ work: "CP-1234", observation: { ...observation, source: "audit:changed" }, ...context },
      { work: "CP-1234", observation: { ...observation, id: "other" }, ...context }],
  }, async () => {}), true);
  const proof = `proof/pr-1/${evaluation}/7-1.json`;
  const snapshot = await store.read([proof, prior.path, "works/", "board/board.json", "promises/"]);
  assert.equal(readProofRecord(proof, Buffer.from(snapshot.files[proof] ?? "")).kind, "proof");
  assert.ok(Object.values(snapshot.files).some((raw) => raw.includes("work.closed")));
  assert.equal(JSON.parse(snapshot.files[prior.path] ?? "").source, "audit:1");
  assert.ok(Object.values(snapshot.files).some((raw) => raw.includes('"id":"other"')));
});

test("[AB-7] owner decisions reject unconfigured and duplicate names and local proof at verify", () => {
  const promise = { id: "promise", owner: "unknown", proving_cases: ["AB-1"], promoted_at: "2026-12-24T00:00:00Z" };
  const base = { name: "retire-promise", kind: "approve", actor: "unknown", at, proof: { strength: "forge-verified" }, owners: [] };
  assert.throws(() => applyPromiseDecision(promise, base), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  const owners = [{ id: "one", name: "Alice" }, { id: "two", name: "Alice" }];
  assert.throws(() => applyPromiseDecision({ ...promise, owner: "Alice" }, { ...base, actor: "Alice", owners }),
    (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
  assert.throws(() => applyPromiseDecision({ ...promise, owner: "one" }, {
    ...base, actor: "one", owners: [owners[0]!], proof: { strength: "local" }, local: true, level: "verify",
  }), (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY");
});

test("[AB-8] replacement does not trust bare recorder or unverified local evidence", () => {
  const event = (by: string, result = "pass") => ({ id: "01JDF000000000000000000021", prev: [], type: "evidence.recorded",
    work: "CP-1234", time: at, by, data: { kind: "promise-evidence", promise: "promise", case: "AB-1", result } });
  assert.deepEqual(promiseDecisionEvidence([event("tenet-recorder")], "promise"), []);
  assert.deepEqual(promiseDecisionEvidence([event("builder")], "promise"), []);
  assert.deepEqual(promiseDecisionEvidence([event("verifier")], "promise"), []);
  assert.deepEqual(promiseDecisionEvidence([{ ...event("verifier"), data: { ...event("verifier").data, "x-verifier": true, "x-actor": "Verifier" } }], "promise"), []);
  const proof = `proof/pr-1/${"a".repeat(16)}/7-1.json`;
  assert.deepEqual(promiseDecisionEvidence([{ ...event("verifier"), data: { ...event("verifier").data,
    "x-verifier": true, "x-actor": "Verifier", "x-recorder-proof": proof } }], "promise"),
    [{ case: "AB-1", passed: true, at }]);
});

test("[AB-9] local close without recorder proof leaves continuing claims unpromoted", async (t) => {
  const repo = await tmpRepo("b5-local-unproved");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.1\nlevel: observe\npaths: {records: tenet}\n");
  const folder = "tenet/packets/CP-1234-test";
  await repo.write(`${folder}/packet.yaml`, "id: CP-1234\ntitle: Test work\ntype: feature\nlane: quick\nstage: verify\nstatus: active\nhistory: []\n");
  const claim = "01JDF000000000000000000031", gate = "01JDF000000000000000000032";
  await repo.write(`${folder}/events/${claim}.json`, JSON.stringify({ id: claim, prev: [], type: "claim.stated", work: "CP-1234",
    time: "2026-12-23T23:00:00Z", by: "Owner", data: { claim: { id: "keep-api", type: "preservation", selector: { paths: ["src/**"] },
      lifetime: "continuing", owner: "Owner", "x-proving-cases": ["AB-1"] } } }));
  await repo.write(`${folder}/events/${gate}.json`, JSON.stringify({ id: gate, prev: [claim], type: "gate", work: "CP-1234",
    time: "2026-12-23T23:30:00Z", by: "verification", data: { station: "verify", verdict: "advance" } }));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  const closed = await workClose("CP-1234", {}, { cwd: repo.path, now: () => new Date(at), actor: "Owner" });
  const event = JSON.parse(await readFile(path.join(repo.path, folder, "events", closed.result.events[0] + ".json"), "utf8"));
  assert.equal(event.data.endpoint, "checked");
  assert.equal(event.data["x-continuing-promises"], undefined);
});

test("[AB-11] one bad merged promise report does not drop its valid siblings, and it is reported", async (t) => {
  const repo = await tmpRepo("b5-merged-sibling");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "base"]);
  const write = async (id: string, extra: Record<string, unknown>) => repo.write(`tenet/packets/CP-1234-test/events/${id}.json`,
    JSON.stringify({ id, prev: [], type: "evidence.recorded", work: "CP-1234", by: "verifier", time: at,
      data: { kind: "x-promise-observation", "x-id": "o-" + id.slice(-1), "x-promise": "promise", "x-kind": "failure",
        "x-source": "audit:1", "x-observed-at": at, "x-actor": "Verifier", "x-verifier": true, ...extra } }));
  const bad = "01ARZ3NDEKTSV4RRFFQ69G5F01", good = "01ARZ3NDEKTSV4RRFFQ69G5F02";
  await write(bad, { "x-actor": "" });
  await write(good, {});
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "reports"]);
  const scanned = await mergedPromiseObservations({ cwd: repo.path, commit: repo.git(["rev-parse", "HEAD"]).trim(),
    records: "tenet" });
  assert.equal(scanned.admitted.length, 1);
  assert.ok(scanned.refused.some((reason) => reason.includes(bad)), JSON.stringify(scanned.refused));
});
