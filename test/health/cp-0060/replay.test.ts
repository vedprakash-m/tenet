import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { advanceDurability, canonicalDurability, durabilityView, emptyDurabilityState, reduceDurability,
	type DurabilityAttribution, type DurabilityCohortInput, type DurabilityIntegration } from "../../../dist/verify/durability.js";
import { readDurabilityHistory } from "../../../dist/verify/durability-history.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const origin = "2026-10-20T12:00:00Z";
const commit = "a".repeat(40);
const file = "src/a.ts";
const known = () => advanceDurability(null, [{ commit, parent: null, integrated_at: origin, work_id: "CP-0001",
	agent_definition: "builder", work_type: "fix", paths: { [file]: { current: "one\n" } } }]);

type Evidence = { kind: "integration"; value: DurabilityIntegration } | { kind: "attribution"; value: DurabilityAttribution };

function permutations<T>(items: T[]): T[][] {
	if (items.length === 0) return [[]];
	return items.flatMap((item, index) => permutations(items.filter((_, position) => position !== index)).map((tail) => [item, ...tail]));
}

function split(evidence: Evidence[]) {
	return {
		integrations: evidence.filter((item) => item.kind === "integration").map((item) => item.value),
		attribution: evidence.filter((item) => item.kind === "attribution").map((item) => item.value),
	};
}

test("CP0060-4: Git-read origins accept matching integration and attribution for the same work", async (t) => {
	const repo = await tmpRepo("durability-git-work");
	t.after(repo.cleanup);
	await repo.write(file, "one\n"); repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", "base"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: origin, GIT_COMMITTER_DATE: origin } }).status, 0);
	const sha = repo.git(["rev-parse", "HEAD"]).trim();
	const state = await readDurabilityHistory({ cwd: repo.path, head: sha });
	assert.equal(state.commits[sha]?.work_id, null);
	const value = reduceDurability(state, [{ commit: sha, work_id: "CP-0001", integrated_at: origin, revision: "r1", accepted: true }],
		[{ commit: sha, work_id: "CP-0001", agent_definition: "builder", work_type: "fix", revision: "a", accepted: true }], at);
	assert.equal(value.state.commits[sha]?.work_id, "CP-0001");
	assert.deepEqual(value.gaps, []);
	assert.equal(durabilityView(value, at).status, "holding");
	assert.deepEqual(value.cohorts, [{ agent_definition: "builder", work_type: "fix", eligible_lines: 1, rewritten_lines: 0, reverted_lines: 0, uncertain_lines: 0 }]);
});

test("CP0060-4: an unrelated attribution revision cannot hide a cycle", () => {
	const state = known();
	const a = { commit, work_id: "CP-0001", agent_definition: "builder", revision: "a", supersedes: "b" };
	const b = { commit, work_id: "CP-0001", agent_definition: "human", revision: "b", supersedes: "a" };
	const c = { commit, work_id: "CP-0001", agent_definition: "builder", revision: "c" };
	for (const revisions of [[a, b, c], [c, a, b], [b, c, a]]) {
		const value = reduceDurability(state, [], revisions, at);
		assert.equal(value.state.commits[commit]?.attribution_revision, null);
		assert.equal(value.gaps.some((gap) => gap.reason === "attribution-conflict"), true);
		assert.equal(durabilityView(value, at).status, "incomplete");
	}
	const cycle = reduceDurability(state, [], [a, b], at);
	const disconnected = reduceDurability(JSON.parse(JSON.stringify(cycle.state)), [], [c], at);
	assert.equal(disconnected.state.commits[commit]?.attribution_revision, null);
	assert.equal(disconnected.gaps.some((gap) => gap.reason === "attribution-conflict"), true);
});

test("CP0060-4: final receipts clear a warm replay gap exactly like cold replay", () => {
	const state = known();
	const r1 = { commit, work_id: "CP-0001", integrated_at: origin, revision: "r1", accepted: true };
	const r2 = { commit, work_id: "CP-0001", integrated_at: "2026-11-01T12:00:00Z", revision: "r2", supersedes: "r1", accepted: true };
	const warm = reduceDurability(state, [r2], [], at);
	assert.equal(warm.gaps.some((gap) => gap.reason === "lineage-unavailable"), true);
	const finalWarm = reduceDurability(JSON.parse(JSON.stringify(warm.state)), [r1, r2], [], at);
	const cold = reduceDurability(state, [r1, r2], [], at);
	assert.deepEqual(finalWarm.gaps, []);
	assert.equal(finalWarm.state.commits[commit]?.integrated_at, r2.integrated_at);
	assert.equal(canonicalDurability(finalWarm), canonicalDurability(cold));
	assert.equal(canonicalDurability(reduceDurability(finalWarm.state, [r1, r2], [], at)), canonicalDurability(cold));
	assert.equal(durabilityView(finalWarm, at).status, "holding");
	const competing = { ...r1, revision: "r3" };
	const unresolved = reduceDurability(warm.state, [r1, r2, competing], [], at);
	assert.equal(unresolved.gaps.some((gap) => gap.reason === "lineage-unavailable"), true);
});

