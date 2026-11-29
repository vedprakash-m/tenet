import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import { markChangedRecords, publishBoard } from "../../../dist/commands/board.js";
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

function writeOutput(lines: string[], value: string | Uint8Array): unknown {
	lines.push(String(value));
	return true;
}
