import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const driver = path.join(here, "fixtures", "fault-runner.mjs");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

for (const phase of [
	"reserving",
	"launching",
	"leasing",
	"renewing",
	"publishing",
]) {
	test(`runner recovers a killed process during ${phase}`, {
		timeout: 110_000,
	}, async () => {
		const temporary = await mkdtemp(
			path.join(os.tmpdir(), `tenet-fault-${phase}-`),
		);
		const checkout = path.join(temporary, "checkout");
		const remote = path.join(temporary, "origin.git");
		try {
			await mkdir(checkout);
			git(temporary, ["init", "--bare", remote]);
			git(checkout, ["init", "--initial-branch=main"]);
			git(checkout, ["config", "user.name", "Tenet Fault"]);
			git(checkout, ["config", "user.email", "fault@example.invalid"]);
			await writeFile(path.join(checkout, ".gitignore"), ".tenet/\n");
			await writeFile(path.join(checkout, "README.md"), "fault proof\n");
			git(checkout, ["add", "."]);
			git(checkout, ["commit", "-m", "Initial fault proof"]);
			git(checkout, ["remote", "add", "origin", remote]);
			git(checkout, ["push", "-u", "origin", "main"]);
			git(temporary, [
				`--git-dir=${remote}`,
				"symbolic-ref",
				"HEAD",
				"refs/heads/main",
			]);
			git(checkout, ["remote", "set-head", "origin", "main"]);
			await mkdir(path.join(checkout, ".tenet"), { recursive: true });
			const host = path.join(here, "fixtures", "e2e-host", "host.mjs");
			await writeFile(
				path.join(checkout, ".tenet", "runner.yaml"),
				JSON.stringify({
					schema_version: 1,
					default_adapter: "command",
					adapters: {
						command: {
							argv: [
								process.execPath,
								host,
								"{card}",
								"{skill}",
								"{assignment}",
							],
						},
					},
					limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
					transcripts: "drop",
				}),
			);
			const crashed = run(checkout, phase);
			assert.notEqual(crashed.status, 0, crashed.stdout + crashed.stderr);
			assert.equal(
				await readFile(path.join(checkout, ".tenet", "fault-marker"), "utf8"),
				phase,
			);
			const works = await readdir(
				path.join(checkout, ".tenet", "runner", "works"),
			);
			assert.equal(works.length, 1);
			const work = works[0].replace(/\.json$/, "");
			const stopped = run(checkout, "stop", work);
			assert.equal(stopped.status, 0, stopped.stdout + stopped.stderr);
			assert.equal(JSON.parse(stopped.stdout).confirmed, true);
			const resumed = run(checkout, "none");
			assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
			assert.deepEqual(JSON.parse(resumed.stdout).works, [
				{ work: "CP-FAULT", state: "reached", attempt: 2 },
			]);
			const final = JSON.parse(
				await readFile(
					path.join(checkout, ".tenet", "runner", "works", "CP-FAULT.json"),
					"utf8",
				),
			);
			assert.equal(final.stop_state, "stopped");
			assert.equal(final.lease_id, null);
			assert.equal(final.receipts.pull_request.number, 23);
			assert.ok(final.receipts.push.sha);
		} finally {
			await rm(temporary, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 250,
			});
		}
	});
}

function run(checkout: string, phase: string, work?: string) {
	return spawnSync(
		process.execPath,
		[driver, checkout, phase, ...(work ? [work] : [])],
		{ cwd: root, encoding: "utf8", windowsHide: true, timeout: 90_000 },
	);
}

function git(cwd: string, args: string[]) {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		windowsHide: true,
	});
	assert.equal(result.status, 0, result.stdout + result.stderr);
}
