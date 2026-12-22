import assert from "node:assert/strict";
import { test } from "node:test";
import { validate } from "../../dist/core/schema.js";
import { parseAcceptance } from "../../dist/reports/index.js";
import type { Event, ProofCard } from "../../dist/types/generated.js";
import { GitHubForge } from "../../dist/verify/forge.js";
import { deriveOutcome, projectOutcomes, type OutcomeCard, type OutcomeInput, type OutcomePull } from "../../dist/verify/outcomes.js";
import { keepRecord, type RecordsStore } from "../../dist/verify/records.js";

const createdAt = "2026-12-22T01:00:00Z";
const mergedAt = "2026-12-22T02:00:00Z";
const editedAt = "2026-12-22T03:00:00Z";
const head = "a".repeat(40);
const base = "b".repeat(40);
const restPull = {
  number: 1, title: "Merged change", body: "REST description", created_at: createdAt,
  updated_at: editedAt, merged_at: mergedAt, merge_commit_sha: head, node_id: "PR_fixture",
  head: { sha: head }, base: { sha: base },
};

test("[AB-1] merged pull metadata binds description text to its edit time", async () => {
  for (const [lastEditedAt, totalCount, expected] of [
    [editedAt, 1, editedAt],
    [null, 0, null],
    [null, 1, "unknown"],
    [undefined, 0, "unknown"],
  ] as const) {
    const forge = new GitHubForge("fixture/project", async (method, resource, body) => {
      if (resource !== "/graphql") return { status: 200, data: [restPull] };
      assert.equal(method, "POST");
      assert.deepEqual(Reflect.get(body as object, "variables"), { id: restPull.node_id });
      return { status: 200, data: { data: { node: {
        id: restPull.node_id, body: "GraphQL description", lastEditedAt, userContentEdits: { totalCount },
      } } } };
    });
    const [pull] = await forge.findPullRequests(head);
    assert.equal(pull?.title, restPull.title);
    assert.equal(pull?.createdAt, createdAt);
    assert.equal(pull?.body, expected === "unknown" ? restPull.body : "GraphQL description");
    assert.equal(pull?.lastEditedAt, expected);
  }
});

test("[AB-1] forge errors leave the description edit time unknown", async () => {
  const forge = new GitHubForge("fixture/project", async (_method, resource) => {
    if (resource === "/graphql") throw new Error("forge unavailable");
    return { status: 200, data: [restPull] };
  });
  const [pull] = await forge.findPullRequests(head);
  assert.equal(pull?.updatedAt, editedAt);
  assert.equal(pull?.lastEditedAt, "unknown");
});

const evaluatedAt = new Date("2026-12-22T04:00:00.100Z");
const body = "## Acceptance\n- [AB-2] The fixture passes";
const acceptance = parseAcceptance(body);
const pull: OutcomePull = { number: 1, title: restPull.title, createdAt, mergedAt, mergeCommit: head, lastEditedAt: null };
const passing = {
  evaluation_id: "example", tested: { commit: head }, acceptance_digest: acceptance.digest,
  items: [{ id: "AB-2", result: "passed", coverage: "confirmed" }],
  tests: { report: "ok", total: 1, failed: 0, failing: [] }, weakening: { found: false, not_checked: [] },
  protected: [], workflow_changed: false, rules: [],
} satisfies OutcomeCard;
const greenRun = { head, branch: "main", default_branch: "main", conclusion: "success" };
const proofInput: OutcomeInput = {
  card: passing, run: greenRun, pull, acceptance, touchesPacket: false, unavailable: false,
  checkFailedAfterPass: false, level: "protect", existingEvents: [], now: evaluatedAt,
};

test("[AB-2] a green unchanged merge gets one integrated close, including an edit at the merge time", () => {
  const first = deriveOutcome(proofInput);
  assert.ok(first);
  assert.deepEqual(first, deriveOutcome(proofInput));
  const [created, closed] = first.events;
  assert.equal(created?.work, "pr-1");
  assert.equal(created?.time, createdAt);
  assert.equal(closed?.time, "2026-12-22T04:00:00Z");
  assert.deepEqual(closed?.prev, [created?.id]);
  assert.equal(closed?.data?.endpoint, "integrated");
  assert.equal(closed?.data?.signed, false);
  assert.equal(deriveOutcome({ ...proofInput, existingEvents: first.events }), null);
  const unchanged = deriveOutcome({ ...proofInput, pull: { ...pull, lastEditedAt: mergedAt } });
  assert.deepEqual(unchanged, first);
  const signed = deriveOutcome({ ...proofInput, level: "verify", card: { ...passing, signed: true } });
  assert.equal(signed?.events.at(-1)?.data?.signed, true);
  const lowTrust = deriveOutcome({ ...proofInput, level: "protect", card: { ...passing, signed: true } });
  assert.equal(lowTrust?.events.at(-1)?.data?.signed, false);
});

