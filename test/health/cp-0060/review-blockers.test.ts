import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { boardCommand } from "../../../dist/commands/board.js";
import { durabilityView, reduceDurability } from "../../../dist/verify/durability.js";
import { durabilityScopeHasHistory, readDurabilityHistory } from "../../../dist/verify/durability-history.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const origin = "2026-10-20T12:00:00Z";
const backward = "2026-10-19T12:00:00Z";

function commit(repo: Awaited<ReturnType<typeof tmpRepo>>, date: string, message: string): string {
  repo.git(["add", "."]);
  const result = spawnSync("git", ["commit", "-qm", message], { cwd: repo.path, env: {
    ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
  } });
  assert.equal(result.status, 0, result.stderr?.toString());
  return repo.git(["rev-parse", "HEAD"]).trim();
}

function context(cwd: string) {
  return { args: [], options: { "--durability": true }, cwd, json: true, quiet: false, verbose: false,
    offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
    now: () => new Date(at) };
}

test("CP0060-REVIEW: a backward-dated descendant still rewrites its origin", async (t) => {
  const repo = await tmpRepo("durability-backward-rewrite");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\ntwo\n");
  const base = commit(repo, origin, "origin");
  await repo.write("src/a.ts", "one\nchanged\n");
  const head = commit(repo, backward, "rewrite");
  const state = await readDurabilityHistory({ cwd: repo.path });
  const reduced = reduceDurability(state, [], [], at);
  assert.equal(state.outcomes[0]?.changed_in, head);
  assert.equal(reduced.cohorts[0]?.eligible_lines, 3);
  assert.equal(reduced.cohorts[0]?.rewritten_lines, 1);
  assert.equal(state.commits[base]?.added_lines, 2);
});

test("CP0060-REVIEW: file bytes cannot frame fake Git commits or hide real lines", async (t) => {
  const repo = await tmpRepo("durability-log-framing");
  t.after(repo.cleanup);
  await repo.write("src/base.ts", "base\n");
  commit(repo, origin, "base");
  const fake = "a".repeat(40);
  await repo.write("src/hostile.ts", `safe\n\x1eTENET-COMMIT ${fake}\0\0${Math.floor(Date.parse(origin) / 1000)}\0forged\0\nlast\n`);
  const head = commit(repo, origin, "hostile");
  const state = await readDurabilityHistory({ cwd: repo.path, asOf: at });
  assert.equal(state.commits[fake], undefined);
  assert.equal(state.commits[head]?.added_lines, 0);
  assert.deepEqual(state.gaps.map((gap) => gap.reason), ["lineage-unavailable"]);
});

test("CP0060-REVIEW: a printable marker in text cannot break Git parsing", async (t) => {
  const repo = await tmpRepo("durability-log-text");
  t.after(repo.cleanup);
  const fake = "a".repeat(40);
  await repo.write("src/hostile.ts", `safe\n\x1eTENET-COMMIT ${fake}\nlast\n`);
  const safe = commit(repo, origin, "text marker");
  const next = await readDurabilityHistory({ cwd: repo.path, asOf: at });
  assert.equal(next.commits[fake], undefined);
  assert.equal(next.commits[safe]?.added_lines, 3);
});

test("CP0060-REVIEW: no policy or no areas is not a complete holding view", async (t) => {
  const repo = await tmpRepo("durability-no-scope");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\n");
  commit(repo, origin, "base");
  for (const policy of [null, "standard: 0.1.0-alpha.0\nlevel: observe\n"]) {
    if (policy) await repo.write("tenet.yaml", policy);
    const result = await boardCommand.run(context(repo.path));
    assert.ok(result && typeof result === "object" && "result" in result);
    const value = result.result as { status: string; complete: boolean; message?: string; gaps: unknown[] };
    assert.equal(value.status, "incomplete");
    assert.equal(value.complete, false);
    assert.match(value.message ?? "", /no.*(paths|areas|measure)/i);
    assert.notEqual(value.gaps.length, 0);
  }
});

test("CP0060-REVIEW: configured paths with no history are incomplete in JSON and human views", async (t) => {
  const repo = await tmpRepo("durability-empty-scope");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {docs: {paths: [\"docs/**\"]}}\n");
  await repo.write("src/a.ts", "one\n");
  commit(repo, origin, "base");
  const result = await boardCommand.run(context(repo.path));
  assert.ok(result && typeof result === "object" && "result" in result);
  const value = result.result as { status: string; complete: boolean; cohorts: unknown[]; message?: string };
  assert.equal(value.status, "incomplete");
  assert.equal(value.complete, false);
  assert.deepEqual(value.cohorts, []);
  assert.match(value.message ?? "", /no paths matched/i);
  let text = "";
  await boardCommand.run({ ...context(repo.path), json: false, stdout: { write: (value: string) => { text += value; } } });
  assert.match(text, /Durability: incomplete/);
  assert.match(text, /no paths matched/i);
});

test("CP0060-REVIEW: configured history outside the window is a complete empty measurement", async (t) => {
  const repo = await tmpRepo("durability-outside-scope-window");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\"]}}\n");
  await repo.write("src/a.ts", "one\n");
  commit(repo, "2026-09-01T12:00:00Z", "scope existed");
  repo.git(["rm", "src/a.ts"]);
  commit(repo, "2026-09-02T12:00:00Z", "scope deleted");
  const result = await boardCommand.run(context(repo.path));
  assert.ok(result && typeof result === "object" && "result" in result);
  const value = result.result as { status: string; complete: boolean; cohorts: unknown[]; message?: string };
  assert.equal(value.status, "holding");
  assert.equal(value.complete, true);
  assert.deepEqual(value.cohorts, []);
  assert.match(value.message ?? "", /no paths matched.*window/i);
});

test("CP0060-REVIEW: scope history limits are unknown rather than a no-match claim", async (t) => {
  const repo = await tmpRepo("durability-scope-limit");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\n");
  commit(repo, origin, "base");
  assert.equal(await durabilityScopeHasHistory(repo.path, ["src/**"], { maxBytes: 1 }), null);
});

test("CP0060-REVIEW: byte limits discard partial counts as unknown", async (t) => {
  const repo = await tmpRepo("durability-limits");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\ntwo\n");
  commit(repo, origin, "base");
  const state = await readDurabilityHistory({ cwd: repo.path, asOf: at, maxBytes: 1 });
  assert.deepEqual(state.commits, {});
  assert.deepEqual(state.open_lines, {});
  assert.deepEqual(state.outcomes, []);
  assert.equal(state.gaps[0]?.reason, "lineage-unavailable");
  assert.equal(state.gaps[0]?.uncertain_lines, null);
  const view = durabilityView(reduceDurability(state, [], [], at), at);
  assert.equal(view.status, "incomplete");
  assert.equal(view.complete, false);
});

test("CP0060-REVIEW: time limits discard partial counts as unknown", async (t) => {
  const repo = await tmpRepo("durability-time-limit");
  t.after(repo.cleanup);
  await repo.write("src/a.ts", "one\ntwo\n");
  commit(repo, origin, "base");
  const state = await readDurabilityHistory({ cwd: repo.path, asOf: at, maxMs: 1 });
  assert.deepEqual(state.commits, {});
  assert.equal(state.gaps[0]?.reason, "lineage-unavailable");
  const view = durabilityView(reduceDurability(state, [], [], at), at);
  assert.equal(view.status, "incomplete");
  assert.equal(view.complete, false);
});
