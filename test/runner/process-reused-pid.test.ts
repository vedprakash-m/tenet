import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ProcessIdentity } from "../../runner/src/types.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { captureProcessIdentity, probeProcessIdentity } = await import("../../runner/dist/process.js");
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
	processes: async () => [],
	started: async (pid: number) => {
		const answer = answers[pid];
		if (answer instanceof Error) throw answer;
		if (answer === undefined) throw absent();
		return answer;
	},
});

const instant = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

test("Windows keeps a leftover child when its recorded parent PID was reused", async () => {
	const identity = { ...base, started_at: instant(1), owned_processes: [child(99999992, instant(2))] };
	const fixture = queries({ 99999992: instant(5) });
	assert.equal(await probeProcessIdentity(identity, checkout, { ...fixture, processes: async () => [
		{ pid: 99999993, parent: 99999992, started: instant(4) },
	] }), "ambiguous");
});

test("Windows keeps a leftover child when its leader PID is free and follows a recorded child", async () => {
	const identity = { ...base, started_at: instant(1), owned_processes: [child(99999992, instant(2))] };
	const fixture = queries({});
	assert.equal(await probeProcessIdentity(identity, checkout, { ...fixture, processes: async () => [
		{ pid: 99999993, parent: base.pid, started: instant(3) },
	] }), "ambiguous");
	assert.equal(await probeProcessIdentity(identity, checkout, { ...fixture, processes: async () => [
		{ pid: 99999993, parent: 99999992, started: instant(4) },
		{ pid: 99999994, parent: 99999993, started: instant(5) },
	] }), "ambiguous");
});

test("Windows ignores children of a replacement program and older children of an unrelated PID use", async () => {
	const identity = { ...base, started_at: instant(1), owned_processes: [child(99999992, instant(2))] };
	const fixture = queries({ 99999992: instant(5) });
	assert.equal(await probeProcessIdentity(identity, checkout, { ...fixture, processes: async () => [
		{ pid: 99999993, parent: 99999992, started: instant(5) },
		{ pid: 99999994, parent: 99999992, started: instant(6) },
		{ pid: 99999995, parent: 99999992, started: instant(1) },
	] }), "absent");
});

test("Windows refuses an unreadable child start or failed process listing", async () => {
	const identity = { ...base, started_at: instant(1), owned_processes: [child(99999992, instant(2))] };
	const fixture = queries({ 99999992: instant(5) });
	assert.equal(await probeProcessIdentity(identity, checkout, { ...fixture, processes: async () => [
		{ pid: 99999993, parent: 99999992, started: null },
	] }), "ambiguous");
	assert.equal(await probeProcessIdentity(identity, checkout, { ...fixture, processes: async () => { throw denied(); } }), "ambiguous");
});

async function waitForFile(filename: string): Promise<string> {
	const end = Date.now() + 15_000;
	while (Date.now() < end) {
		try { return await readFile(filename, "utf8"); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		await new Promise<void>((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`timed out waiting for ${filename}`);
}

test("Windows sees a real child started after the snapshot when its parent exits", { skip: process.platform !== "win32" }, async (t) => {
	const temporary = await mkdtemp(path.join(os.tmpdir(), "tenet-post-snapshot-"));
	t.after(() => rm(temporary, { recursive: true, force: true }));
	const script = path.join(temporary, "parent.mjs");
	const ready = path.join(temporary, "ready");
	const launch = path.join(temporary, "launch");
	const childFile = path.join(temporary, "child");
	await writeFile(script, `
import { spawn } from "node:child_process";
import { writeFile, access, rename } from "node:fs/promises";
await writeFile(process.argv[2], "ready");
while (true) {
  try { await access(process.argv[3]); break; } catch {}
  await new Promise((resolve) => setTimeout(resolve, 25));
}
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
child.unref();
// Appears complete or not at all, so the test cannot read it half written.
await writeFile(process.argv[4] + ".tmp", String(child.pid));
await rename(process.argv[4] + ".tmp", process.argv[4]);
process.exit(0);
`);
	const parent = spawn(process.execPath, [script, ready, launch, childFile], { stdio: "ignore" });
	assert.ok(parent.pid);
	const parentClosed = new Promise<void>((resolve, reject) => { parent.once("exit", () => resolve()); parent.once("error", reject); });
	let childPid: number | undefined;
	t.after(() => { if (childPid) { try { process.kill(childPid); } catch {} } });
	await waitForFile(ready);
	const identity = await captureProcessIdentity(parent.pid, process.execPath, temporary);
	assert.equal(identity.owned_processes?.some((owned) => owned.pid !== parent.pid), false);
	await writeFile(launch, "go");
	childPid = Number(await waitForFile(childFile));
	assert.ok(childPid > 0);
	await parentClosed;
	assert.equal(await probeProcessIdentity(identity, temporary), "ambiguous");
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
