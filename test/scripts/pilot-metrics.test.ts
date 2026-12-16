import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const script = fileURLToPath(
	new URL("../../scripts/pilot-metrics.mjs", import.meta.url),
);

test("pilot metrics reduce records deterministically without writing", async () => {
	const repo = await tmpRepo("pilot-metrics");
	try {
		const board = {
			schema_version: 1,
			flow_window_days: 30,
			work_outcomes: [
				{
					work: "quick-1",
					lane: "quick",
					endpoint: "checked",
					created_at: "2026-11-30T12:00:00Z",
					verified_at: "2026-12-01T12:00:00Z",
					autonomy: true,
				},
				{
					work: "careful-1",
					lane: "careful",
					endpoint: "integrated",
					lead_time_hours: 6,
					verified_at: "2026-12-02T12:00:00Z",
					attribution: {
						selection: "agent",
						authorship: "agent",
						review: "agent",
						authorization: "agent",
						release: "agent",
						human_edits: 0,
					},
				},
				{
					work: "express-1",
					lane: "express",
					endpoint: "checked",
					lead_time_hours: 10,
					verified_at: "2026-12-03T12:00:00Z",
					attribution: {
						selection: "agent",
						authorship: "agent",
						review: "person",
						authorization: "agent",
						release: "agent",
						human_edits: 0,
					},
				},
				{
					work: "ignored",
					lane: "quick",
					endpoint: "accepted-without-verification",
					lead_time_hours: 1,
					verified_at: "2026-12-04T12:00:00Z",
				},
				{
					work: "quick-1",
					lane: "quick",
					endpoint: "checked",
					lead_time_hours: 99,
					verified_at: "2026-12-05T12:00:00Z",
					autonomy: false,
				},
			],
			decisions: [
				{
					request_id: "decision-1",
					work: "quick-1",
					actor: "ved",
					accepted: true,
					presented_at: "2026-12-01T00:00:00Z",
					accepted_answer_at: "2026-12-01T02:00:00Z",
				},
				{
					id: "decision-2",
					work: "careful-1",
					actor: "ved",
					status: "accepted",
					presentation_at: "2026-12-02T00:00:00Z",
					answered_at: "2026-12-02T04:00:00Z",
				},
			],
			cp0049_decisions: [
				{
					id: "decision-3",
					kind: "approve",
					target: "express-1/AB-1",
					actor: "ved",
				},
			],
		};
		await repo.write("board/board.json", `${JSON.stringify(board, null, 2)}\n`);
		repo.git(["add", "board/board.json"]);
		repo.git(["commit", "-m", "Pilot records"]);
		repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
		const head = repo.git(["rev-parse", "HEAD"]).trim();
		const committedAt = repo.git(["show", "-s", "--format=%cI", "HEAD"]).trim();
		const status = repo.git(["status", "--porcelain"]);

		const child = run(repo.path, ["--as-of", "2026-12-15T00:00:00Z"]);
		assert.equal(child.status, 0, child.stderr);
		const output = JSON.parse(child.stdout);
		assert.deepEqual(output.v_h1.verified_changes, {
			value: 3,
			unit: "changes",
			sample_size: 3,
			by_lane: { quick: 1, careful: 1, deep: 0, express: 1 },
		});
		assert.deepEqual(output.v_m3.lead_time_hours.overall, {
			median: { value: 10, unit: "hours", sample_size: 3 },
			p85: { value: 24, unit: "hours", sample_size: 3 },
		});
		assert.deepEqual(output.v_m3.lead_time_hours.by_lane.quick, {
			median: { value: 24, unit: "hours", sample_size: 1 },
			p85: { value: 24, unit: "hours", sample_size: 1 },
		});
		assert.deepEqual(output.v_m6.human_decisions, {
			value: 3,
			unit: "decisions",
			sample_size: 3,
			per_verified_change: {
				value: 1,
				unit: "decisions/change",
				sample_size: 3,
			},
		});
		assert.deepEqual(output.v_m6.decision_wait_hours, {
			median: { value: 2, unit: "hours", sample_size: 2 },
			p85: { value: 4, unit: "hours", sample_size: 2 },
		});
		assert.deepEqual(output.v_m9.autonomy_share, {
			value: 66.7,
			unit: "percent",
			sample_size: 3,
		});
		assert.equal(output.records.tip, head);
		assert.equal(JSON.parse(run(repo.path).stdout).as_of, committedAt);
		assert.equal(
			run(repo.path, ["--as-of", "2026-12-15T00:00:00Z"]).stdout,
			child.stdout,
		);
		assert.equal(repo.git(["rev-parse", "HEAD"]).trim(), head);
		assert.equal(repo.git(["status", "--porcelain"]), status);
		const persisted = await readFile(
			path.join(repo.path, "board", "board.json"),
			"utf8",
		);
		assert.equal(persisted, `${JSON.stringify(board, null, 2)}\n`);
	} finally {
		await repo.cleanup();
	}
});

test("pilot metrics fail when the records board is unavailable", async () => {
	const repo = await tmpRepo("pilot-metrics-missing");
	try {
		await repo.write("README.md", "no records\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial"]);
		const child = run(repo.path);
		assert.notEqual(child.status, 0);
		assert.equal(child.stdout, "");
		assert.match(child.stderr, /records (?:ref|board)|rev-parse/i);
	} finally {
		await repo.cleanup();
	}
});

function run(cwd: string, args: string[] = []) {
	return spawnSync(process.execPath, [script, "--cwd", cwd, ...args], {
		cwd,
		encoding: "utf8",
		shell: false,
		windowsHide: true,
	});
}
