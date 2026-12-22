import assert from "node:assert/strict";
import { test } from "node:test";
import { GitHubForge, type PullRequest } from "../../dist/verify/forge.js";
import { parseAcceptance } from "../../dist/reports/index.js";
import { carefulConditions, deriveOutcome, projectOutcomes, type OutcomeCard, type PacketOutcomeInput } from "../../dist/verify/outcomes.js";

import { keepRecord, type RecordsStore } from "../../dist/verify/records.js";
import { validate } from "../../dist/core/schema.js";
import type { ProofCard } from "../../dist/types/generated.js";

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
    [null, 1, undefined],
    [undefined, 0, undefined],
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
    assert.equal(pull?.body, expected === undefined ? restPull.body : "GraphQL description");
    assert.equal(pull?.bodyEditedAt, expected);
  }
});

test("[AB-1] forge errors leave the description edit time unknown", async () => {
  const forge = new GitHubForge("fixture/project", async (_method, resource) => {
    if (resource === "/graphql") throw new Error("forge unavailable");
    return { status: 200, data: [restPull] };
  });
  const [pull] = await forge.findPullRequests(head);
  assert.equal(pull?.updatedAt, editedAt);
  assert.equal(pull?.bodyEditedAt, undefined);
});

const evaluatedAt = new Date("2026-12-22T04:00:00.100Z");
const acceptance = "## Acceptance\n- [AB-2] The fixture passes";
const pull: PullRequest = {
  ...restPull, head, base, body: acceptance, createdAt, mergedAt, mergeCommit: head, bodyEditedAt: null,
};
const passing = {
  evaluation_id: "example", tested: { commit: head }, acceptance_digest: parseAcceptance(acceptance).digest,
  items: [{ id: "AB-2", result: "passed", coverage: "confirmed" }],
  tests: { report: "ok", failed: 0, failing: [] }, weakening: { found: false }, rules: [],
} satisfies OutcomeCard;

test("[AB-2] a green, unchanged merged acceptance produces exactly one integrated close", () => {
  const first = deriveOutcome(passing, pull, [], evaluatedAt);
  assert.ok(first);
  assert.deepEqual(first, deriveOutcome(passing, pull, [], evaluatedAt));
  const [created, closed] = first.events;
  assert.equal(created?.work, "pr-1");
  assert.equal(created?.time, createdAt);
  assert.equal(closed?.time, "2026-12-22T04:00:00Z");
  assert.deepEqual(closed?.prev, [created?.id]);
  assert.equal(closed?.data?.endpoint, "integrated");
  assert.deepEqual(first.reasons, []);
  assert.equal(deriveOutcome(passing, pull, first.events, evaluatedAt), null);
  const continuation = deriveOutcome(passing, pull, [first.events[0]!], evaluatedAt);
  assert.deepEqual(continuation?.events, [closed]);
  assert.equal(deriveOutcome(passing, { ...pull, number: 2 }, [], evaluatedAt)?.events[0]?.work, "pr-2");
});

test("[AB-3] every quick outcome condition must hold", () => {
  const cases: Array<[string[], OutcomeCard, PullRequest]> = [
    [["no-acceptance"], passing, { ...pull, body: "" }],
    [["no-acceptance"], passing, { ...pull, body: "## Acceptance\n- missing ID" }],
    [["edited-after-merge"], passing, { ...pull, bodyEditedAt: editedAt }],
    [["edit-time-unknown"], passing, { ...pull, bodyEditedAt: undefined } as PullRequest],
    [["item-not-passed:AB-2"], { ...passing, items: [] }, pull],
    [["item-not-passed:AB-2"], { ...passing, items: [{ id: "AB-2", result: "failed", coverage: "confirmed" }] }, pull],
    [["item-not-passed:AB-2"], { ...passing, items: [{ id: "AB-2", result: "passed", coverage: "not-confirmed" }] }, pull],
    [["item-not-passed:AB-2"], { ...passing, acceptance_digest: "wrong" }, pull],
    [["tests-failed"], { ...passing, tests: { report: "missing", failed: 0, failing: [] } }, pull],
    [["tests-failed"], { ...passing, tests: { report: "ok", failed: 1, failing: ["failed"] } }, pull],
    [["tests-weakened"], { ...passing, weakening: { found: true } }, pull],
    [["rule-refused:budget"], { ...passing, rules: [{ rule: "budget", mode: "enforce", would_block: true }] }, pull],
  ];
  for (const [reasons, card, candidate] of cases) {
    const outcome = deriveOutcome(card, candidate, [], evaluatedAt);
    assert.deepEqual(outcome?.reasons, reasons);
    assert.equal(outcome?.events.at(-1)?.data?.endpoint, "implemented-unverified");
  }
});

test("[AB-4] unavailable evaluations and packet changes produce no quick events", () => {
  assert.equal(deriveOutcome({ ...passing, unavailable: true }, pull, [], evaluatedAt), null);
  assert.equal(deriveOutcome(passing, { ...pull, touchesPacket: true }, [], evaluatedAt), null);
  assert.equal(deriveOutcome(passing, { ...pull, mergeCommit: base }, [], evaluatedAt), null);
  const malformed = { id: "no-ulid", prev: [], work: "pr-1", type: "work.closed" };
  assert.throws(() => deriveOutcome(passing, pull, [malformed], evaluatedAt), /TN-EV-SCHEMA/);
});

