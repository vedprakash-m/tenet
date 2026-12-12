import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

test("the suite runner reports and fails an active test timeout", {
	timeout: 15_000,
}, async (t) => {
	const root = await temporaryTestRoot(t);
	await writeFile(
		path.join(root, "test", "never-finishes.test.js"),
		`import test from "node:test";
setInterval(() => {}, 10_000);
test("never finishes", async () => new Promise(() => {}));
`,
	);
	const child = runFixture(root, {
		TENET_TEST_TIMEOUT_MS: "50",
		TENET_TEST_SUITE_TIMEOUT_MS: "3000",
	});

	assert.notEqual(child.status, 0, child.stdout);
	assert.equal(child.error, undefined);
	const output = `${child.stdout}${child.stderr}`;
	assert.match(output, /TENET TEST START .*never-finishes\.test\.js/);
	assert.match(output, /test timed out after 50ms/);
	assert.match(output, /TENET TEST END fail .*never-finishes\.test\.js/);
});

test("the suite watchdog terminates the owned process tree", {
	timeout: 15_000,
}, async (t) => {
	const root = await temporaryTestRoot(t);
	const descendantPidPath = path.join(root, "descendant.pid");
	await writeFile(
		path.join(root, "test", "suite-never-finishes.test.js"),
		`import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import test from "node:test";

const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000)"], {
	stdio: "ignore",
	windowsHide: true,
});
await writeFile(${JSON.stringify(descendantPidPath)}, String(descendant.pid));
test("suite never finishes", async () => new Promise(() => {}));
`,
	);
	const child = runFixture(root, {
		TENET_TEST_TIMEOUT_MS: "10000",
		TENET_TEST_SUITE_TIMEOUT_MS: "3000",
	});

	assert.notEqual(child.status, 0, child.stdout);
	assert.equal(child.error, undefined);
	const output = `${child.stdout}${child.stderr}`;
	assert.match(output, /Tenet test suite timed out after 3000 ms/);

	const descendantPid = Number(await readFile(descendantPidPath, "utf8"));
	t.after(() => {
		try {
			process.kill(descendantPid, "SIGKILL");
		} catch (error) {
			if (error?.code !== "ESRCH") throw error;
		}
	});
	assert.equal(await waitForProcessExit(descendantPid), true);
});

async function temporaryTestRoot(t: TestContext) {
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-timeout-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(path.join(root, "test"));
	return root;
}

function runFixture(root: string, overrides: Record<string, string>) {
	const environment = {
		...process.env,
		...overrides,
		TENET_TEST_DIAGNOSTICS: "1",
	};
	delete environment.NODE_TEST_CONTEXT;

	return spawnSync(
		process.execPath,
		[path.resolve("scripts/run-tests.mjs"), path.join(root, "test")],
		{
			cwd: process.cwd(),
			encoding: "utf8",
			env: environment,
			shell: false,
			windowsHide: true,
			timeout: 10_000,
		},
	);
}

async function waitForProcessExit(pid: number) {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		try {
			process.kill(pid, 0);
		} catch (error) {
			if (error?.code === "ESRCH") return true;
			throw error;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return false;
}
