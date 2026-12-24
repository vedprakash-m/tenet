import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { validate } from "../../../dist/core/schema.js";
import { parseAcceptance } from "../../../dist/reports/index.js";
import type { ProofCard } from "../../../dist/types/generated.js";
import { attributeChange, attributionShares, nativeWorkType, readAttribution } from "../../../dist/verify/attribution.js";
import { keepRecord, type RecordsStore } from "../../../dist/verify/records.js";
import { projectBoard, renderBoard } from "../../../dist/views/board.js";

const commit = "a".repeat(40);
const card = "sha256:" + "c".repeat(64);
const people = { owners: ["Owner-Account"], bots: ["release-bot"] };
const careful = { builder_card: card, judged: true, changed_after_result: false, work_type: "feature" };
const full = { commit, work: "CP-0001", verified: true, careful, merger: "owner-account", ...people };

test("a verified careful change names the builder's definition and each role by kind", () => {
  const made = attributeChange(full);
  assert.equal(made.agent_definition, "builder@" + card);
  assert.equal(made.work_type, "feature");
  assert.deepEqual(made.roles, { selection: null, authorship: "agent", review: "agent", authorization: "person", release: "person" });
  assert.equal(made.human_edits, null);
  assert.equal(made.changed_after_result, false);
  assert.equal(made.accepted, true);
  assert.equal(made.supersedes, null);
  assert.doesNotMatch(JSON.stringify(made), /owner-account|release-bot/i);
});

test("nothing proven is unknown, never guessed", () => {
  for (const input of [{ ...full, careful: null, work: "pr-3" }, { ...full, verified: false }]) {
    const made = attributeChange({ ...input, merger: "stranger" });
    assert.equal(made.agent_definition, null);
    assert.deepEqual(made.roles, { selection: null, authorship: null, review: null, authorization: null, release: null });
  }
  assert.equal(attributeChange({ ...full, merger: "Release-Bot" }).roles.release, "agent");
  assert.equal(attributeChange({ ...full, merger: "owner-account", bots: ["owner-account"] }).roles.release, "agent");
});

test("a record is read back only when it is for that commit and unedited", () => {
  const raw = JSON.stringify(attributeChange(full));
  assert.equal(readAttribution(raw, commit)?.agent_definition, "builder@" + card);
  assert.equal(readAttribution(raw, "b".repeat(40)), null);
  assert.equal(readAttribution(raw.replace('"agent"', '"person"'), commit), null);
  assert.equal(readAttribution("not json", commit), null);
});

test("authorship shares add up", () => {
  const records = [attributeChange(full), attributeChange({ ...full, careful: null }), null];
  assert.deepEqual(attributionShares(records), { agent: 1, person: 0, unknown: 2, total: 3 });
});

test("the recorder keeps one attribution record for a merged change, and never rewrites it", async () => {
  const at = "2026-12-22T02:00:00Z";
  const acceptance = parseAcceptance("## Acceptance\n- [AB-2] The fixture passes");
  let snapshot = { tip: null as string | null, files: {} as Record<string, string> };
  const store: RecordsStore = {
    async read() { return snapshot; },
    async write(_previous, files) { snapshot = { tip: "saved", files: { ...snapshot.files, ...files } }; return true; },
  };
  const passing = { evaluation_id: "example", tested: { commit }, acceptance_digest: acceptance.digest,
    items: [{ id: "AB-2", result: "passed", coverage: "confirmed" }],
    tests: { report: "ok", total: 1, failed: 0, failing: [] }, weakening: { found: false, not_checked: [] },
    protected: [], workflow_changed: false, rules: [] };
  const entry = { work: "pr-1", run: { id: "7", attempt: 1 }, at, startedAt: at, card: passing as unknown as ProofCard,
    outcome: { run: { head: commit, branch: "main", default_branch: "main", conclusion: "success" },
      pull: { number: 1, title: "Change", createdAt: at, mergedAt: at, mergeCommit: commit, lastEditedAt: null },
      acceptance, touchesPacket: false, unavailable: false, checkFailedAfterPass: false, ruleModes: {},
      level: "protect" as const, now: new Date("2026-12-22T04:00:00Z"), signed: false,
      people: { merger: "owner-account", ...people } } };
  assert.equal(await keepRecord(store, entry), true);
  const name = `attribution/${commit}.json`;
  const first = snapshot.files[name]!;
  assert.equal(readAttribution(first, commit)?.work, "pr-1");
  assert.equal(readAttribution(first, commit)?.roles.release, "person");
  assert.doesNotMatch(first, /owner-account/i);
  await keepRecord(store, { ...entry, run: { id: "8", attempt: 1 },
    outcome: { ...entry.outcome, people: { merger: "stranger", ...people } } });
  assert.equal(snapshot.files[name], first);
});

