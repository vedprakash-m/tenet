import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import { serveMcp } from "../../../dist/mcp/index.js";
import { reconstructWork } from "../../../dist/views/reconstruction.js";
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
	assert.equal(code, 0, output.join(""));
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

test("board --fetch makes merged authorization and proof reachable in a fresh clone", async (t) => {
	const publisher = await tmpRepo("board-fetch-publisher");
	t.after(publisher.cleanup);
	await publisher.write(
		"tenet.yaml",
		`${JSON.stringify(
			{
				standard: "0.1.0-alpha.0",
				paths: { records: "tenet" },
				level: "observe",
				specs: { id_prefix: "R", documents: [] },
				owners: [{ id: "ved", name: "Ved", roles: ["owner"] }],
			},
			null,
			2,
		)}\n`,
	);
	publisher.git(["checkout", "-b", "main"]);
	publisher.git(["add", "."]);
	publisher.git(["commit", "-qm", "fixture main"]);
	const head = publisher.git(["rev-parse", "HEAD"]).trim();
	const remote = path.join(publisher.path, "origin.git");
	const bare = spawnSync("git", ["clone", "--quiet", "--bare", publisher.path, remote], {
		encoding: "utf8",
		windowsHide: true,
	});
	assert.equal(bare.status, 0, bare.stderr);
	publisher.git(["remote", "add", "origin", remote]);

	const evaluation = "CP-0022-144";
	const proofPath = `proof/pr-144/${evaluation}/491-1.json`;
	await publisher.write(
		"board/board.json",
		`${JSON.stringify({
			items: [
				{
					id: "pr-144",
					title: "CP-0022 reference agent cards",
					lane: "careful",
					station: "close",
					status: "done",
					branch: "mai/cp-0022",
					age: null,
					depends_on: [],
					replay: { tested_revision: head },
					lease: null,
					next_actions: [],
					claims: {
						applicable: ["R-012", "R-013", "R-015"],
						satisfied: ["R-012", "R-013", "R-015"],
						waived: [],
						unsatisfied: [],
					},
					guarantee: "advisory",
					cost: { amount: null, unit: null, status: "unavailable", source: null },
				},
			],
			decision_queue: [
				{
					request_id: "approve-pr-144",
					work: "pr-144",
					target: head,
					decision_kind: "approve",
					actor_eligible: false,
				},
			],
			review_queue: [
				{
					work: "pr-144",
					judge: "independent-reviewer",
					round: 1,
					status: "complete",
					requires_human: true,
				},
			],
			work_outcomes: [
				{
					work: "pr-144",
					lane: "careful",
					created_at: "2026-12-09T12:00:00Z",
					verified_at: "2026-12-09T16:30:20Z",
					endpoint: "integrated",
					claims_satisfied: true,
				},
			],
		})}\n`,
	);
	await publisher.write(
		"decisions/requests/approve-pr-144.json",
		`${JSON.stringify({
			schema_version: 1,
			id: "approve-pr-144",
			work: "pr-144",
			target: head,
			decision_kind: "approve",
			actor_eligible: false,
		})}\n`,
	);
	await publisher.write(
		"decisions/accepted/approve-pr-144.json",
		`${JSON.stringify({
			schema_version: 1,
			request_id: "approve-pr-144",
			work: "pr-144",
			kind: "approve",
			actor: "ved",
			recorded: "forge",
			tested_revision: head,
			accepted_at: "2026-12-09T16:30:20Z",
		})}\n`,
	);
	await publisher.write(
		proofPath,
		`${JSON.stringify({
			schema_version: 1,
			evaluation_id: evaluation,
			work: "pr-144",
			tested_revision: head,
			tested: {
				commit: head,
				kind: "head",
				head,
				base: head,
			},
			conclusion: "success",
			checks: {
				expected: 4,
				executed: 4,
				passing: 4,
				red_team: 29,
			},
			tests: {
				report: "ok",
				total: 4,
				passed: 4,
				failed: 0,
				skipped: 0,
				failing: [],
			},
			claims: ["R-012", "R-013", "R-015"],
			degraded: [],
			badge: "advisory",
		})}\n`,
	);
	await publisher.write(
		"proof/pr-144/latest",
		`${JSON.stringify({
			id: "491",
			attempt: 1,
			startedAt: "2026-12-09T16:00:00Z",
			evaluation_id: evaluation,
		})}\n`,
	);
	const observationPath =
		"observations/pr-144/1111111111111111111111111111111111111111111111111111111111111111.json";
	await publisher.write(
		observationPath,
		`${JSON.stringify({
			kind: "decision-observation",
			schema_version: 1,
			data: {
				decision: {
					kind: "approve",
					actor: "ved",
					target: head,
					subject: { kind: "change", digest: head },
					request_id: "sha256:approve-pr-144",
					evaluation_id: evaluation,
					proof: { strength: "forge-verified", via: "review", policy_revision: "base" },
				},
				observation: {
					created_at: "2026-12-09T16:30:20Z",
					reviewed_commit: head,
					state: "approved",
				},
				repository: "fixture/project",
				pr: 144,
				source_kind: "pull_request_review",
			},
		})}\n`,
	);
	await publisher.write(
		"decisions/requests/approve-pr-144.json",
		`${JSON.stringify({
			request_id: "approve-pr-144",
			repository: "fixture/project",
			work: "pr-144",
			target: head,
			evaluation_id: evaluation,
			allowed_actors: ["ved"],
		})}\n`,
	);
	publisher.git(["add", "."]);
	const recordsTree = publisher.git(["write-tree"]).trim();
	const recordsTip = publisher.git([
		"commit-tree",
		recordsTree,
		"-m",
		"tenet: merged PR proof fixture",
	]).trim();
	publisher.git(["update-ref", "refs/tenet/records", recordsTip]);
	publisher.git(["push", "origin", "refs/tenet/records:refs/tenet/records"]);

	const clonePath = path.join(publisher.path, "consumer");
	const cloned = spawnSync("git", ["clone", "--quiet", remote, clonePath], {
		encoding: "utf8",
		windowsHide: true,
	});
	assert.equal(cloned.status, 0, cloned.stderr);
	const before = spawnSync("git", ["rev-parse", "--verify", "refs/tenet/records"], {
		cwd: clonePath,
		encoding: "utf8",
		windowsHide: true,
	});
	assert.notEqual(before.status, 0);

	const output: string[] = [];
	const code = await run(["board", "--fetch", "--json"], {
		cwd: clonePath,
		stdout: { write: (value) => writeOutput(output, value) },
		stderr: { write: () => undefined },
	});
	assert.equal(code, 0);
	const board = JSON.parse(output.join("")) as {
		result: {
			read: { records: string | null };
			items: Array<{ id: string; claims: { satisfied: string[] } }>;
			decision_queue: Array<{ request_id: string; target: string }>;
			flow: { verified_per_week_by_lane: { value: { careful: number } } };
		};
	};
	assert.equal(board.result.read.records, recordsTip);
	assert.equal(board.result.items.find(({ id }) => id === "pr-144")?.claims.satisfied.length, 3);
	assert.equal(board.result.decision_queue[0]?.target, head);
	assert.equal(board.result.flow.verified_per_week_by_lane.value.careful > 0, true);

	const accepted = spawnSync(
		"git",
		["show", "refs/tenet/records:decisions/accepted/approve-pr-144.json"],
		{ cwd: clonePath, encoding: "utf8", windowsHide: true },
	);
	assert.equal(accepted.status, 0, accepted.stderr);
	assert.equal(JSON.parse(accepted.stdout).tested_revision, head);
	const proof = spawnSync("git", ["show", `refs/tenet/records:${proofPath}`], {
		cwd: clonePath,
		encoding: "utf8",
		windowsHide: true,
	});
	assert.equal(proof.status, 0, proof.stderr);
	const parsedProof = JSON.parse(proof.stdout);
	assert.equal(parsedProof.tested_revision, head);
	assert.deepEqual(parsedProof.checks, {
		expected: 4,
		executed: 4,
		passing: 4,
		red_team: 29,
	});

	await reconstructWork(clonePath, "pr-144");
	const mcpOutput: string[] = [];
	await serveMcp({
		cwd: clonePath,
		stdin: Readable.from([`${JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "tenet_reconstruct",
				arguments: { work: "pr-144" },
			},
		})}\n`]),
		stdout: { write: (value: string | Uint8Array) => mcpOutput.push(String(value)) },
		stderr: { write: () => undefined },
	});
	const mcpResponse = JSON.parse(mcpOutput.join("")) as {
		result?: { structuredContent: {
			authorization: { state: string; actor: string; tested_revision: string };
			checks: { state: string; total: number; passed: number; failed: number };
			disposition: { may_proceed: boolean; reason: string };
			unknowns: unknown[];
		} };
		error?: { message: string };
	};
	assert.ok(mcpResponse.result, mcpResponse.error?.message ?? mcpOutput.join(""));
	const reconstructed = mcpResponse.result.structuredContent;
	assert.equal(reconstructed.authorization.state, "authorized");
	assert.equal(reconstructed.authorization.actor, "ved");
	assert.equal(reconstructed.authorization.tested_revision, head);
	assert.equal(reconstructed.checks.state, "passed");
	assert.equal(reconstructed.checks.total, 4);
	assert.equal(reconstructed.checks.passed, 4);
	assert.equal(reconstructed.checks.failed, 0);
	assert.equal(reconstructed.disposition.may_proceed, true);
	assert.deepEqual(reconstructed.unknowns, []);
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
