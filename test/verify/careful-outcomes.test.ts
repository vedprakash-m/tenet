import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { policyDigestAt } from "../../dist/verify/policy-digest.js";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { subject } from "../../dist/kernel/subjects.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { recordAll } from "../../dist/verify/record.js";
import type { RecordsStore } from "../../dist/verify/records.js";
import { makeRequest } from "../../dist/verify/decisions.js";
import { deriveOutcome, pinnedPasses, projectOutcomes, readCareful, type Careful, type OutcomeCard } from "../../dist/verify/outcomes.js";
import type { Event } from "../../dist/types/generated.js";
import { classify, report } from "../../scripts/announcement-gate.mjs";
import { renderBoard } from "../../dist/views/board.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { emptyDeps } from "./build.ts";

const folder = "tenet/packets/CP-0001-greeting";
const testFile = "test/greeting.test.js";
const digest = (text: string) => "sha256:" + sha256(Buffer.from(text));
const definition = "## Acceptance\n- [AB-1] returns a greeting\n";
const judgeCard = "sha256:" + sha256(await readFile(new URL("../../kit/agents/judge.md", import.meta.url), "utf8"));
const at = (minute: number) => `2026-12-22T01:${String(minute).padStart(2, "0")}:00Z`;
const id = (n: number) => `01ARZ3NDEKTSV4RRFFQ69G5F${String(n).padStart(2, "0")}`;
const key = (n: number) => String(n).repeat(64);

type Change = {
  criteria?: Record<string, unknown>;
  writer?: Record<string, unknown>;
  builder?: Record<string, unknown>;
  judge?: Record<string, unknown>;
  pin?: Record<string, unknown>;
  answers?: Array<{ choice: "approve" | "stop" | "revise"; time: string | null; repository?: string | null; filed?: boolean }>;
  selfAccepted?: boolean;
  after?: Record<string, string>;
  second?: boolean;
  lane?: string;
  imported?: boolean;
  /** The target policy's level, and the strength every answer claims. */
  level?: string;
  strength?: string;
  /** Added to the definition; links are relative to the packet folder. */
  links?: string;
  /** Specification edits before the request was presented, and after it but before judgment. */
  before?: Record<string, string | Buffer>;
  afterShown?: Record<string, string>;
  shownCommit?: string;
  /** Keep the repository for a caller that records from it. */
  keep?: boolean;
  /** A role whose result was never recorded. */
  without?: "test-writer" | "builder" | "judge";
  voidRole?: "test-writer" | "builder" | "judge";
  recover?: boolean;
  observationRepository?: string | null;
};

const spec = (first: string, second: string) => `---
tenet:
  spec: 1
  doc: prd
  level: L1
  version: "0.1"
  owner: owner
sections:
  greeting:
    state: blessed
  other:
    state: draft
---
## Greeting

- R-1 ${first}

## Other

${second}
`;
const prd = "tenet/specs/prd.md";

