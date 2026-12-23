import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

test("runner releases a lease when the pre-launch check fails", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "launch-check-failure");
	assert.equal(proof.released, true);
	assert.equal(proof.restored, true);
});

test("runner records an ended event when the result is refused", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "result-refused");
	assert.equal(proof.records, 2);
});

test("runner launches two works concurrently with parallel 2", async () => {
	const { runParallelLoop } = await import("./e2e-loop.ts");
	const proof = await runParallelLoop();
	assert.equal(proof.concurrentLaunches, 2, JSON.stringify(proof.errors));
	assert.deepEqual(
		proof.works,
		[
			{ work: "CP-A", state: "reached", attempt: 1 },
			{ work: "CP-B", state: "reached", attempt: 1 },
		],
		JSON.stringify(proof.reservations),
	);
	assert.equal(proof.records, 4);
	for (const reservation of proof.reservations as Array<{
		host_identity: { pid: number; started_at: string } | null;
	}>) {
		assert.ok(reservation.host_identity);
		assert.ok(reservation.host_identity.pid > 0);
		assert.doesNotMatch(reservation.host_identity.started_at, /^absent:/);
	}
});