test("[AB-5] keepRecord writes the proof and outcome events in one retried write", async () => {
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
  const input = {
    work: "pr-1", run: { id: "7", attempt: 1 }, at: evaluatedAt.toISOString(), startedAt: mergedAt,
    card: passing as ProofCard, outcome: { pull, now: evaluatedAt, signed: false },
  };
  assert.equal(await keepRecord(store, input, async () => {}), true);
  assert.deepEqual(writes[0], writes[1]);
  const eventPaths = Object.keys(snapshot.files).filter((key) => key.startsWith("works/pr-1/events/"));
  assert.equal(eventPaths.length, 2);
  assert.ok(snapshot.files["proof/pr-1/example/7-1.json"]);
  const board = JSON.parse(snapshot.files["board/board.json"] ?? "null");
  assert.equal(validate("board", board).ok, true);
  assert.equal(board.work_outcomes[0].work, "pr-1");
  assert.equal(board.work_outcomes[0].tested_commit, head);
  assert.equal(await keepRecord(store, input), true);
  assert.equal(attempts, 2);

  const malformed = "works/pr-1/events/01KVD4A4G0T1K7Z6Z1FN5X7Y7Q.json";
  snapshot.files[malformed] = "{";
  await assert.rejects(() => keepRecord(store, { ...input, run: { id: "8", attempt: 1 } }), /TN-EV-SCHEMA/);
  assert.equal(attempts, 2);
});

test("[AB-6] the projection sorts work IDs and retains implemented-unverified outcomes", () => {
  const a = deriveOutcome(passing, pull, [], evaluatedAt);
  const b = deriveOutcome(passing, { ...pull, number: 2, body: "" }, [], evaluatedAt);
  assert.ok(a && b);
  const outcomes = projectOutcomes([b.events, a.events], []);
  assert.deepEqual(outcomes.map(({ work, endpoint }) => [work, endpoint]), [
    ["pr-1", "integrated"], ["pr-2", "implemented-unverified"],
  ]);
  assert.equal(outcomes[0]?.created_at, createdAt);
  assert.equal(outcomes[0]?.verified_at, "2026-12-22T04:00:00Z");
  assert.deepEqual(outcomes[1]?.claims, { all_satisfied: false, unsatisfied: ["no-acceptance"] });
  assert.deepEqual(projectOutcomes([a.events.slice(1)], []), []);
});

test("[AB-7] careful outcomes require replay, approval, the closing pins, and an independent read-only judge", () => {
  const digest = "sha256:" + "4".repeat(64);
  const criteria = "sha256:" + "5".repeat(64);
  const pinDigest = "sha256:" + "6".repeat(64);
  const work = "CP-0072";
  const event = (sequence: number, type: string, data: Record<string, unknown>, by = "owner") => ({
    id: String(sequence).padStart(26, "0"), prev: sequence > 1 ? [String(sequence - 1).padStart(26, "0")] : [],
    work, type, data, by, time: createdAt,
  });
  const events = [
    event(1, "work.created", { station: "intake", lane: "careful" }),
    event(2, "decision.made", { kind: "approve", name: "approve-definition", option: "approve", definition_digest: digest, criteria_digest: criteria }),
    event(3, "evidence.recorded", { kind: "pin", pin: "pin", digest: pinDigest }),
    event(4, "gate", { verdict: "advance" }),
    event(5, "work.closed", { station: "close", endpoint: "integrated" }),
  ];
  const packet: PacketOutcomeInput = {
    work, events, asOf: mergedAt, owners: ["owner"], testedCommit: head, pr: 17,
    definitionDigest: digest, criteriaDigest: criteria,
    pins: [{ id: "pin", digest: pinDigest, definitionApproval: events[1]!.id, definitionDigest: digest, writer: "test-writer" }],
    closing: { gate: events[3]!.id, evaluation: "example", testedCommit: head, pins: [pinDigest], builder: "builder", judge: "review", signed: false },
    judgment: { id: "review", evaluation: "example", testedCommit: head, actor: "judge", readOnly: true, accepted: true },
  };
  assert.deepEqual(carefulConditions(packet), [true, true, true, true]);
  assert.equal(projectOutcomes([], [packet])[0]?.lane, "careful");
  for (const invalid of [
    { ...packet, imported: true },
    { ...packet, events: [] },
    { ...packet, events: events.filter((entry) => entry.type !== "gate") },
    { ...packet, owners: ["someone-else"] },
    { ...packet, criteriaDigest: digest },
    { ...packet, pins: [] },
    { ...packet, closing: { ...packet.closing!, pins: [criteria] } },
    { ...packet, judgment: { ...packet.judgment!, readOnly: false } },
    { ...packet, judgment: { ...packet.judgment!, testedCommit: base } },
    { ...packet, judgment: { ...packet.judgment!, actor: "builder" } },
    { ...packet, judgment: { ...packet.judgment!, accepted: false } },
  ]) assert.deepEqual(projectOutcomes([], [invalid]), []);
});