/** A merged careful change and its shared records, as the contract describes them. */
async function careful(change: Change = {}) {
  const repo = await tmpRepo("careful-outcome");
  const commit = (message: string) => { repo.git(["add", "-A"]); repo.git(["commit", "-qm", message]); return repo.git(["rev-parse", "HEAD"]).trim(); };
  await repo.write("greet.js", "");
  await repo.write("tenet.yaml", ["standard: 0.1.0-alpha.0", `level: ${change.level ?? "observe"}`, "paths: {records: tenet}",
    "checks: {unit: {run: npm test, report: junit}}", "owners: [{id: owner, name: Owner, forge_accounts: [owner]}]", ""].join("\n"));
  await repo.write(prd, spec("Greet the reader.", "Notes."));
  const written = definition + (change.links ?? "");
  const base = commit("base");
  const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
    acceptance: [{ id: "AB-1", text: "returns a greeting", class: "behavior", methods: ["test"], pass_rule: "binary",
      test_ids: ["AB-1"] }], ...change.criteria });
  const testText = 'test("[AB-1] returns a greeting", () => {});\n';
  await repo.write(`${folder}/packet.yaml`, `id: CP-0001\ntitle: Greeting\ntype: feature\nlane: ${change.lane ?? "careful"}\nstage: build\nstatus: active\nhistory: []\n`);
  await repo.write(`${folder}/definition.md`, written);
  await repo.write(`${folder}/criteria.json`, criteria);
  await repo.write(testFile, testText);
  await repo.write("greet.js", "module.exports = () => 'hi';\n");
  if (change.second) await repo.write("tenet/packets/CP-0002-other/packet.yaml", "id: CP-0002\n");
  for (const [name, text] of Object.entries(change.before ?? {})) await repo.write(name, text);
  const shown = commit("definition");

  const binding = { definition_digest: digest(written), criteria_digest: digest(criteria) };
  const request = makeRequest({ repository: "fixture/project", work: "pr-1", target: "CP-0001",
    subject: { kind: "definition", digest: binding.definition_digest, base: `sha1:${base}` }, decision_kind: "approve",
    decision_name: "approve-definition", ...binding, question: "Approve?",
    choices: [{ id: "1", label: "stop" }, { id: "2", label: "revise" }, { id: "3", label: "approve" }],
    evaluation_id: "evaluation-1", policy_revision: `sha1:${base}`, allowed_actors: ["owner"] });
  const shared: Record<string, string> = {
    [`decisions/requests/${request.request_id.slice(7)}.json`]: JSON.stringify(request),
    "decisions/presentations/one.json": JSON.stringify({ request_id: request.request_id, repository: "fixture/project",
      work: "pr-1", evaluation_id: "evaluation-1", commit: change.shownCommit ?? shown }),
  };
  for (const [index, answer] of (change.answers ?? [{ choice: "approve" as const, time: at(1) }]).entries()) {
    const decision = { request_id: request.request_id, name: "approve-definition", target: "CP-0001",
      subject: { digest: binding.definition_digest }, "x-criteria-digest": binding.criteria_digest,
      evaluation_id: "evaluation-1", actor: "owner",
      proof: { strength: change.strength ?? "forge-verified", ...(change.selfAccepted ? { self_accepted: true } : {}) },
      ...(answer.choice === "approve" ? { kind: "approve" } : { kind: "choose", choice_id: answer.choice === "stop" ? "1" : "2" }) };
    if (answer.filed !== false) shared[`decisions/${key(index + 1)}.json`] = JSON.stringify(decision);
    const repository = answer.repository !== undefined ? answer.repository
      : change.observationRepository !== undefined ? change.observationRepository : "fixture/project";
    shared[`observations/pr-1/${key(index + 1)}.json`] = JSON.stringify({ data: { candidate: decision,
      ...(repository === null ? {} : { repository }), observation: answer.time === null ? {} : { created_at: answer.time } } });
  }

  const approval = { request_id: request.request_id, decision_key: key(1) };
  const outputs = [{ path: testFile, digest: digest(testText) }];
  const pinId = "f".repeat(64);
  const unsigned = { id: pinId, work: "CP-0001", assignment_digest: digest("test-writer assignment"), attempt: 1,
    definition_approval: request.request_id, definition_digest: binding.definition_digest,
    baseline: { subject: await subject(base, { records_dir: "tenet" }, { cwd: repo.path }), result: "fail", failure_id: "AB-1" },
    cases: ["AB-1"], tests: outputs, ...change.pin };
  const pin = { ...unsigned, digest: "sha256:" + sha256(jcs(unsigned)) };
  await repo.write(`${folder}/pins/${pinId}.json`, JSON.stringify(pin));
  const events: Event[] = [];
  const add = async (n: number, data: Record<string, unknown>) => {
    const event = { id: id(n), prev: events.length ? [events.at(-1)!.id] : [], type: "evidence.recorded",
      work: "CP-0001", time: at(n + 1), by: "tenet", data } as Event;
    events.push(event);
    await repo.write(`${folder}/events/${event.id}.json`, JSON.stringify(event));
    return event.id;
  };
  const created = { id: id(0), prev: [], type: "work.created", work: "CP-0001", time: at(0), by: "owner",
    data: { station: "intake", lane: "careful", title: "Greeting",
      ...(change.imported ? { "x-legacy-packet": { id: "old" } } : {}) } } as Event;
  events.push(created);
  await repo.write(`${folder}/events/${created.id}.json`, JSON.stringify(created));
  const role = (name: string) => ({ kind: "careful-result", role: name, station: name === "judge" ? "build" : "define",
    step: name, attempt: 1, assignment_digest: digest(`${name} assignment`), card_digest: digest(`${name} card`),
    actor: "agent", result_digest: digest(`${name} result`), approval_ref: approval, ...binding });
  const record = async (name: NonNullable<Change["without"]>, n: number, data: Record<string, unknown>) =>
    change.without === name ? "" : await add(n, data);
  const voided = async (name: NonNullable<Change["voidRole"]>, n: number, previous: string) => {
    if (change.voidRole !== name || !previous) return;
    await add(n, { kind: "careful-result-void", role: name, station: "define", step: name, attempt: 2,
      assignment_digest: digest(`${name} new assignment`), result_digest: digest(`${name} new result`),
      replaces: previous, reason: "no shared approval reference is recorded" });
  };
  let writer = await record("test-writer", 1, { ...role("test-writer"), cases: ["AB-1"], outputs, ...change.writer });
  await voided("test-writer", 10, writer);
  if (change.voidRole === "test-writer" && change.recover) writer = await add(11, { ...role("test-writer"), cases: ["AB-1"], outputs,
    ...change.writer, attempt: 3 });
  const pinEvent = await add(2, { kind: "pin", pin: pinId, digest: pin.digest });
  const pinned = { pin_event: pinEvent, pin_id: pinId, pin_digest: pin.digest, writer_result_event: writer };
  let builder = await record("builder", 3, { ...role("builder"), ...pinned,
    outputs: [{ path: "greet.js", digest: digest("module.exports = () => 'hi';\n") }], ...change.builder });
  await voided("builder", 12, builder);
  if (change.voidRole === "builder" && change.recover) builder = await add(13, { ...role("builder"), ...pinned,
    outputs: [{ path: "greet.js", digest: digest("module.exports = () => 'hi';\n") }], ...change.builder, attempt: 3 });
  for (const [name, text] of Object.entries(change.afterShown ?? {})) await repo.write(name, text);
  const judged = commit("build");
  const judge = await record("judge", 4, { ...role("judge"), card_digest: judgeCard, ...pinned, builder_result_event: builder, judged_commit: judged,
    judged_tree: repo.git(["rev-parse", `${judged}^{tree}`]).trim(), verdict: "accept", findings: [],
    findings_digest: "sha256:" + sha256(jcs([])), blocking_count: 0, ...change.judge });
  await voided("judge", 14, judge);
  for (const [name, text] of Object.entries(change.after ?? {})) await repo.write(name, text);
  const merge = commit("judge receipt");
  const read = await readCareful({ cwd: repo.path, merge, mergedAt: at(30), head: merge, base, pr: 1,
    repository: "fixture/project", records: "tenet", prefix: "R", owners: [{ id: "owner" }], shared, judgeCards: [judgeCard] });
  if (!change.keep) await repo.cleanup();
  return { read, merge, base, shared, repo, criteriaDigest: binding.criteria_digest };
}

