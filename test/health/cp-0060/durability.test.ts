import assert from "node:assert/strict";
import test from "node:test";
import { advanceDurability, durabilityView, emptyDurabilityState, reduceDurability, trimDurabilityLineage } from "../../../dist/verify/durability.js";
import { readDurabilityHistory } from "../../../dist/verify/durability-history.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { boardCommand } from "../../../dist/commands/board.js";

const at = "2026-12-08T12:00:00Z";
const origin = "2026-10-20T12:00:00Z";
const commit = "a".repeat(40);
const change = "b".repeat(40);
const file = "src/a.ts";

test("CP-0060: inclusive origin and outcome cutoffs retain open origins", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    agent_definition: "builder", work_type: "fix", paths: { [file]: { current: "one\ntwo\n" } } }]);
  assert.equal(state.commits[commit]?.added_lines, 2);
  assert.deepEqual(reduceDurability(state, [], [], at).cohorts, [{
    agent_definition: "builder", work_type: "fix", eligible_lines: 2, rewritten_lines: 0, reverted_lines: 0, uncertain_lines: 0,
  }]);
  assert.equal(durabilityView(reduceDurability(state, [], [], "2026-12-19T12:00:00Z"), at).complete, true);
});

test("CP-0060: first rewrite and revert win and rename keeps original origin", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    agent_definition: "builder", work_type: "fix", paths: { [file]: { current: "one\ntwo\n" } } }]);
  const renamed = advanceDurability(state, [{ commit: change, parent: commit, integrated_at: "2026-10-25T12:00:00Z",
    agent_definition: "builder", work_type: "fix",
    paths: { "src/new.ts": { old: "one\ntwo\n", current: "one\nchanged\n", renamed_from: file,
      hunks: [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }] } } }]);
  assert.equal(renamed.open_lines["src/new.ts"]?.[0]?.origin_commit, commit);
  assert.equal(renamed.outcomes[0]?.kind, "rewritten");
  assert.equal(reduceDurability(renamed, [], [], at).cohorts[0]?.rewritten_lines, 1, JSON.stringify(renamed));
  const again = advanceDurability(renamed, [{ commit: "c".repeat(40), parent: change, integrated_at: "2026-10-26T12:00:00Z",
    paths: { "src/new.ts": { old: "one\nchanged\n", current: "one\nagain\n",
      hunks: [{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1 }] } } }]);
  assert.equal(again.outcomes.filter((item) => item.origin_commit === commit).length, 1);
});

test("CP-0060: oversize threshold and missing attribution are disclosed", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    agent_definition: "builder", work_type: "fix", paths: { [file]: { current: Array.from({ length: 20_001 }, (_, index) => `${index}`).join("\n") } } }]);
  assert.equal(state.gaps[0]?.reason, "oversize-path");
  assert.equal(durabilityView(reduceDurability(state, [], [], at), at).status, "uncertain");
  const missing = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    paths: { [file]: { current: "one\n" } } }]);
  assert.equal(durabilityView(reduceDurability(missing, [], [], at), at).status, "incomplete");
});

test("CP-0060: accepted receipt updates open-line time and conflicting attribution is incomplete", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    agent_definition: "builder", work_type: "fix", paths: { [file]: { current: "one\n" } } }]);
  const late = "2026-11-01T12:00:00Z";
  const fixed = reduceDurability(state, [{ commit, work_id: "CP-1", integrated_at: late }], [], at);
  assert.equal(fixed.state.open_lines[file]?.[0]?.integrated_at, late);
  assert.equal(fixed.cohorts[0]?.eligible_lines, 1);
  const conflict = reduceDurability(state, [], [
    { commit, work_id: "CP-1", agent_definition: "builder", revision: "a" },
    { commit, work_id: "CP-1", agent_definition: "human", revision: "b" },
  ], at);
  assert.equal(conflict.gaps[0]?.reason, "attribution-conflict");
  assert.equal(durabilityView(conflict, at).status, "incomplete");
  assert.deepEqual(emptyDurabilityState().gaps, []);
});

