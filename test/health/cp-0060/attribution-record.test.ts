import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { boardCommand } from "../../../dist/commands/board.js";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { durabilityInputs } from "../../../dist/verify/durability-history.js";
import { advanceDurability, durabilityView, reduceDurability } from "../../../dist/verify/durability.js";
import { tmpRepo, type TemporaryRepository } from "../../helpers/tmpRepo.ts";

const at = "2026-12-08T12:00:00Z";
const origin = "2026-10-20T12:00:00Z";
const agent = "builder@sha256:" + "b".repeat(64);

function record(commit: string, overrides: Record<string, unknown> = {}) {
	const { revision, ...rest } = overrides;
	const payload = { schema_version: 1, integration_commit: commit, work: "CP-0001", work_type: "fix", agent_definition: agent,
		supersedes: null, accepted: true, roles: { selection: null, authorship: "agent", review: null, authorization: null, release: null },
		changed_after_result: null, human_edits: null, ...rest };
	return { ...payload, revision: typeof revision === "string" ? revision : "sha256:" + sha256(jcs(payload)) };
}

function publish(repo: TemporaryRepository, files: Record<string, string>) {
	const blob = (value: string) => repo.git(["hash-object", "-w", "--stdin"], value).trim();
	const tree = (entries: Array<[string, string, string, string]>) =>
		repo.git(["mktree"], entries.length ? entries.map(([mode, kind, object, name]) => `${mode} ${kind} ${object}\t${name}`).join("\n") + "\n" : "").trim();
	const root = new Map<string, Array<[string, string, string, string]>>();
	for (const [name, value] of Object.entries(files)) {
		const parts = name.split("/");
		const file = parts.pop();
		assert.ok(file);
		const directory = parts.join("/");
		const entries = root.get(directory) ?? [];
		entries.push(["100644", "blob", blob(value), file]);
		root.set(directory, entries);
	}
	const build = (prefix: string): string => {
		const entries = root.get(prefix) ?? [];
		const children = [...new Set([...root.keys()].filter((name) => name.startsWith(prefix ? `${prefix}/` : "") && name !== prefix)
			.map((name) => (prefix ? name.slice(prefix.length + 1) : name).split("/")[0]))];
		for (const child of children) {
			const directory = prefix ? `${prefix}/${child}` : child;
			entries.push(["040000", "tree", build(directory), child]);
		}
		return tree(entries);
	};
	const previous = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/tenet/records"], { cwd: repo.path, encoding: "utf8" });
	const tip = repo.git(["commit-tree", build(""), ...(previous.status === 0 ? ["-p", previous.stdout.trim()] : []), "-m", "records"]).trim();
	repo.git(["update-ref", "refs/tenet/records", tip]);
}