// A record the event schema refuses makes the whole packet history unreadable.
const reasons = async (change: Change) => {
  const read = (await careful(change)).read as Careful & { ineligible?: string };
  return read.reasons ?? [read.ineligible!];
};

function outcome(read: Careful, merge: string, criteriaDigest: string) {
  const card = { evaluation_id: "evaluation-2", tested: { commit: merge }, acceptance_digest: criteriaDigest.slice(7),
    items: [{ id: "AB-1", result: "passed", coverage: "confirmed" }],
    tests: { report: "ok", total: 1, failed: 0, failing: [] }, weakening: { found: false, not_checked: [] },
    protected: [], workflow_changed: false, rules: [] } satisfies OutcomeCard;
  return deriveOutcome({ card, run: { head: merge, branch: "main", default_branch: "main", conclusion: "success" },
    pull: { number: 1, title: "Greeting", createdAt: at(0), mergedAt: at(30), mergeCommit: merge, lastEditedAt: "unknown" },
    acceptance: { items: [], problems: [], digest: criteriaDigest } as never, touchesPacket: true, careful: read,
    unavailable: false, checkFailedAfterPass: false, ruleModes: {}, level: "observe", existingEvents: [],
    now: new Date(at(40)) });
}

test("a careful change with every record gets one unsigned integrated row with its labels", async () => {
  const { read, merge, criteriaDigest } = await careful({ selfAccepted: true });
  const found = read as Careful;
  assert.deepEqual(found.reasons, []);
  const report = { cases: [{ full_name: "[AB-1] returns a greeting", status: "pass", attempts: [] }] };
  const declared = { acceptance: { "AB-1": [{ name: "returns a greeting", file: testFile, authorship: "written-here" }] } };
  const matched = pinnedPasses(found, report as never, declared as never);
  assert.deepEqual(matched, { passed: ["AB-1"], failed: [] });
  assert.deepEqual(pinnedPasses(found, report as never,
    { acceptance: { "AB-1": [{ name: "returns a greeting", file: "other.test.js" }] } } as never).failed, ["AB-1"]);
  found.data.passed_cases = matched.passed;
  const change = outcome(found, merge, criteriaDigest)!;
  const closed = change.events.at(-1)!;
  assert.equal(closed.data!.endpoint, "integrated");
  assert.equal(closed.data!.signed, false);
  const x = closed.data!["x-careful"] as Record<string, unknown>;
  assert.deepEqual(Object.keys(x).sort(), ["approval_ref", "baseline_source", "builder_result_event", "criteria_digest",
    "definition_digest", "judge_result_event", "packet", "passed_cases", "pin_digest", "pin_event", "pin_id",
    "self_accepted", "shared_roles", "writer_result_event"]);
  const [row] = projectOutcomes(new Map([["pr-1", change.events]]));
  assert.equal(row!.lane, "careful");
  assert.equal(row!.packet, "CP-0001");
  assert.equal(row!.self_accepted, true);
  assert.deepEqual(row!.shared_roles, [{ actor: "agent", roles: ["builder", "judge", "test-writer"] }]);
  assert.equal(row!.baseline_source, "recorded-local");
  assert.equal(classify(1, [], row).status, "verified");
});

