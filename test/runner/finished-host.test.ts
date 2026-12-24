import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { assertReservationReplaceable, reserve, saveReservation } = await import("../../runner/dist/state.js");
const { captureProcessIdentity, probeProcessIdentity } = await import("../../runner/dist/process.js");

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, label: string) {
	const checkout = await mkdtemp(path.join(os.tmpdir(), `tenet-finished-host-${label}-`));
	t.after(() => rm(checkout, { recursive: true, force: true }));
	const marker = path.join(checkout, "exit");
	const child = spawn(process.execPath, ["-e", "const fs=require('node:fs');const id=setInterval(()=>{if(fs.existsSync(process.argv[1])){clearInterval(id);process.exit(0)}},50)", marker], { stdio: "ignore" });
	t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
	assert.ok(child.pid);
	const host = await captureProcessIdentity(child.pid, process.execPath, checkout);
	const { reservation } = await reserve(checkout, "CP-A", checkout, null, new Date(Date.now() + 60_000));
	reservation.phase = "waiting-ci";
	reservation.stop_state = "released";
	reservation.host_identity = host;
	await saveReservation(checkout, reservation);
	assert.equal(await probeProcessIdentity(host, checkout), "live");
	return { checkout, marker, child, host };
}

test("runner waits for its finished host to exit before replacement", async (t) => {
	const proof = await fixture(t, "exit");
	const replacement = assertReservationReplaceable(proof.checkout, "CP-A");
	const timer = setTimeout(() => { void writeFile(proof.marker, "done"); }, 400);
	t.after(async () => { clearTimeout(timer); });
	await replacement;
	assert.notEqual(await probeProcessIdentity(proof.host, proof.checkout), "live");
});

test("runner still refuses a finished host that remains live after the bounded wait", async (t) => {
	const proof = await fixture(t, "live");
	const start = Date.now();
	await assert.rejects(assertReservationReplaceable(proof.checkout, "CP-A"), (error: { code?: string; message?: string }) => {
		assert.equal(error.code, "TN-RUNNER-BUSY");
		assert.match(error.message ?? "", /host-live/);
		return true;
	});
	assert.ok(Date.now() - start >= 8_000);
	assert.equal(await probeProcessIdentity(proof.host, proof.checkout), "live");
});