async function fixture(t: import("node:test").TestContext) {
	const repo = await tmpRepo("durability-attribution-record");
	t.after(repo.cleanup);
	await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\nareas: {source: {paths: [\"src/**\"]}}\n");
	await repo.write("src/a.ts", "one\n"); repo.git(["add", "."]);
	assert.equal(spawnSync("git", ["commit", "-qm", "origin"], { cwd: repo.path, env: { ...process.env,
		GIT_AUTHOR_DATE: origin, GIT_COMMITTER_DATE: origin } }).status, 0);
	return { repo, commit: repo.git(["rev-parse", "HEAD"]).trim() };
}

function context(cwd: string, json = true, stdout = { write: (_value: string) => undefined }) {
	return { args: [], options: { "--durability": true }, cwd, json, quiet: false, verbose: false, offline: false,
		stdin: process.stdin, stdout, stderr: { write: () => undefined }, now: () => new Date(at) };
}

test("CP0060: attribution records are read from their integration-commit path, not work events", async (t) => {
	const { repo, commit } = await fixture(t);
	const id = "01JDF000000000000000000099";
	const event = { id, prev: [], type: "attribution", work: "CP-0001", data: { commit, accepted: true, agent_definition: "wrong", revision: "old" } };
	publish(repo, { [`attribution/${commit}.json`]: JSON.stringify(record(commit)),
		[`works/CP-0001/events/${id}.json`]: JSON.stringify(event) });
	const inputs = await durabilityInputs(repo.path);
	assert.equal(inputs.attribution.length, 1);
	assert.equal(inputs.attribution[0]?.agent_definition, agent);
	assert.equal(inputs.attribution[0]?.work_id, "CP-0001");
	const result = await boardCommand.run(context(repo.path));
	assert.ok(result && typeof result === "object" && "result" in result);
	const value = result.result as { unknown_author_commits: number; cohorts: Array<{ agent_definition: string | null }> };
	assert.equal(value.unknown_author_commits, 0);
	assert.equal(value.cohorts[0]?.agent_definition, agent);
});

test("CP0060: missing, unreadable and conflicting attribution records remain unknown", async (t) => {
	const { repo, commit } = await fixture(t);
	for (const raw of [undefined, "{broken", JSON.stringify(record(commit, { integration_commit: "b".repeat(40) })),
		JSON.stringify(record(commit, { accepted: false })), JSON.stringify(record(commit, { revision: "wrong" }))]) {
		publish(repo, raw === undefined ? {} : { [`attribution/${commit}.json`]: raw });
		const result = await boardCommand.run(context(repo.path));
		assert.ok(result && typeof result === "object" && "result" in result);
		const value = result.result as { unknown_author_commits: number; cohorts: Array<{ agent_definition: string | null }> };
		assert.equal(value.unknown_author_commits, 1);
		assert.equal(value.cohorts[0]?.agent_definition, null);
	}
});

test("CP0060: board plainly reports unknown author commits and accepts a known agent with null work type", async (t) => {
	const { repo, commit } = await fixture(t);
	let text = "";
	await boardCommand.run(context(repo.path, false, { write: (value) => { text += value; } }));
	assert.match(text, /1 commit has no known author/i);
	publish(repo, { [`attribution/${commit}.json`]: JSON.stringify(record(commit, { work_type: null })) });
	const result = await boardCommand.run(context(repo.path));
	assert.ok(result && typeof result === "object" && "result" in result);
	const value = result.result as { unknown_author_commits: number; cohorts: Array<{ agent_definition: string | null; work_type: string | null }> };
	assert.equal(value.unknown_author_commits, 0);
	assert.equal(value.cohorts[0]?.agent_definition, agent);
	assert.equal(value.cohorts[0]?.work_type, null);
});

test("CP0060: a valid attribution supersession chain is accepted and competing history stays unknown", async (t) => {
	const { repo, commit } = await fixture(t);
	const first = record(commit);
	publish(repo, { [`attribution/${commit}.json`]: JSON.stringify(first) });
	const second = record(commit, { supersedes: first.revision, agent_definition: "human@sha256:" + "c".repeat(64) });
	publish(repo, { [`attribution/${commit}.json`]: JSON.stringify(second) });
	const chain = await durabilityInputs(repo.path);
	assert.equal(chain.attribution.length, 2);
	const accepted = await boardCommand.run(context(repo.path));
	assert.ok(accepted && typeof accepted === "object" && "result" in accepted);
	assert.equal((accepted.result as { unknown_author_commits: number }).unknown_author_commits, 0);
	const competing = record(commit, { agent_definition: "other@sha256:" + "d".repeat(64) });
	publish(repo, { [`attribution/${commit}.json`]: JSON.stringify(competing) });
	const conflict = await boardCommand.run(context(repo.path));
	assert.ok(conflict && typeof conflict === "object" && "result" in conflict);
	assert.equal((conflict.result as { unknown_author_commits: number }).unknown_author_commits, 1);
});

test("CP0060: an unknown line count still reports the commit's unknown author", () => {
	const sha = "a".repeat(40);
	const state = advanceDurability(null, [{ commit: sha, parent: null, integrated_at: origin }]);
	state.commits[sha]!.added_lines = null;
	assert.equal(durabilityView(reduceDurability(state, [], [], at), at).unknown_author_commits, 1);
});