test("CP73-VOID: a newer void hides each role's older result and recovery replaces the void", async () => {
  for (const role of ["test-writer", "builder", "judge"] as const) {
    const found = (await careful({ voidRole: role })).read as Careful;
    assert.ok(found.reasons?.includes("careful-result-unproven"), `${role}: ${JSON.stringify(found)}`);
    assert.equal(found.data[role === "test-writer" ? "writer_result_event" : role === "builder" ? "builder_result_event" : "judge_result_event"], undefined);
  }
  for (const role of ["test-writer", "builder"] as const) {
    const found = (await careful({ voidRole: role, recover: true })).read as Careful;
    assert.ok(!found.reasons?.includes("careful-result-unproven"), `${role}: ${JSON.stringify(found)}`);
    assert.ok(found.data[role === "test-writer" ? "writer_result_event" : "builder_result_event"]);
  }
});

test("CP73-VOID: approval observations must belong to the repository and output digests use raw bytes", async () => {
  assert.ok((await reasons({ observationRepository: "other/project" })).includes("definition-approval-unproven"));
  const bytes = Buffer.from([0xff, 0x00, 0x80]);
  const found = await careful({ before: { "binary.bin": bytes }, builder: {
    outputs: [{ path: "binary.bin", digest: "sha256:" + sha256(bytes) }],
  } });
  assert.deepEqual((found.read as Careful).reasons, []);
});

test("CP73-VOID-2: filed revise with foreign or missing observation repository remains unproven", async () => {
  for (const repository of ["other/project", null]) {
    const found = await reasons({ answers: [{ choice: "approve", time: at(1) },
      { choice: "revise", time: at(2), repository }] });
    assert.ok(found.includes("definition-approval-unproven"), `${repository}: ${JSON.stringify(found)}`);
  }
  const foreign = await reasons({ answers: [{ choice: "approve", time: at(1) },
    { choice: "revise", time: at(2), repository: "other/project", filed: false }] });
  assert.ok(!foreign.includes("definition-approval-unproven"), JSON.stringify(foreign));
});

