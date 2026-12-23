import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { captureProcessIdentity, probeProcessIdentity } = await import("../../runner/dist/process.js");
const { readReservation, reservationPath, saveReservation, stopReservation } = await import("../../runner/dist/state.js");

test("[AB-3] stop refuses when a live host's reservation disappears between stat and read", async (t) => {
	const checkout = await mkdtemp(path.join(os.tmpdir(), "tenet-stop-race-"));
	t.after(() => rm(checkout, { recursive: true, force: true }));
	const work = "CP-RACE";
	const keepAlive = setInterval(() => {}, 1000);
	t.after(() => clearInterval(keepAlive));
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	assert.ok(child.pid);
	t.after(() => { if (child.exitCode === null) child.kill(); });
	const host = await captureProcessIdentity(child.pid, "test-host", checkout, false, false);
	await saveReservation(checkout, {
		schema_version: 1, work, host: os.hostname(), boot_id: "old-boot",
		identity: { host: os.hostname(), boot_id: "old-boot", pid: 99999992, started_at: "0", command: "gone" },
		host_identity: host, attempt: 1, fence: null, launched_at: "2026-01-01T00:00:00Z",
		expires_at: "2026-01-01T00:00:00Z", branch: null, worktree: checkout, adapter: "command",
		run_id: "race", phase: "running", step: null, recovery_action: null, records_revision: null,
		stop_state: "none", lease_id: null, receipts: {},
	});
	const filename = await reservationPath(checkout, work);
	let reads = 0;
	await assert.rejects(stopReservation(checkout, work, false, {
		read: async () => {
			reads += 1;
			await rm(filename, { force: true });
			throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		},
	}), (error) => error.code === "TN-RUNNER-BUSY" && error.exitCode === 4 && /disappeared/.test(error.message));
	assert.equal(reads, 3);
	assert.equal(await probeProcessIdentity(host, checkout), "live");
	assert.equal(await readReservation(checkout, work), null);
	assert.deepEqual(await stopReservation(checkout, work), {
		stopped: true, confirmed: true, kept_files: [], stop_state: "stopped",
	});
});
