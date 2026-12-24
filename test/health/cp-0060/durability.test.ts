import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { advanceDurability, canonicalDurability, durabilityFixture, durabilityView, emptyDurabilityState, reduceDurability, trimDurabilityLineage } from "../../../dist/verify/durability.js";
import { durabilityInputs, readDurabilityHistory } from "../../../dist/verify/durability-history.js";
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

test("CP-0060: Git history reader pages first-parent history and ignores a prior state", async (t) => {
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
  incremental.open_lines = {};
  incremental.outcomes = [];
  const next = await readDurabilityHistory({ cwd: repo.path, head, state: incremental, pageSize: 1 });
  assert.deepEqual(next.outcomes, full.outcomes);
  assert.deepEqual(next.open_lines, full.open_lines);
});

test("CP-0060: board durability returns JSON without a snapshot dependency", async (t) => {
  const repo = await tmpRepo("durability-board");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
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
  await assert.rejects((await import("node:fs/promises")).readFile(`${repo.path}/.tenet/durability-state.json`, "utf8"), { code: "ENOENT" });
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

test("CP0060-3: a unique revert declaration still needs inverse origin hunks", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin,
    paths: { [file]: { old: "base\n", current: "alpha\n", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] } } }]);
  const changed = advanceDurability(state, [{ commit: change, parent: commit, integrated_at: "2026-10-25T12:00:00Z",
    message: `This reverts commit ${commit}.`,
    paths: { [file]: { old: "alpha\n", current: "unrelated\n", hunks: [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }] } } }]);
  assert.equal(changed.outcomes[0]?.kind, "rewritten");
});

test("CP0060-3: Git history supplies inverse proof for a real revert", async (t) => {
  const repo = await tmpRepo("durability-inverse");
  t.after(repo.cleanup);
  await repo.write(file, "alpha\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  await repo.write(file, "beta\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "change"]);
  const origin = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write(file, "alpha\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", `This reverts commit ${origin}.`]);
  const state = await readDurabilityHistory({ cwd: repo.path });
  assert.equal(state.outcomes.some((item) => item.origin_commit === origin && item.kind === "reverted"), true);
});

test("CP0060-3: attribution supersession cycles remain visible and unset the selected revision", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    agent_definition: "builder", work_type: "fix", attribution_revision: "old", paths: { [file]: { current: "one\n" } } }]);
  const conflict = reduceDurability(state, [], [
    { commit, work_id: "CP-1", agent_definition: "builder", revision: "a", supersedes: "b" },
    { commit, work_id: "CP-1", agent_definition: "human", revision: "b", supersedes: "a" },
  ], at);
  assert.equal(conflict.gaps.some((gap) => gap.reason === "attribution-conflict"), true);
  assert.equal(conflict.state.commits[commit]?.attribution_revision, null);
  assert.equal(conflict.cohorts.reduce((sum, item) => sum + (item.eligible_lines ?? 0), 0), 1);
});

test("CP0060-3: receipt supersession must name a prior receipt and competing receipts stay visible", () => {
  const state = advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-1",
    paths: { [file]: { current: "one\n" } } }]);
  const initial = { commit, work_id: "CP-1", integrated_at: "2026-10-22T12:00:00Z", revision: "r1", accepted: true };
  const bogus = { commit, work_id: "CP-1", integrated_at: "2026-10-01T12:00:00Z", revision: "r2", supersedes: "bogus", accepted: true };
  const first = reduceDurability(state, [initial], [], at);
  const invalid = reduceDurability(first.state, [bogus], [], at);
  assert.equal(invalid.state.commits[commit]?.integrated_at, initial.integrated_at);
  assert.equal(invalid.gaps.some((gap) => gap.reason === "lineage-unavailable"), true);
  const competing = reduceDurability(state, [initial, { ...bogus, supersedes: null }], [], at);
  assert.equal(competing.gaps.some((gap) => gap.reason === "lineage-unavailable"), true);
});