test("each broken record fails its own claim", async () => {
  const wrong = "sha256:" + "0".repeat(64);
  for (const [name, change, expected] of [
    ["no approval by the merge", { answers: [{ choice: "approve", time: at(45) }] }, "definition-approval-unproven"],
    ["a stop before the merge", { answers: [{ choice: "approve", time: at(1) }, { choice: "stop", time: at(2) }] }, "definition-approval-unproven"],
    ["an untimed answer beside another", { answers: [{ choice: "approve", time: at(1) }, { choice: "approve", time: null }] }, "definition-approval-unproven"],
    ["outputs as text", { writer: { outputs: ["test/greeting.test.js@sha256:" + "1".repeat(64)] } }, "careful-packet-history-invalid"],
    ["a builder output without a digest", { builder: { outputs: [{ path: "greet.js" }] } }, "careful-packet-history-invalid"],
    ["no builder result", { without: "builder" }, "careful-result-unproven"],
    ["a subset pin", { pin: { cases: [] } }, "current-pin-invalid"],
    ["a pin for another assignment", { pin: { assignment_digest: wrong } }, "current-pin-invalid"],
    ["an inconclusive baseline", { pin: { baseline: { result: "inconclusive" } } }, "baseline-not-failed"],
    ["a reused card", { builder: { card_digest: digest("test-writer card") } }, "careful-role-binding-invalid"],
    ["a writable judge card", { judge: { card_digest: digest("other card") } }, "judge-card-not-read-only"],
    ["a rejecting judge", { judge: { verdict: "reject" } }, "judge-not-accepted"],
    ["altered findings", { judge: { findings: [{ code: "x", message: "y", blocking: false }] } }, "judge-not-accepted"],
    ["an unreadable judged tree", { judge: { judged_commit: "a".repeat(40) } }, "judged-tree-unavailable"],
    ["a change after judgment", { after: { "greet.js": "module.exports = 1;\n" } }, "judged-tree-changed"],
    ["another file beside the receipt", { after: { "extra.txt": "x" } }, "judged-tree-changed"],
  ] as const) {
    assert.ok((await reasons(change as Change)).includes(expected), `${name}: ${JSON.stringify(await reasons(change as Change))}`);
  }
});

test("referenced sections must stay as the Owner was shown them", async () => {
  const implemented = { criteria: { implements: ["R-1"] } };
  const link = (to: string) => ({ links: `See [the spec](../../specs/prd.md${to}).\n` });
  const edited = { [prd]: spec("Greet everyone.", "Notes.") };
  const note = { [prd]: spec("Greet the reader.", "Changed notes.") };
  for (const [name, change, holds] of [
    ["unchanged", implemented, true],
    ["edited before the presentation", { ...implemented, before: edited }, true],
    ["edited after the presentation", { ...implemented, afterShown: edited }, false],
    ["an unreferenced section edited after", { ...implemented, afterShown: note }, true],
    ["a linked section edited after", { ...implemented, ...link("#other"), afterShown: note }, false],
    ["a whole linked document", { ...link(""), afterShown: note }, false],
    ["an unreadable presentation commit", { ...implemented, shownCommit: "a".repeat(40) }, false],
    ["an ID that does not resolve", { criteria: { implements: ["R-9"] } }, false],
    ["an anchor that does not resolve", link("#missing"), false],
    ["a link that does not resolve", { links: "[gone](../../specs/gone.md)\n" }, false],
  ] as const) {
    const found = await reasons(change as Change);
    assert.equal(!found.includes("definition-approval-unproven"), holds, `${name}: ${JSON.stringify(found)}`);
  }
});

test("a change without one careful packet writes nothing for it, and a failed claim is not integrated", async () => {
  for (const change of [{ second: true }, { lane: "deep" }, { imported: true }]) {
    assert.deepEqual((await careful(change)).read, { ineligible: "careful-packet-ineligible" });
  }
  const { read, merge, criteriaDigest } = await careful({ judge: { verdict: "reject" } });
  const closed = outcome(read as Careful, merge, criteriaDigest)!.events.at(-1)!;
  assert.equal(closed.data!.endpoint, "implemented-unverified");
});

