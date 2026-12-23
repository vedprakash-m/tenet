import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ProcessIdentity } from "../../runner/src/types.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { probeProcessIdentity } = await import("../../runner/dist/process.js");
const { assertReservationReplaceable, reserve, saveReservation } = await import("../../runner/dist/state.js");
const checkout = root;
const absent = () => Object.assign(new Error("process absent"), { code: "ENOENT" });
const denied = () => Object.assign(new Error("Access is denied"), { code: "EACCES" });
const failed = () => new Error("process query failed");
const base: ProcessIdentity = { host: os.hostname(), boot_id: "boot", pid: 99999991, started_at: "leader", command: "old host" };
const child = (pid: number, started_at = "old") => ({ pid, started_at });
const queries = (answers: Record<number, string | Error>, platform: NodeJS.Platform = "win32") => ({
	platform,
	boot: async () => "boot",
	started: async (pid: number) => {
		const answer = answers[pid];
		if (answer instanceof Error) throw answer;
		if (answer === undefined) throw absent();
		return answer;
	},
});

test("a reused Windows child PID does not hold a missing or changed leader", async () => {
	const identity = { ...base, pid: process.pid, started_at: "old-leader", owned_processes: [child(process.pid, "old-child")] };
	assert.equal(await probeProcessIdentity(identity, checkout, queries({ [process.pid]: "new-start" })), "reused");
	const missing = { ...base, owned_processes: [child(99999992)] };
	assert.equal(await probeProcessIdentity(missing, checkout, queries({ 99999992: "new-start" })), "absent");
});

test("an original live recorded child still holds a missing leader despite a reused sibling", async () => {
	const identity = { ...base, owned_processes: [child(99999992), child(99999993)] };
	assert.equal(await probeProcessIdentity(identity, checkout, queries({ 99999992: "new-start", 99999993: "old" })), "live");
});

test("unknown child queries never become absent, even if another child was reused", async () => {
	const identity = { ...base, owned_processes: [child(99999992), child(99999993)] };
	assert.equal(await probeProcessIdentity(identity, checkout, queries({ 99999992: "new-start", 99999993: denied() })), "inaccessible");
	assert.equal(await probeProcessIdentity(identity, checkout, queries({ 99999992: "new-start", 99999993: failed() })), "ambiguous");
	assert.equal(await probeProcessIdentity(identity, checkout, queries({ 99999992: "old", 99999993: denied() })), "live");
	const commandMissing = Object.assign(new Error("spawn ps ENOENT"), { code: "ENOENT", syscall: "spawn ps" });
	assert.equal(await probeProcessIdentity(identity, checkout, queries({ 99999992: "new-start", 99999993: commandMissing })), "ambiguous");
});

test("an unavailable Windows descendant snapshot stays ambiguous, but a known empty snapshot can be absent", async () => {
	assert.equal(await probeProcessIdentity(base, checkout, queries({})), "ambiguous");
	assert.equal(await probeProcessIdentity({ ...base, owned_processes: [] }, checkout, queries({})), "absent");
	assert.equal(await probeProcessIdentity({ ...base, started_at: "absent:old", owned_processes: [] }, checkout, queries({})), "ambiguous");
});

test("finished reservation explains that a new child could be missed when its host is ambiguous", async () => {
	const { reservation } = await reserve(checkout, "CP-REUSED-PID", checkout, null, new Date(Date.now() + 60_000));
	reservation.phase = "waiting-ci";
	reservation.stop_state = "released";
	reservation.host_identity = { ...base, owned_processes: [child(99999992)] };
	await saveReservation(checkout, reservation);
	const probe = (identity: ProcessIdentity, cwd: string) => identity.pid === process.pid
		? probeProcessIdentity(identity, cwd) : probeProcessIdentity(identity, cwd, queries({ 99999992: failed() }));
	try {
		await assert.rejects(assertReservationReplaceable(checkout, "CP-REUSED-PID", probe), (error: { code?: string; message?: string }) => {
			assert.equal(error.code, "TN-RUNNER-BUSY");
			assert.match(error.message ?? "", /host-ambiguous/);
			assert.match(error.message ?? "", /child.*missed|query.*failed/i);
			return true;
		});
	} finally {
		const { rm } = await import("node:fs/promises");
		await rm(path.join(checkout, ".tenet", "runner", "works", "CP-REUSED-PID.json"), { force: true });
	}
});
