import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { pollAdapter } = await import("../../runner/dist/runner.js");

/** A host that finishes after `ms`, seen only through the adapter's status. */
function host(ms: number) {
	const finishes = Date.now() + ms;
	return {
		status: async () => Date.now() < finishes ? { state: "running" as const } : { state: "done" as const, exit_code: 0 },
	} as never;
}

test("a finished host is noticed without waiting out the ten second poll", async () => {
	let heartbeats = 0;
	const start = Date.now();
	const status = await pollAdapter(host(600), "run", 1, () => new Date(), async () => { heartbeats += 1; });
	assert.equal(status.state, "done");
	assert.ok(Date.now() - start < 5_000, `waited ${Date.now() - start} ms`);
	// The lease heartbeat keeps its own ten second pace.
	assert.equal(heartbeats, 1);
});

test("a host still running at the deadline is reported as running", async () => {
	let clock = Date.parse("2026-12-23T00:00:00Z");
	const status = await pollAdapter(host(60_000), "run", 1, () => {
		clock += 40_000;
		return new Date(clock);
	});
	assert.equal(status.state, "running");
});
