import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import test from "node:test";
import {
	projectBoard,
	renderBoard,
} from "../../../dist/views/board.js";

type Format = "json" | "markdown" | "html";

function workload() {
	const works = Array.from({ length: 500 }, (_, workIndex) => {
		const events = Array.from({ length: 20 }, (_, eventIndex) => ({
			id: `${String(workIndex).padStart(4, "0")}-${String(eventIndex).padStart(2, "0")}`,
			prev:
				eventIndex === 0
					? []
					: [
							`${String(workIndex).padStart(4, "0")}-${String(
								eventIndex - 1,
							).padStart(2, "0")}`,
						],
			type: eventIndex === 0 ? "work.created" : "work.changed",
			work: `pr-${workIndex}`,
			time: "2026-11-23T12:00:00Z",
			data:
				eventIndex === 0
					? {
							title: `Work ${workIndex}`,
							station: "build",
							lane: ["quick", "careful", "express", "deep"][workIndex % 4],
						}
					: { title: `Work ${workIndex}` },
		}));
		return { id: `pr-${workIndex}`, events };
	});
	const alpha0_records = Object.fromEntries(
		Array.from({ length: 5_000 }, (_, index) => [
			`proof/pr-${index % 500}/evaluation-${index}/run.json`,
			{ schema_version: 1 },
		]),
	);
	return {
		repository: "tenet",
		branch: "main",
		rev: "9f3c2e1",
		level: "protect",
		works,
		alpha0_records,
		commits: Array.from({ length: 5_000 }, (_, index) => `commit-${index}`),
	};
}

function runFormat(format: Format): number {
	const started = performance.now();
	const board = projectBoard(workload(), "2026-11-23T16:00:00Z");
	const rendered = renderBoard(board);
	if (format === "json") JSON.stringify(board);
	else if (format === "markdown") rendered.markdown.length;
	else rendered.html.length;
	return performance.now() - started;
}

function p95(values: number[]): number {
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
}

const coldWorker = `
import { performance } from "node:perf_hooks";
import { projectBoard, renderBoard } from "./dist/views/board.js";
const works = Array.from({ length: 500 }, (_, workIndex) => ({
  id: "pr-" + workIndex,
  events: Array.from({ length: 20 }, (_, eventIndex) => ({
    id: String(workIndex).padStart(4, "0") + "-" + String(eventIndex).padStart(2, "0"),
    prev: eventIndex === 0 ? [] : [String(workIndex).padStart(4, "0") + "-" + String(eventIndex - 1).padStart(2, "0")],
    type: eventIndex === 0 ? "work.created" : "work.changed",
    work: "pr-" + workIndex,
    time: "2026-11-23T12:00:00Z",
    data: eventIndex === 0 ? { title: "Work " + workIndex, station: "build", lane: ["quick", "careful", "express", "deep"][workIndex % 4] } : { title: "Work " + workIndex }
  }))
}));
const alpha0_records = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => ["proof/pr-" + index % 500 + "/evaluation-" + index + "/run.json", { schema_version: 1 }]));
const snapshot = { repository: "tenet", branch: "main", rev: "9f3c2e1", level: "protect", works, alpha0_records, commits: Array.from({ length: 5000 }, (_, index) => "commit-" + index) };
const started = performance.now();
const board = projectBoard(snapshot, "2026-11-23T16:00:00Z");
const rendered = renderBoard(board);
const format = process.argv[1];
if (format === "json") JSON.stringify(board);
else if (format === "markdown") rendered.markdown.length;
else rendered.html.length;
console.log(JSON.stringify({ ms: performance.now() - started }));
`;

for (const format of ["json", "markdown", "html"] as const) {
	test(`[R-082] ${format} cold and warm p95 over the full board`, (t) => {
		const cold = Array.from({ length: 5 }, () => {
			const child = spawnSync(
				process.execPath,
				["--input-type=module", "-e", coldWorker, format],
				{
					cwd: process.cwd(),
					encoding: "utf8",
					shell: false,
					windowsHide: true,
				},
			);
			assert.equal(child.status, 0, child.stderr);
			return (JSON.parse(child.stdout) as { ms: number }).ms;
		});
		const warm = Array.from({ length: 5 }, () => runFormat(format));
		t.diagnostic(`${format} cold_ms=${cold.map((value) => value.toFixed(1)).join(",")}`);
		t.diagnostic(
			`${format} warm_ms=${warm.map((value) => value.toFixed(1)).join(",")}`,
		);
		const coldP95 = p95(cold);
		const warmP95 = p95(warm);
		t.diagnostic(
			`${format} p95_ms cold=${coldP95.toFixed(1)} warm=${warmP95.toFixed(1)}`,
		);
		assert.ok(coldP95 < 10_000, `cold p95 ${coldP95.toFixed(1)} ms`);
		assert.ok(warmP95 < 3_000, `warm p95 ${warmP95.toFixed(1)} ms`);
	});
}