test("CP0060-4: all existing durability fixture cases have identical warm and cold canonical replay", async () => {
	const root = path.resolve("pkg/conformance/health-cp-0060");
	const folders = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	assert.ok(folders.length >= 13);
	for (const folder of folders) {
		const input: { as_of: string; cohorts: DurabilityCohortInput[];
			rewrites?: Array<{ line: number; origin_commit: string; rewritten_at: string; old_path?: string; path?: string }>;
			reverts?: Array<{ line: number; origin_commit: string; reverted_at: string }>;
		} = JSON.parse(await readFile(path.join(root, folder, "input.json"), "utf8"));
		const state = emptyDurabilityState();
		const integrations: DurabilityIntegration[] = [];
		const attribution: DurabilityAttribution[] = [];
		for (const cohort of input.cohorts ?? []) {
			const sha = cohort.origin_commit;
			state.commits[sha] = { integrated_at: cohort.integrated_at ?? null, time_source: cohort.integrated_at ? "git" : null,
				work_id: cohort.work_id ?? null, agent_definition: cohort.agent_definition ?? null, work_type: cohort.work_type ?? null,
				attribution_revision: cohort.attribution_revision ?? null, added_lines: cohort.open_lines?.length ?? 0 };
			if (cohort.open_lines?.length) state.open_lines[cohort.path ?? `fixture/${sha}`] = cohort.open_lines.map((line) => ({ ...line, origin_commit: sha }));
			if (cohort.integrated_at && cohort.work_id) integrations.push({ commit: sha, work_id: cohort.work_id, integrated_at: cohort.integrated_at, revision: `git-${sha}`, accepted: true });
			if (cohort.agent_definition !== null && cohort.agent_definition !== undefined && cohort.work_type && cohort.work_id) {
				attribution.push({ commit: sha, work_id: cohort.work_id, agent_definition: cohort.agent_definition, work_type: cohort.work_type,
					revision: cohort.attribution_revision ?? `fixture-${sha}`, accepted: true });
			}
			if (cohort.late_receipt_at) integrations.push({ commit: sha, work_id: cohort.work_id ?? null, integrated_at: cohort.integrated_at ?? null, revision: `receipt-${sha}`, accepted: true });
			if (cohort.late_attribution) attribution.push({ commit: sha, work_id: cohort.work_id ?? null, agent_definition: cohort.late_attribution.agent_definition,
				work_type: cohort.work_type ?? null, revision: cohort.late_attribution.attribution_revision, supersedes: cohort.late_attribution.supersedes ?? null, accepted: true });
			if (cohort.changed_lines && cohort.changed_lines > 20_000) {
				state.gaps.push({ from_commit: sha, to_commit: sha, path: cohort.path ?? `fixture/${sha}`, reason: "oversize-path", uncertain_lines: cohort.changed_lines });
			}
			if (cohort.commit_count && cohort.commit_count > 250) {
				state.gaps.push({ from_commit: sha, to_commit: sha, path: null, reason: "lineage-unavailable", uncertain_lines: null });
			}
			if (cohort.open_lines?.some((line) => line.attribution_revision && cohort.attribution_revision && line.attribution_revision !== cohort.attribution_revision)) {
				state.gaps.push({ from_commit: sha, to_commit: sha, path: null, reason: "attribution-conflict", uncertain_lines: cohort.open_lines.length });
			}
		}
		for (const rewrite of input.rewrites ?? []) {
			const target = rewrite.origin_commit;
			const line = (input.cohorts.find((cohort) => cohort.origin_commit === target)?.open_lines ?? [])
				.find((entry) => entry.line === rewrite.line);
			if (!line) continue;
			const sha = `${target}-rewrite`;
			state.commits[sha] = { integrated_at: rewrite.rewritten_at, time_source: "git", work_id: null, agent_definition: null,
				work_type: null, attribution_revision: null, added_lines: 0 };
			state.outcomes.push({ origin_commit: target, origin_path: line.origin_path ?? `fixture/${target}`, origin_line: line.line, changed_in: sha, kind: "rewritten" });
		}
		for (const revert of input.reverts ?? []) {
			const target = revert.origin_commit;
			const sha = `${target}-revert`;
			state.commits[sha] = { integrated_at: revert.reverted_at, time_source: "git", work_id: null, agent_definition: null,
				work_type: null, attribution_revision: null, added_lines: 0 };
			state.outcomes.push({ origin_commit: target, origin_path: `fixture/${target}`, origin_line: revert.line, changed_in: sha, kind: "reverted" });
		}
		const warm = reduceDurability(state, [], [], input.as_of);
		const finalWarm = reduceDurability(JSON.parse(JSON.stringify(warm.state)), integrations, attribution, input.as_of);
		const cold = reduceDurability(state, integrations, attribution, input.as_of);
		assert.equal(canonicalDurability(finalWarm), canonicalDurability(cold), folder);
		assert.equal(canonicalDurability(reduceDurability(finalWarm.state, integrations, attribution, input.as_of)), canonicalDurability(cold), folder);
		const evidence: Evidence[] = [...integrations.map((value): Evidence => ({ kind: "integration", value })),
			...attribution.map((value): Evidence => ({ kind: "attribution", value }))];
		for (const order of permutations(evidence)) {
			for (let index = 0; index <= order.length; index++) {
				const first = split(order.slice(0, index));
				const second = split(order);
				const rawCache = structuredClone(state);
				reduceDurability(rawCache, first.integrations, first.attribution, input.as_of);
				const replay = reduceDurability(JSON.parse(JSON.stringify(rawCache)), second.integrations, second.attribution, input.as_of);
				assert.equal(canonicalDurability(replay), canonicalDurability(cold), `${folder}: ${order.map((item) => item.value.revision).join(",")} @ ${index}`);
			}
		}
	}
});