async function recorded(t: TestContext, change: Change) {
  const { merge, base, shared, repo, criteriaDigest } = await careful({ ...change, keep: true });
  t.after(repo.cleanup);
  let files: Record<string, string> = {};
  const split = (filed: boolean) => Object.fromEntries(Object.entries(shared)
    .filter(([name]) => /^decisions\/[a-f0-9]{64}\.json$/.test(name) === filed));
  const records: RecordsStore = {
    async read() { return { tip: "tip", files }; },
    async write(_previous, written) { files = { ...files, ...written }; return true; },
    // As the real reader does: the filed answers come only from their own call.
    async readDecisions() { return { tip: "tip", files: split(false) }; },
    async readFiledDecisions() { return { tip: "tip", files: split(true) }; },
  };
  const repository = "fixture/project";
  const run = { id: "1", attempt: 1, workflow: "Tenet tests", repository, head: merge, branch: "main",
    default_branch: "main", event: "push", conclusion: "success", startedAt: at(31) };
  const report = Buffer.from('<testsuite><testcase name="[AB-1] returns a greeting"/></testsuite>');
  const bundle = decodeBundle(new Map([["bundle.json", Buffer.from(JSON.stringify({
    schema_version: 1, "x-repository": repository,
    run: { id: "1", attempt: 1, job: "verify", index: 0, workflow: run.workflow },
    tested: { commit: merge, head: merge, base, kind: "head" },
    checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "report.xml",
      report_sha256: sha256(report), inputs: [] }],
  }))], ["report.xml", report]]));
  const pull = { number: 1, title: "Greeting", body: "", createdAt: at(0), updatedAt: at(30), mergedAt: at(30),
    mergeCommit: merge, head: merge, base, author: "owner", lastEditedAt: null };
  const results = await recordAll({ kind: "workflow_run", repository, run, base, policyBase: base }, {
    ...emptyDeps, verifyLock: async () => {},
    specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
  }, {
    cwd: repo.path, now: () => new Date(at(40)), version: "0.4.0", records, render: () => "", publishCheck: false,
    waitForRetry: async () => {}, checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    forge: {
      async findPullRequests() { return [pull]; },
      async getPullRequest() { return pull; },
      async latestRun() { return run; },
      async downloadBundles() { return { total: 1, missing: 0, bundles: [bundle] }; },
      async upsertCheckRun() { assert.fail("default branch run attempted to publish a check"); },
    },
  } as never);
  const card = results[0]!.card;
  assert.equal(card.acceptance_digest, criteriaDigest.slice(7));
  return { card, row: JSON.parse(files["board/board.json"] ?? "null")?.work_outcomes?.[0] };
}

test("the recorder closes a merged careful pull request from its records", async (t) => {
  const { card, row } = await recorded(t, {});
  assert.deepEqual(row?.claims, { all_satisfied: true, unsatisfied: [] }, JSON.stringify([card.why, row]));
  assert.equal(row.lane, "careful");
  assert.equal(row.signed, false);
  assert.equal(row.packet, "CP-0001");
});

test("the recorder does not verify a careful pull request with a role result missing", async (t) => {
  const { row } = await recorded(t, { without: "builder" });
  assert.equal(row?.endpoint, "implemented-unverified");
  assert.ok(row.claims.unsatisfied.includes("careful-result-unproven"), JSON.stringify(row.claims));
});

test("the board text and the announcement gate show every label of a careful row", async (t) => {
  const { row, merge } = await recorded(t, { selfAccepted: true });
  const labels = ["unsigned", "self-accepted", "shared roles: agent (builder, judge, test-writer)",
    "baseline recorded locally. CI did not rerun it"];
  const board = { schema_version: 1, as_of: at(50), read: { main: merge, branches: [], records: null }, specs: [],
    pending_blessings: [], spec_debt: [], work_outcomes: [row] };
  const text = renderBoard(board as never).markdown;
  for (const label of labels) assert.ok(text.replaceAll("\\", "").includes(label), label);

  const repo = await tmpRepo("careful-gate");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "base"]);
  repo.git(["commit", "--allow-empty", "-qm", "Greeting (#1)"]);
  const history = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("board/board.json", JSON.stringify({ ...board,
    work_outcomes: [{ ...row, tested_commit: history }] }));
  repo.git(["add", "board"]);
  repo.git(["commit", "-qm", "records"]);
  repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
  const gate = report(repo.path, history, "refs/tenet/records", at(55), null);
  assert.deepEqual(gate.counts, { verified: 1, unsigned: 1, missing: 0, out_of_scope: 0 });
  assert.deepEqual(gate.rows[0]!.labels, labels);
});