test("[AB-3] each failed quick condition is recorded with its own reason", () => {
  const cases: Array<[string[], Partial<OutcomeInput>]> = [
    [["no-acceptance"], { acceptance: parseAcceptance("") }],
    [["no-acceptance", "acceptance-malformed"], { acceptance: parseAcceptance("## Acceptance\n- missing ID") }],
    [["acceptance-malformed"], { acceptance: { ...acceptance, problems: parseAcceptance("## Acceptance\n- missing ID").problems } }],
    [["edited-after-merge"], { pull: { ...pull, lastEditedAt: editedAt } }],
    [["edit-time-unknown"], { pull: { ...pull, lastEditedAt: "unknown" } }],
    [["item-not-passed:AB-2"], { card: { ...passing, items: [] } }],
    [["item-not-passed:AB-2"], { card: { ...passing, items: [{ id: "AB-2", result: "failed", coverage: "confirmed" }] } }],
    [["coverage-not-confirmed:AB-2"], { card: { ...passing, items: [{ id: "AB-2", result: "passed", coverage: "not-confirmed" }] } }],
    [["item-not-passed:AB-2"], { card: { ...passing, acceptance_digest: "wrong" } }],
    [["tests-failed"], { card: { ...passing, tests: { ...passing.tests, failed: 1, failing: ["failed"] } } }],
    [["tests-failed"], { checkFailedAfterPass: true }],
    [["tests-weakened"], { card: { ...passing, weakening: { ...passing.weakening, found: true } } }],
    [["weakening-not-checked"], { card: { ...passing, weakening: { ...passing.weakening, not_checked: ["unknown"] } } }],
    [["protected-changed"], { card: { ...passing, protected: ["tenet.yaml"] } }],
    [["workflow-changed"], { card: { ...passing, workflow_changed: true } }],
    [["rule-refused:budget"], { card: { ...passing, rules: [{ rule: "budget", mode: "enforce", would_block: true }] } }],
  ];
  for (const [unsatisfied, override] of cases) {
    const close = deriveOutcome({ ...proofInput, ...override })?.events.at(-1);
    assert.deepEqual(close?.data?.claims, { all_satisfied: false, unsatisfied });
    assert.equal(close?.data?.endpoint, "implemented-unverified");
  }
  const advice = deriveOutcome({ ...proofInput, card: { ...passing, rules: [{ rule: "budget", mode: "advise", would_block: true }] } });
  assert.equal(advice?.events.at(-1)?.data?.endpoint, "integrated");
});

test("[AB-4] red, unreported, non-default, packet and unavailable evaluations append nothing", () => {
  for (const override of [
    { unavailable: true },
    { touchesPacket: true },
    { pull: { ...pull, mergeCommit: base } },
    { run: { ...greenRun, branch: "feature" } },
    { run: { head, branch: "main", default_branch: "main" } },
    { run: { ...greenRun, conclusion: "failure" } },
    { card: { ...passing, tests: { ...passing.tests, report: "missing" } } },
    { card: { ...passing, tests: { ...passing.tests, report: "malformed" } } },
    { card: { ...passing, tests: { ...passing.tests, total: 0 } } },
  ] satisfies Array<Partial<OutcomeInput>>) assert.equal(deriveOutcome({ ...proofInput, ...override }), null);
});

test("[AB-5] an existing creation is reused and the close names all open heads", () => {
  const created = deriveOutcome(proofInput)?.events[0];
  assert.ok(created);
  const heads = ["01KVD4A4G0T1K7Z6Z1FN5X7Y7Q", "01KVD4A4G0T1K7Z6Z1FN5X7Y7R"];
  const notes: Event[] = heads.map((id) => ({ id, prev: [created.id], work: created.work, type: "evidence.recorded" }));
  const open = deriveOutcome({ ...proofInput, existingEvents: [created, ...notes] });
  assert.equal(open?.events.length, 1);
  assert.deepEqual(open?.events[0]?.prev, heads);
  const note = { ...notes[0]!, prev: [] };
  const withoutCreation = deriveOutcome({ ...proofInput, existingEvents: [note] });
  assert.equal(withoutCreation?.events[0]?.type, "work.created");
  assert.deepEqual(withoutCreation?.events[1]?.prev, [note.id, withoutCreation?.events[0]?.id].sort());
});

