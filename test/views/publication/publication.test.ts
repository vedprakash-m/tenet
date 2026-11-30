import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import {
	applySince,
	markChangedRecords,
	publishBoard,
} from "../../../dist/commands/board.js";
import type { Board } from "../../../dist/types/generated.js";
import { projectBoard } from "../../../dist/views/board.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

test("board help advertises --since", async () => {
	const output: string[] = [];
	const code = await run(["board", "--help"], {
		stdout: { write: (value) => writeOutput(output, value) },
		stderr: { write: () => undefined },
	});
	assert.equal(code, 0);
	assert.match(output.join(""), /tenet board .*--since <ref>/);
	assert.match(output.join(""), /--since <ref>/);
});

test("publication writes both generated views without staging them", async (t) => {
	const repository = await tmpRepo("board-publish");
	t.after(repository.cleanup);
	const board: Board = projectBoard(
		{ repository: path.basename(repository.path), branch: "main", rev: "9f3c2e1" },
		"2026-11-23T16:00:00Z",
	);
	const published = await publishBoard(repository.path, board);
	assert.deepEqual(published, ["now.md", "now.html"]);
	assert.match(
		await readFile(path.join(repository.path, "now.md"), "utf8"),
		/No active work items\./,
	);
	assert.match(
		await readFile(path.join(repository.path, "now.html"), "utf8"),
		/^<!doctype html>/,
	);
	assert.equal(repository.git(["status", "--short"]).trim(), "?? now.html\n?? now.md");
});

test("board refuses offline fetch and invalid since refs with usage codes", async (t) => {
	const repository = await tmpRepo("board-command-errors");
	t.after(repository.cleanup);
	await repository.write(
		"tenet.yaml",
		`${JSON.stringify(
			{
				standard: "0.1.0-alpha.0",
				kit_path: "kit",
				paths: { records: "tenet" },
				level: "observe",
				specs: { id_prefix: "R", documents: [] },
				owners: [],
			},
			null,
			2,
		)}\n`,
	);
	repository.git(["add", "."]);
	repository.git(["commit", "-m", "fixture"]);

	const stdout: string[] = [];
	const offline = await run(["board", "--fetch", "--offline", "--json"], {
		cwd: repository.path,
		stdout: { write: (value) => writeOutput(stdout, value) },
		stderr: { write: () => undefined },
	});
	assert.equal(offline, 3);
	assert.match(stdout.join(""), /TN-ENV-OFFLINE/);

	stdout.length = 0;
	const invalid = await run(
		["board", "--since", "refs/heads/does-not-exist", "--json"],
		{
			cwd: repository.path,
			stdout: { write: (value) => writeOutput(stdout, value) },
			stderr: { write: () => undefined },
		},
	);
	assert.equal(invalid, 2);
	assert.match(stdout.join(""), /TN-USAGE-REF/);
});

test("since marks exact work and request identities from records-ref paths", () => {
	const snapshot = {
		works: [
			{ id: "pr-8" },
			{ id: "pr-80" },
		],
		decision_queue: [
			{ request_id: "sha256:abc" },
			{ request_id: "sha256:abc-longer" },
		],
		review_queue: [{ work: "pr-8" }, { work: "pr-80" }],
	};
	markChangedRecords(
		snapshot,
		new Set([
			"works/pr-8/events/event-1.json",
			"decisions/requests/abc.json",
		]),
	);
	assert.deepEqual(snapshot.works, [
		{ id: "pr-8", changed_since: true, changed_since_rev: true },
		{ id: "pr-80", changed_since: false, changed_since_rev: false },
	]);
	assert.deepEqual(snapshot.decision_queue, [
		{
			request_id: "sha256:abc",
			changed_since: true,
			changed_since_rev: true,
		},
		{
			request_id: "sha256:abc-longer",
			changed_since: false,
			changed_since_rev: false,
		},
	]);
	assert.deepEqual(snapshot.review_queue, [
		{ work: "pr-8", changed_since: true, changed_since_rev: true },
		{ work: "pr-80", changed_since: false, changed_since_rev: false },
	]);
});

