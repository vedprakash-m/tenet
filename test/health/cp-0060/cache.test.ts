import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { boardCommand } from "../../../dist/commands/board.js";
import { advanceDurability, canonicalDurability, durabilityView, reduceDurability, retainDurability, trimDurabilityLineage } from "../../../dist/verify/durability.js";
import type { DurabilityAttribution, DurabilityCohort, DurabilityGap, DurabilityHistory, DurabilityIntegration } from "../../../dist/verify/durability.js";
import { readDurabilityHistory } from "../../../dist/verify/durability-history.js";
import { tmpRepo, type TemporaryRepository } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const gitTime = "2026-10-29T12:00:00Z";
const file = "src/a.ts";
const ids = ["01JDF000000000000000000001", "01JDF000000000000000000002", "01JDF000000000000000000003", "01JDF000000000000000000004"];

function context(repo: TemporaryRepository) {
	return { args: [], options: { "--durability": true }, cwd: repo.path, json: true, quiet: false, verbose: false,
		offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
		now: () => new Date(at) };
}

function records(repo: TemporaryRepository, works: Array<{ work: string; commit: string; time: string }>) {
	const blob = (value: unknown) => repo.git(["hash-object", "-w", "--stdin"], JSON.stringify(value)).trim();
	const tree = (entries: Array<[string, string, string, string]>) =>
		repo.git(["mktree"], entries.map(([mode, kind, object, name]) => `${mode} ${kind} ${object}\t${name}`).join("\n") + "\n").trim();
	const workTrees = works.map(({ work, commit, time }, index) => {
		const creation = ids[index * 2]!;
		const integration = ids[index * 2 + 1]!;
		const events = [
			{ id: creation, prev: [], type: "work.created", work, data: { station: "build" } },
			{ id: integration, prev: [creation], type: "work.integrated", work, data: { commit, integrated_at: time, accepted: true } },
		];
		const eventTree = tree(events.map((event) => ["100644", "blob", blob(event), `${event.id}.json`]));
		return ["040000", "tree", tree([["040000", "tree", eventTree, "events"]]), work] as [string, string, string, string];
	});
	const root = tree([["040000", "tree", tree(workTrees), "works"]]);
	repo.git(["update-ref", "refs/tenet/records", repo.git(["commit-tree", root, "-m", "records"]).trim()]);
}

async function board(repo: TemporaryRepository) {
	const result = await boardCommand.run(context(repo));
	assert.ok(result && typeof result === "object" && "result" in result);
	return result.result as { status: string; cohorts: DurabilityCohort[]; gaps: DurabilityGap[] };
}

test("CP0060-6: two works for one Git commit replay identically after an earlier board run", async (t) => {
	const repo = await tmpRepo("durability-competing-cache");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
	await repo.write(file, "one\n"); repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", "base"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: gitTime, GIT_COMMITTER_DATE: gitTime } }).status, 0);
	const sha = repo.git(["rev-parse", "HEAD"]).trim();
	const first = { work: "CP-0001", commit: sha, time: "2026-11-18T12:00:00Z" };
	const second = { work: "CP-0002", commit: sha, time: "2026-11-05T12:00:00Z" };
	records(repo, [first]);
	await board(repo);
	records(repo, [first, second]);
	const warm = await board(repo);
	const cachePath = path.join(repo.path, ".tenet", "durability-state.json");
	await assert.rejects(readFile(cachePath), { code: "ENOENT" });
	const cache = await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] });
	const cold = await board(repo);
	assert.equal(canonicalDurability(warm), canonicalDurability(cold));
	assert.deepEqual(cold.cohorts, [{ agent_definition: null, work_type: null, eligible_lines: 1, rewritten_lines: 0, reverted_lines: 0, uncertain_lines: 2 }]);
	assert.equal(cold.gaps.some((gap) => gap.reason === "lineage-unavailable"), true);
	assert.equal(cache.schema_version, 1);
	assert.equal(cache.commits[sha]?.work_id, null);
	assert.equal(cache.commits[sha]?.integrated_at, new Date(gitTime).toISOString());
	assert.equal(cache.commits[sha]?.time_source, "git");
	assert.deepEqual(cache.gaps, []);
});

test("CP0060-6: an older stored view is ignored and left untouched", async (t) => {
	const repo = await tmpRepo("durability-old-cache");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
	await repo.write(file, "one\n"); repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", "base"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: gitTime, GIT_COMMITTER_DATE: gitTime } }).status, 0);
	const sha = repo.git(["rev-parse", "HEAD"]).trim();
	await board(repo);
	const cachePath = path.join(repo.path, ".tenet", "durability-state.json");
	const old = await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] });
	old.as_of = at;
	old.commits[sha].work_id = "CP-OLD";
	old.commits[sha].integrated_at = "2026-11-18T12:00:00Z";
	old.commits[sha].time_source = "receipt";
	for (const version of [0, 2]) {
		const raw = JSON.stringify({ ...old, schema_version: version });
		await repo.write(".tenet/durability-state.json", raw);
		const value = await board(repo);
		assert.equal(await readFile(cachePath, "utf8"), raw);
		assert.equal(value.cohorts[0]?.eligible_lines, 1);
	}
});