test("the board shows authorship shares that add up", () => {
  const outcome = (work: string, authorship: string | null) => ({ work, lane: "quick" as const, endpoint: "integrated", claims: { all_satisfied: true, unsatisfied: [] },
    verified_at: "2026-12-22T04:00:00Z", attribution: { authorship } });
  const board = projectBoard({ work_outcomes: [outcome("pr-1", "agent"), outcome("pr-2", null)] } as never,
    new Date("2026-12-23T00:00:00Z"));
  assert.deepEqual(board.flow?.authorship, { agent: 1, person: 0, unknown: 1, total: 2 });
  const shown = renderBoard(board).markdown;
  assert.match(shown, /Authored by · agent 1 · owner account 0 · unknown 1 · n=2/);
  assert.match(shown, /Tenet cannot tell an owner from an agent using that account/);
  assert.doesNotMatch(shown, /\bperson\b/i);
  assert.equal(validate("board", board).ok, true);
});

test("the records page says what an owner account does and does not prove", () => {
  const page = readFileSync(new URL("../../../docs/records.md", import.meta.url), "utf8");
  assert.match(page, /## Who did what/);
  assert.match(page, /Tenet cannot tell an owner from an agent using that account/);
});

test("a record passes the 30-day view's rules (CP-0060, 054b7ecb)", () => {
  // The rules of `attributionRecord` in src/verify/durability-history.ts on mai/3-cp0060-rebuild, which is not here yet.
  const digest = /^sha256:[a-f0-9]{64}$/;
  for (const made of [attributeChange(full), attributeChange({ ...full, careful: null, work: "pr-3" })]) {
    const item = JSON.parse(JSON.stringify(made));
    assert.equal(item.schema_version, 1);
    assert.equal(item.integration_commit, commit);
    assert.match(item.work, /^(?:pr-[1-9]\d*|CP-(?:[0-9]{4}|[0-9A-HJKMNP-TV-Z]{6,52}))$/);
    assert.equal(item.accepted, true);
    assert.match(item.revision, digest);
    assert.ok(item.agent_definition === null || /^[^@]+@sha256:[a-f0-9]{64}$/.test(item.agent_definition));
    assert.ok(item.work_type === null || typeof item.work_type === "string");
    assert.ok(item.supersedes === null || digest.test(item.supersedes));
    const { revision, ...payload } = item;
    assert.equal(revision, "sha256:" + sha256(jcs(payload)));
  }
});

test("a store that refuses the attribution record still keeps the proof and the outcome", async () => {
  const at = "2026-12-22T02:00:00Z";
  const acceptance = parseAcceptance("## Acceptance\n- [AB-2] The fixture passes");
  let snapshot = { tip: null as string | null, files: {} as Record<string, string> };
  let refuse = true;
  const store: RecordsStore = {
    async read() { return snapshot; },
    async write(_previous, files) {
      if (refuse && Object.keys(files).some((name) => name.startsWith("attribution/"))) return false;
      snapshot = { tip: "saved", files: { ...snapshot.files, ...files } };
      return true;
    },
  };
  const passing = { evaluation_id: "example", tested: { commit }, acceptance_digest: acceptance.digest,
    items: [{ id: "AB-2", result: "passed", coverage: "confirmed" }],
    tests: { report: "ok", total: 1, failed: 0, failing: [] }, weakening: { found: false, not_checked: [] },
    protected: [], workflow_changed: false, rules: [] };
  const entry = { work: "pr-1", run: { id: "7", attempt: 1 }, at, startedAt: at, card: passing as unknown as ProofCard,
    outcome: { run: { head: commit, branch: "main", default_branch: "main", conclusion: "success" },
      pull: { number: 1, title: "Change", createdAt: at, mergedAt: at, mergeCommit: commit, lastEditedAt: null },
      acceptance, touchesPacket: false, unavailable: false, checkFailedAfterPass: false, ruleModes: {},
      level: "protect" as const, now: new Date("2026-12-22T04:00:00Z"), signed: false,
      people: { merger: "owner-account", ...people } } };
  assert.equal(await keepRecord(store, entry, async () => {}), true);
  const names = Object.keys(snapshot.files);
  assert.ok(names.some((name) => name.startsWith("proof/")));
  assert.equal(names.filter((name) => name.startsWith("works/pr-1/events/")).length, 2);
  assert.ok(!names.includes(`attribution/${commit}.json`));
  // A later delivery writes the record it could not write then.
  refuse = false;
  assert.equal(await keepRecord(store, entry, async () => {}), true);
  assert.equal(readAttribution(snapshot.files[`attribution/${commit}.json`], commit)?.work, "pr-1");
});

test("the work type is the admitted one or unknown, never the packet's type", () => {
  for (const admitted of ["maintenance", "customer_request", "Customer request", "x".repeat(64)]) {
    assert.equal(nativeWorkType({ type: "feature", "x-work-type": admitted }), admitted);
  }
  for (const packet of [{ type: "feature" }, { "x-work-type": "" }, { "x-work-type": "two\nlines" },
    { "x-work-type": "x".repeat(65) }, { "x-work-type": 7 }]) {
    assert.equal(nativeWorkType(packet), null, JSON.stringify(packet));
  }
});
