import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { cleanStateClaims } = await import("../../runner/dist/state.js");

const failure = (code: string) => Object.assign(new Error(code), { code });

test("[AB-2] claim cleanup retries a transient EPERM until the claim disappears", async (t) => {
	const checkout = await mkdtemp(path.join(os.tmpdir(), "tenet-claim-race-"));
	t.after(() => rm(checkout, { recursive: true, force: true }));
	const claims = path.join(checkout, "claims");
	await mkdir(claims);
	const filename = path.join(claims, "claim.json");
	await writeFile(filename, "{}");
	let attempts = 0;
	const read = async () => {
		attempts += 1;
		if (attempts === 1) throw failure("EPERM");
		await rm(filename, { force: true });
		throw failure("ENOENT");
	};
	assert.deepEqual(await cleanStateClaims(claims, checkout, read), []);
	assert.equal(attempts, 2);
});

test("[AB-2] claim cleanup refuses persistent EPERM after a bounded retry", async (t) => {
	const checkout = await mkdtemp(path.join(os.tmpdir(), "tenet-claim-race-"));
	t.after(() => rm(checkout, { recursive: true, force: true }));
	const claims = path.join(checkout, "claims");
	await mkdir(claims);
	await writeFile(path.join(claims, "claim.json"), "{}");
	let attempts = 0;
	await assert.rejects(cleanStateClaims(claims, checkout, async () => {
		attempts += 1;
		throw failure("EPERM");
	}), (error) => error.code === "EPERM");
	assert.equal(attempts, 3);
});