test("CP0060-8: the warm board retains a 54-day unattributed Git origin", async (t) => {
	const repo = await tmpRepo("durability-unknown-trimmed");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\", \"test/**\"]}}\n");
	await repo.write(file, "one\n"); repo.git(["add", "."]);
	const old = "2026-10-15T12:00:00Z";
	assert.equal(spawnSync("git", ["commit", "-qm", "base"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } }).status, 0);
	const sha = repo.git(["rev-parse", "HEAD"]).trim();
	const initial = await board(repo);
	const warm = await board(repo);
	const cachePath = path.join(repo.path, ".tenet", "durability-state.json");
	await assert.rejects(readFile(cachePath), { code: "ENOENT" });
	const state = await readDurabilityHistory({ cwd: repo.path, paths: ["src/**", "test/**"] });
	assert.equal(state.commits[sha]?.added_lines, 1);
	assert.equal(trimDurabilityLineage(state, at).open_lines[file], undefined);
	const cold = await board(repo);
	assert.deepEqual(initial, cold);
	assert.deepEqual(warm, cold);
	assert.deepEqual(cold.cohorts, [{ agent_definition: null, work_type: null, eligible_lines: 1, rewritten_lines: 0, reverted_lines: 0, uncertain_lines: 1 }]);
	assert.equal(cold.status, "incomplete");
});

test("CP0060-8: ten added lines and one rewrite stay counted when attribution is known or absent", () => {
	const sha = "a".repeat(40), changed = "b".repeat(40);
	const text = Array.from({ length: 10 }, (_, index) => `line-${index + 1}`).join("\n") + "\n";
	const deleted = text.split("\n").slice(1).join("\n");
	for (const known of [false, true]) {
		const state = advanceDurability(null, [
			{ commit: sha, parent: null, integrated_at: "2026-10-15T12:00:00Z", ...(known ? { agent_definition: "builder", work_type: "fix" } : {}),
				paths: { [file]: { current: text } } },
			{ commit: changed, parent: sha, integrated_at: "2026-10-20T12:00:00Z",
				paths: { [file]: { old: text, current: deleted, hunks: [{ oldStart: 1, oldCount: 1, newStart: 0, newCount: 0 }] } } },
		]);
		assert.equal(state.commits[sha]?.added_lines, 10);
		assert.equal(state.outcomes.length, 1);
		const warm = trimDurabilityLineage(state, at);
		assert.equal(warm.open_lines[file], undefined);
		const value = reduceDurability(warm, [], [], at);
		assert.deepEqual(value.cohorts, [{ agent_definition: known ? "builder" : null, work_type: known ? "fix" : null,
			eligible_lines: 10, rewritten_lines: 1, reverted_lines: 0, uncertain_lines: known ? 0 : 10 }]);
		assert.deepEqual(durabilityView(value, at), durabilityView(reduceDurability(state, [], [], at), at));
	}
});

test("CP0060-8: random history and evidence replay identically at every clock step from 0 to 70 days", () => {
	const seed = 0x5eed;
	let random = seed;
	const next = () => (random = (random * 1664525 + 1013904223) >>> 0);
	const time = (days: number) => new Date(Date.UTC(2026, 9, 1, 12) + days * 86_400_000).toISOString();
	const history: DurabilityHistory[] = [];
	const integrations: DurabilityIntegration[] = [];
	const attribution: DurabilityAttribution[] = [];
	let parent: string | null = null;
	for (let index = 0; index < 6; index++) {
		const sha = index.toString(16).padStart(40, "0");
		const path = `src/${index}.ts`;
		const day = index * 4;
		const count = 1 + next() % 5;
		history.push({ commit: sha, parent, integrated_at: time(day), paths: { [path]: { current: Array.from({ length: count }, (_, line) => `line-${line}`).join("\n") + "\n" } } });
		parent = sha;
		if (index === 5 || index > 0 && next() % 3 !== 0) {
			const work = `CP-${index}`;
			integrations.push({ commit: sha, work_id: work, integrated_at: time(day + next() % 12), revision: `r-${index}`, accepted: true });
			if (next() % 2 === 0) {
				attribution.push({ commit: sha, work_id: work, agent_definition: "builder", work_type: "fix", revision: `a-${index}`, accepted: true });
				if (next() % 3 === 0) attribution.push({ commit: sha, work_id: work, agent_definition: "human", work_type: "fix", revision: `b-${index}`, accepted: true });
			}
		}
	}
	const selected = 1 + next() % 5;
	const selectedPath = `src/${selected}.ts`;
	const old = history[selected]?.paths?.[selectedPath]?.current;
	assert.ok(old);
	const lines = old.split("\n").filter(Boolean);
	const current = lines.slice(1).join("\n") + (lines.length > 1 ? "\n" : "");
	history.push({ commit: "f".repeat(40), parent, integrated_at: time(26),
		paths: { [selectedPath]: { old, current, hunks: [{ oldStart: 1, oldCount: 1, newStart: 0, newCount: 0 }] } } });
	const full = advanceDurability(null, history);
	let warm = structuredClone(full);
	const affected = new Set([...integrations, ...attribution].map((item) => item.commit));
	for (let day = 0; day <= 70; day++) {
		const asOf = time(day);
		const open = new Set(Object.values(warm.open_lines).flatMap((lines) => lines.map((line) => line.origin_commit)));
		if (warm.as_of && [...affected].some((sha) => !warm.commits[sha] || !open.has(sha))) warm = structuredClone(full);
		const actual = durabilityView(reduceDurability(warm, integrations, attribution, asOf), asOf);
		const cold = durabilityView(reduceDurability(full, integrations, attribution, asOf), asOf);
		assert.deepEqual(actual, cold, `seed=${seed} day=${day}`);
		warm = retainDurability(trimDurabilityLineage({ ...warm, as_of: asOf }, asOf), asOf);
		warm = JSON.parse(JSON.stringify(warm));
	}
});