test("[AB-6] the projection sorts work IDs and retains titles and unverified rows", () => {
  const a = deriveOutcome(proofInput);
  const b = deriveOutcome({ ...proofInput, pull: { ...pull, number: 2 }, acceptance: parseAcceptance("") });
  assert.ok(a && b);
  const outcomes = projectOutcomes(new Map([["pr-2", b.events], ["pr-1", a.events]]));
  assert.deepEqual(outcomes.map(({ work, endpoint }) => [work, endpoint]), [
    ["pr-1", "integrated"], ["pr-2", "implemented-unverified"],
  ]);
  assert.equal(outcomes[0]?.title, restPull.title);
  assert.equal(outcomes[0]?.created_at, createdAt);
  assert.equal(outcomes[0]?.verified_at, "2026-12-22T04:00:00Z");
  assert.deepEqual(outcomes[1]?.claims, { all_satisfied: false, unsatisfied: ["no-acceptance"] });
  assert.deepEqual(projectOutcomes(new Map([["pr-1", a.events.slice(1)]])), []);
});

test("[AB-7] proof shares an atomic write with outcomes, and invalid events leave the proof intact", async () => {
  let snapshot = { tip: null as string | null, files: {} as Record<string, string> };
  let attempts = 0;
  const writes: Record<string, string>[] = [];
  const store: RecordsStore = {
    async read() { return snapshot; },
    async write(previous, files) {
      assert.equal(previous, snapshot);
      writes.push(files);
      attempts++;
      if (attempts === 1) return false;
      snapshot = { tip: "saved", files: { ...snapshot.files, ...files } };
      return true;
    },
  };
  const { card: _card, existingEvents: _events, ...outcome } = proofInput;
  const input = {
    work: "pr-1", run: { id: "7", attempt: 1 }, at: evaluatedAt.toISOString(), startedAt: mergedAt,
    card: passing as ProofCard, outcome: { ...outcome, signed: false },
  };
  assert.equal(await keepRecord(store, input, async () => {}), true);
  assert.deepEqual(writes[0], writes[1]);
  const eventPaths = Object.keys(snapshot.files).filter((key) => key.startsWith("works/pr-1/events/"));
  assert.equal(eventPaths.length, 2);
  assert.ok(snapshot.files["proof/pr-1/example/7-1.json"]);
  const board = JSON.parse(snapshot.files["board/board.json"] ?? "null");
  assert.equal(validate("board", board).ok, true);
  assert.equal(board.read.records, null);
  assert.equal(board.work_outcomes[0].work, "pr-1");
  assert.equal(await keepRecord(store, input), true);
  assert.equal(attempts, 2);

  snapshot.files["board/board.json"] = JSON.stringify({ ...board, "x-trial": { preserve: true } });
  const second = { ...input, work: "pr-2", run: { id: "8", attempt: 1 }, outcome: { ...input.outcome, pull: { ...pull, number: 2 } } };
  assert.equal(await keepRecord(store, second), true);
  const rebuilt = JSON.parse(snapshot.files["board/board.json"] ?? "null");
  assert.deepEqual(rebuilt, { ...board, "x-trial": { preserve: true }, work_outcomes: rebuilt.work_outcomes });
  assert.deepEqual(rebuilt.work_outcomes.map(({ work }) => work), ["pr-1", "pr-2"]);

  const malformed = "works/pr-3/events/01KVD4A4G0T1K7Z6Z1FN5X7Y7Q.json";
  snapshot.files[malformed] = "{";
  const previousBoard = snapshot.files["board/board.json"];
  const third = { ...input, work: "pr-3", run: { id: "9", attempt: 1 }, outcome: { ...input.outcome, pull: { ...pull, number: 3 } } };
  assert.equal(await keepRecord(store, third), true);
  assert.ok(snapshot.files["proof/pr-3/example/9-1.json"]);
  assert.equal(snapshot.files[malformed], "{");
  assert.equal(snapshot.files["board/board.json"], previousBoard);
  assert.equal(Object.keys(snapshot.files).filter((name) => name.startsWith("works/pr-3/")).length, 1);
});