test("CP-0060: Git history reader pages first-parent history and caches incrementally", async (t) => {
  const repo = await tmpRepo("durability-history");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\ntwo\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "one\nthree\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "change"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const full = await readDurabilityHistory({ cwd: repo.path, head, pageSize: 1 });
  assert.equal(full.processed_head, head);
  assert.equal(full.commits[base]?.added_lines, 2, JSON.stringify({ base, head, full }));
  assert.equal(full.outcomes[0]?.origin_commit, base);
  const incremental = await readDurabilityHistory({ cwd: repo.path, head: base, pageSize: 1 });
  const next = await readDurabilityHistory({ cwd: repo.path, head, state: incremental, pageSize: 1 });
  assert.deepEqual(next.outcomes, full.outcomes);
  assert.deepEqual(next.open_lines, full.open_lines);
});

test("CP-0060: board durability returns JSON and writes rebuildable cache", async (t) => {
  const repo = await tmpRepo("durability-board");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\n");
  await repo.write("src/a.ts", "one\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const context = { args: [], options: { "--durability": true }, cwd: repo.path, json: true, quiet: false, verbose: false,
    offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
    now: () => new Date(at) };
  const result = await boardCommand.run(context);
  assert.ok(result && typeof result === "object" && "result" in result);
  const value = result.result as { status: string; complete: boolean };
  assert.equal(value.status, "holding");
  assert.equal(value.complete, true);
  const cache = JSON.parse(await (await import("node:fs/promises")).readFile(`${repo.path}/.tenet/durability-state.json`, "utf8"));
  assert.equal(cache.schema_version, 1);
  assert.equal(cache.processed_head, repo.git(["rev-parse", "HEAD"]).trim());
});

test("CP-0060: only 45-day open-line lineage is retained in the cache", () => {
  const state = advanceDurability(null, [
    { commit, parent: null, integrated_at: "2026-10-01T12:00:00Z", paths: { [file]: { current: "old\n" } } },
    { commit: change, parent: commit, integrated_at: "2026-11-01T12:00:00Z", paths: { "src/new.ts": { current: "new\n" } } },
  ]);
  const trimmed = trimDurabilityLineage(state, at);
  assert.equal(trimmed.open_lines[file], undefined);
  assert.equal(trimmed.open_lines["src/new.ts"]?.length, 1);
  assert.equal(state.open_lines[file]?.length, 1);
});

test("CP0060-3: competing receipts and wrong-work attribution never clear a conflict", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    agent_definition: "builder", work_type: "fix", paths: { [file]: { current: "one\n" } } }]);
  const conflict = reduceDurability(state, [], [
    { commit, work_id: "CP-1", agent_definition: "builder", revision: "a" },
    { commit, work_id: "CP-1", agent_definition: "human", revision: "b" },
  ], at);
  const wrong = reduceDurability(conflict.state, [], [{ commit, work_id: "OTHER", agent_definition: "human", revision: "c" }], at);
  assert.equal(wrong.gaps.some((gap) => gap.reason === "attribution-conflict"), true);
  assert.equal(wrong.cohorts.reduce((sum, item) => sum + (item.eligible_lines ?? 0), 0), 1);
});

test("CP0060-3: a pure Git rename creates no origins or false rewrites", async (t) => {
  const repo = await tmpRepo("durability-pure-rename");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\ntwo\nthree\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  repo.git(["mv", "src/a.ts", "src/b.ts"]); repo.git(["commit", "-qm", "rename"]);
  const state = await readDurabilityHistory({ cwd: repo.path });
  assert.equal(Object.values(state.commits).at(-1)?.added_lines, 0);
  assert.equal(state.open_lines["src/b.ts"]?.length, 3);
  assert.equal(state.outcomes.length, 0);
});

test("CP0060-3: competing revert declarations never classify a rewrite as reverted", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin,
    paths: { [file]: { current: "alpha\n" } } }]);
  const changed = advanceDurability(state, [{ commit: change, parent: commit, integrated_at: "2026-10-25T12:00:00Z",
    message: `This reverts commit ${commit}.\nThis reverts commit ${"c".repeat(40)}.`,
    paths: { [file]: { old: "alpha\n", current: "unrelated\n", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] } } }]);
  assert.equal(changed.outcomes[0]?.kind, "rewritten");
});