test("CP0060-3: raw records without accepted replay authority are not integration or attribution facts", async (t) => {
  const repo = await tmpRepo("durability-records");
  t.after(repo.cleanup);
  await repo.write("initial", "one"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const id = "01JDF000000000000000000099";
  const event = { id, prev: [], type: "work.integrated", work: "CP-0001", data: { commit, integrated_at: origin } };
  await repo.write(`works/CP-0001/events/${id}.json`, JSON.stringify(event));
  repo.git(["add", "works"]); repo.git(["commit", "-qm", "records"]);
  repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
  const inputs = await durabilityInputs(repo.path);
  assert.deepEqual(inputs.integrations, []);
  assert.deepEqual(inputs.attribution, []);
});

test("CP0060-3: late attribution without supersession remains a competing fixture head", () => {
  const value = durabilityFixture({ as_of: at, cohorts: [{ origin_commit: commit, work_id: "CP-1", integrated_at: origin,
    agent_definition: "builder", work_type: "fix", attribution_revision: "human", path: file,
    open_lines: [{ line: 1, origin_commit: commit, integrated_at: origin }],
    late_attribution: { agent_definition: "human", attribution_revision: "late", effective_at: "2026-11-01T12:00:00Z" } }] });
  assert.equal(value.status, "incomplete");
  assert.equal(value.uncertain_lines, 1);
  assert.equal(value.cohort_count, 0);
});

test("CP0060-3: explicit line attribution conflict retains its declared fixture cohort", () => {
  const value = durabilityFixture({ as_of: at, cohorts: [{ origin_commit: commit, work_id: "CP-1", integrated_at: origin,
    agent_definition: "builder", work_type: "fix", attribution_revision: "human", path: file,
    open_lines: [{ line: 1, origin_commit: commit, integrated_at: origin, attribution_revision: "agent" }] }] });
  assert.equal(value.status, "incomplete");
  assert.equal(value.cohort_count, 1);
});

test("CP0060-3: board rebuilds trimmed lineage when late accepted evidence reaches an old origin", async (t) => {
  const repo = await tmpRepo("durability-late-board");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
  await repo.write(file, "one\n"); repo.git(["add", "."]);
  const old = "2026-10-20T12:00:00Z";
  assert.equal(spawnSync("git", ["commit", "-qm", "base"], { cwd: repo.path, env: { ...process.env,
    GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } }).status, 0);
  const originCommit = repo.git(["rev-parse", "HEAD"]).trim();
  const context = { args: [], options: { "--durability": true }, cwd: repo.path, json: true, quiet: false, verbose: false,
    offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
    now: () => new Date(at) };
  await boardCommand.run(context);
  const cachePath = `${repo.path}/.tenet/durability-state.json`;
  const fs = await import("node:fs/promises");
  await assert.rejects(fs.readFile(cachePath, "utf8"), { code: "ENOENT" });
  assert.equal(trimDurabilityLineage(await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] }), at).open_lines[file], undefined);
  const creation = "01JDF000000000000000000098";
  const integration = "01JDF000000000000000000099";
  const events = [
    { id: creation, prev: [], type: "work.created", work: "CP-0001", data: { station: "build" } },
    { id: integration, prev: [creation], type: "work.integrated", work: "CP-0001",
      data: { commit: originCommit, integrated_at: "2026-11-10T12:00:00Z", accepted: true } },
  ];
  const blob = (value: unknown) => repo.git(["hash-object", "-w", "--stdin"], JSON.stringify(value)).trim();
  const tree = (entries: Array<[string, string, string, string]>) =>
    repo.git(["mktree"], entries.map(([mode, kind, object, name]) => `${mode} ${kind} ${object}\t${name}`).join("\n") + "\n").trim();
  const eventTree = tree(events.map((event) => ["100644", "blob", blob(event), `${event.id}.json`]));
  const work = tree([["040000", "tree", eventTree, "events"]]);
  const works = tree([["040000", "tree", work, "CP-0001"]]);
  const root = tree([["040000", "tree", works, "works"]]);
  const tip = repo.git(["commit-tree", root, "-m", "records"]).trim();
  repo.git(["update-ref", "refs/tenet/records", tip]);
  const late = await boardCommand.run(context);
  assert.ok(late && typeof late === "object" && "result" in late);
  await assert.rejects(fs.readFile(cachePath, "utf8"), { code: "ENOENT" });
  const raw = await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] });
  assert.equal(trimDurabilityLineage(raw, at).open_lines[file], undefined);
  assert.equal(raw.commits[originCommit]?.integrated_at, new Date(old).toISOString());
  assert.equal(raw.commits[originCommit]?.time_source, "git");
  const again = await boardCommand.run(context);
  assert.deepEqual(again, late);
});

test("CP0060-3: randomized full and incremental replay have identical canonical bytes", () => {
  let seed = 12345;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
  const history = [];
  let previous: string | null = null;
  let text = "a\nb\nc\n";
  for (let index = 0; index < 12; index++) {
    const sha = index.toString(16).padStart(40, "0");
    const lines = text.trimEnd().split("\n");
    const selected = random() % lines.length;
    const before = text;
    lines[selected] = `value-${random() % 100}`;
    text = `${lines.join("\n")}\n`;
    history.push({ commit: sha, parent: previous, integrated_at: `2026-10-${String(20 + index).padStart(2, "0")}T12:00:00Z`,
      work_id: "CP-1", agent_definition: "builder", work_type: "fix",
      paths: { [file]: { old: index ? before : null, current: text,
        hunks: index ? [{ oldStart: selected + 1, oldCount: 1, newStart: selected + 1, newCount: 1 }] : [] } } });
    previous = sha;
  }
  const full = advanceDurability(null, history);
  let incremental = emptyDurabilityState();
  for (const step of history) incremental = advanceDurability(incremental, [step]);
  const facts = [{ commit: history[0]!.commit, work_id: "CP-1", integrated_at: "2026-11-01T12:00:00Z", revision: "r1" }];
  assert.equal(canonicalDurability(reduceDurability(full, facts, [], at)),
    canonicalDurability(reduceDurability(incremental, facts, [], at)));
});