test("since uses the records ref boundary for orphan histories", async (t) => {
	const repository = await tmpRepo("board-since-orphan");
	t.after(repository.cleanup);
	await repository.write("tenet.yaml", "{}\n");
	await repository.write("tenet/spec.md", "before\n");
	repository.git(["add", "."]);
	repository.git(["commit", "-m", "main boundary"]);
	const since = repository.git(["rev-parse", "HEAD"]).trim();
	const boundary = Number(
		repository.git(["show", "-s", "--format=%ct", since]).trim(),
	);

	await repository.write("works/pr-before/events/before.json", "{}\n");
	await repository.write("decisions/requests/request-before.json", "{}\n");
	repository.git(["add", "."]);
	const beforeTree = repository.git(["write-tree"]).trim();
	const beforeCommit = commitTreeAt(
		repository.path,
		beforeTree,
		undefined,
		boundary - 60,
		"records before boundary",
	);
	repository.git(["update-ref", "refs/tenet/records", beforeCommit]);

	await repository.write("works/pr-after/events/after.json", "{}\n");
	await repository.write("decisions/requests/request-after.json", "{}\n");
	repository.git(["add", "."]);
	const afterTree = repository.git(["write-tree"]).trim();
	const afterCommit = commitTreeAt(
		repository.path,
		afterTree,
		beforeCommit,
		boundary + 60,
		"records after boundary",
	);
	repository.git(["update-ref", "refs/tenet/records", afterCommit]);

	const snapshot = {
		works: [{ id: "pr-before" }, { id: "pr-after" }],
		decision_queue: [
			{ request_id: "request-before" },
			{ request_id: "request-after" },
		],
		review_queue: [{ work: "pr-before" }, { work: "pr-after" }],
		specs: [],
	};
	await applySince(snapshot, repository.path, since);
	assert.deepEqual(snapshot.works, [
		{ id: "pr-before", changed_since: false, changed_since_rev: false },
		{ id: "pr-after", changed_since: true, changed_since_rev: true },
	]);
	assert.deepEqual(snapshot.decision_queue, [
		{
			request_id: "request-before",
			changed_since: false,
			changed_since_rev: false,
		},
		{
			request_id: "request-after",
			changed_since: true,
			changed_since_rev: true,
		},
	]);

	const onlyAfter = commitTreeAt(
		repository.path,
		afterTree,
		undefined,
		boundary + 60,
		"records without baseline",
	);
	repository.git(["update-ref", "refs/tenet/records", onlyAfter]);
	const allChanged = {
		works: [{ id: "pr-before" }, { id: "pr-after" }],
		decision_queue: [
			{ request_id: "request-before" },
			{ request_id: "request-after" },
		],
		specs: [],
	};
	await applySince(allChanged, repository.path, since);
	assert.ok(
		allChanged.works?.every(
			(work) => work.changed_since === true && work.changed_since_rev === true,
		),
	);
	assert.ok(
		allChanged.decision_queue?.every(
			(row) =>
				typeof row !== "string" &&
				row.changed_since === true &&
				row.changed_since_rev === true,
		),
	);
});

function commitTreeAt(
	cwd: string,
	tree: string,
	parent: string | undefined,
	epoch: number,
	message: string,
): string {
	const date = `@${epoch} +0000`;
	const result = spawnSync(
		"git",
		[
			"commit-tree",
			tree,
			...(parent ? ["-p", parent] : []),
			"-m",
			message,
		],
		{
			cwd,
			encoding: "utf8",
			env: {
				...process.env,
				GIT_AUTHOR_DATE: date,
				GIT_COMMITTER_DATE: date,
			},
			shell: false,
			windowsHide: true,
		},
	);
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

function writeOutput(lines: string[], value: string | Uint8Array): unknown {
	lines.push(String(value));
	return true;
}
