import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { writeJsonAtomic } = await import("../../runner/dist/io.js");

const failure = (code: string) => Object.assign(new Error(code), { code });

async function scratch(t: { after: (cleanup: () => Promise<void>) => void }): Promise<string> {
	const checkout = await mkdtemp(path.join(os.tmpdir(), "tenet-claim-race-2d-"));
	t.after(() => rm(checkout, { recursive: true, force: true }));
	return checkout;
}

test("[AB-1] atomic replacement retries Windows contention without deleting the old file", async (t) => {
	const checkout = await scratch(t);
	const filename = path.join(checkout, "reservation.json");
	await writeJsonAtomic(filename, { old: true });
	for (const code of ["EPERM", "EBUSY", "EACCES"]) {
		const old = await readFile(filename, "utf8");
		let attempts = 0;
		const delays: number[] = [];
		await writeJsonAtomic(filename, { code }, "replace", {
			renameFile: async (source, target) => {
				attempts += 1;
				assert.equal((await readdir(checkout)).length, 2);
				if (attempts === 1) {
					assert.equal(await readFile(target, "utf8"), old);
					throw failure(code);
				}
				await rename(source, target);
			},
			retryDelay: async (milliseconds) => { delays.push(milliseconds); },
		});
		assert.equal(attempts, 2);
		assert.deepEqual(delays, [10]);
		assert.deepEqual(JSON.parse(await readFile(filename, "utf8")), { code });
	}
	assert.equal((await readdir(checkout)).length, 1);
});

test("[AB-1] persistent rename failure preserves the old file and removes its temporary file", async (t) => {
	const checkout = await scratch(t);
	const filename = path.join(checkout, "reservation.json");
	await writeJsonAtomic(filename, { old: true });
	const old = await readFile(filename, "utf8");
	let attempts = 0;
	const delays: number[] = [];
	await assert.rejects(writeJsonAtomic(filename, { old: false }, "replace", {
		renameFile: async (source) => {
			attempts += 1;
			assert.equal(await readFile(filename, "utf8"), old);
			assert.match(path.basename(source), /\.tmp$/);
			throw failure("EPERM");
		},
		retryDelay: async (milliseconds) => { delays.push(milliseconds); },
	}), (error) => error.code === "EPERM");
	assert.equal(attempts, 6);
	assert.deepEqual(delays, [10, 20, 30, 40, 50]);
	assert.equal(await readFile(filename, "utf8"), old);
	assert.deepEqual(await readdir(checkout), ["reservation.json"]);
});

test("atomic replacement does not retry an unrelated rename failure", async (t) => {
	const checkout = await scratch(t);
	const filename = path.join(checkout, "reservation.json");
	await writeJsonAtomic(filename, { old: true });
	let attempts = 0;
	await assert.rejects(writeJsonAtomic(filename, { old: false }, "replace", {
		renameFile: async () => { attempts += 1; throw failure("EIO"); },
		retryDelay: async () => { assert.fail("unexpected retry"); },
	}), (error) => error.code === "EIO");
	assert.equal(attempts, 1);
	assert.deepEqual(await readdir(checkout), ["reservation.json"]);
});

test("exclusive atomic writes still refuse an existing file without rename", async (t) => {
	const checkout = await scratch(t);
	const filename = path.join(checkout, "reservation.json");
	await writeJsonAtomic(filename, { old: true });
	const old = await readFile(filename, "utf8");
	await assert.rejects(writeJsonAtomic(filename, { old: false }, "exclusive", {
		renameFile: async () => { assert.fail("exclusive writes must not rename"); },
	}), (error) => error.code === "EEXIST");
	assert.equal(await readFile(filename, "utf8"), old);
	assert.deepEqual(await readdir(checkout), ["reservation.json"]);
});