test("a delegated definition approval counts for a careful outcome only with its valid grant", async () => {
  const { repo, merge, base, shared } = await careful({ keep: true });
  const names = Object.keys(shared);
  const requestName = names.find((name) => name.startsWith("decisions/requests/"))!;
  const request = JSON.parse(shared[requestName]!) as { request_id: string; policy_revision: string };
  const id = "sha256:" + "1".repeat(64);
  const delegated = { ...JSON.parse(shared[`decisions/${key(1)}.json`]!), actor: "deputy", "x-delegation": id,
    "x-delegation-authorship": true };
  delegated.proof = { ...delegated.proof, policy_revision: request.policy_revision };
  const observation = JSON.parse(shared[`observations/pr-1/${key(1)}.json`]!);
  observation.data.candidate = delegated;
  const answered = { ...shared, [`decisions/${key(1)}.json`]: JSON.stringify(delegated),
    [`observations/pr-1/${key(1)}.json`]: JSON.stringify(observation) };
  const grant = { schema_version: 1, kind: "delegation-grant", repository: "fixture/project", pr: 1, source_id: "1",
    policy_digest: await policyDigestAt(repo.path, base),
    content_digest: "sha256:" + "a".repeat(64), id, issued_at: at(0), giver_accounts: ["owner"],
    decision: { id, kind: "delegate", name: "delegate", target: "approve-definition", actor: "owner",
      subject: { kind: "change", digest: request.policy_revision }, scope: { to: "deputy", work: ["pr-1"] },
      expiry: at(59), proof: { strength: "forge-verified", via: "reply", policy_revision: request.policy_revision } } };
  let asked = 0;
  const facts = { author: "someone", bots: [{ forge_accounts: ["robot"] }],
    committers: async (): Promise<string[] | undefined> => { asked += 1; return ["someone"]; } };
  const read = async (files: Record<string, string>, extra: Record<string, unknown> = {}) => (await readCareful({ cwd: repo.path, merge, mergedAt: at(30),
    head: merge, base, pr: 1, repository: "fixture/project", records: "tenet", prefix: "R",
    owners: [{ id: "owner", forge_accounts: ["owner"] }, { id: "deputy", forge_accounts: ["deputy"] }], shared: files,
    judgeCards: [judgeCard], ...facts, ...extra }) as Careful).reasons;
  const withGrant = { ...answered, [`decisions/delegations/${"a".repeat(64)}.json`]: JSON.stringify(grant) };
  assert.deepEqual(await read(withGrant), []);
  assert.ok((await read(answered)).includes("definition-approval-unproven"));
  const stale = { ...withGrant, [`decisions/delegations/${"a".repeat(64)}.json`]:
    JSON.stringify({ ...grant, policy_digest: "sha256:" + "0".repeat(64) }) };
  assert.ok((await read(stale)).includes("definition-approval-unproven"), "tenet.yaml has changed since the grant");
  const refused: Array<[string, Record<string, unknown>]> = [
    ["the giver is the author", { author: "owner" }],
    ["the receiver is the author", { author: "deputy" }],
    ["the giver committed", { committers: async () => ["owner"] }],
    ["the receiver is a bot", { bots: [{ forge_accounts: ["deputy"] }] }],
    ["the giver is no longer an owner", { owners: [{ id: "deputy", forge_accounts: ["deputy"] }] }],
    ["the author is unknown", { author: undefined }],
    ["the committers are unknown", { committers: async () => undefined }],
    ["the committers cannot be asked", { committers: undefined }],
  ];
  for (const [why, extra] of refused) {
    assert.ok((await read(withGrant, extra)).includes("definition-approval-unproven"), why);
  }
  asked = 0;
  await read(shared);
  assert.equal(asked, 0, "the committers were asked for with no delegated answer");
  await repo.cleanup();
});

test("the recorder checks a stored key claim at the level the policy asks for", async (t) => {
  const control = await recorded(t, { strength: "person-present" });
  assert.deepEqual(control.row?.claims?.unsatisfied, [], JSON.stringify(control.row));
  const { row } = await recorded(t, { strength: "person-present", level: "assure" });
  assert.ok(row?.claims?.unsatisfied.includes("definition-approval-unproven"), JSON.stringify(row));
});
