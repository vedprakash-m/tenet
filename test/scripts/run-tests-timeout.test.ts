import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const suiteRunner = fileURLToPath(new URL("../../scripts/run-tests.mjs", import.meta.url));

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
import { rename, writeFile } from "node:fs/promises";
import test from "node:test";

const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000)"], {
	stdio: "ignore",
	windowsHide: true,
});
const pidPath = ${JSON.stringify(descendantPidPath)};
await writeFile(pidPath + ".tmp", String(descendant.pid));
await rename(pidPath + ".tmp", pidPath);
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

	const descendantPid = await readPid(descendantPidPath);
	t.after(() => {
		try {
			process.kill(descendantPid, "SIGKILL");
		} catch (error) {
			if (error?.code !== "ESRCH") throw error;
		}
	});
	assert.equal(await waitForProcessExit(descendantPid), true);
});

if (process.platform !== "win32") {
	test("SIGINT sent to the suite runner terminates its process group", {
		timeout: 15_000,
	}, async (t) => {
		const root = await temporaryTestRoot(t);
		const descendantPidPath = path.join(root, "descendant.pid");
		await writeFile(
			path.join(root, "test", "signal-never-finishes.test.js"),
			`import { spawn } from "node:child_process";
import { rename, writeFile } from "node:fs/promises";
import test from "node:test";

const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 10_000)"], {
	stdio: "ignore",
	windowsHide: true,
});
const pidPath = ${JSON.stringify(descendantPidPath)};
await writeFile(pidPath + ".tmp", String(descendant.pid));
await rename(pidPath + ".tmp", pidPath);
test("signal never finishes", async () => new Promise(() => {}));
`,
		);
		const child = spawn(
			process.execPath,
			[suiteRunner, path.join(root, "test")],
			{
				cwd: root,
				env: fixtureEnvironment({
					TENET_TEST_TIMEOUT_MS: "10000",
					TENET_TEST_SUITE_TIMEOUT_MS: "10000",
				}),
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			},
		);
		let output = "";
		child.stdout.on("data", (data) => {
			output += data;
		});
		child.stderr.on("data", (data) => {
			output += data;
		});
		const closed = waitForChildClose(child);
		const descendantPid = await waitForPid(descendantPidPath);
		t.after(() => {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill("SIGKILL");
			}
			killIfAlive(descendantPid);
		});

		assert.equal(child.kill("SIGINT"), true, output);
		const result = await closed;
		assert.notEqual(result.status, 0, output);
		assert.equal(result.signal, null, output);
		assert.equal(await waitForProcessExit(descendantPid), true);
	});
}

test("an empty watchdog PID file cannot target a process group", async (t) => {
	const root = await temporaryTestRoot(t);
	const marker = path.join(root, "descendant.pid");
	await writeFile(marker, "");
	await assert.rejects(waitForPid(marker), /invalid watchdog descendant PID/);
});

async function temporaryTestRoot(t: TestContext) {
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-timeout-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(path.join(root, "test"));
	return root;
}

function runFixture(root: string, overrides: Record<string, string>) {
	return spawnSync(
		process.execPath,
		[suiteRunner, path.join(root, "test")],
		{
			cwd: root,
			encoding: "utf8",
			env: fixtureEnvironment(overrides),
			shell: false,
			windowsHide: true,
			timeout: 10_000,
		},
	);
}

function fixtureEnvironment(overrides: Record<string, string>) {
	const environment = {
		...process.env,
		...overrides,
		TENET_TEST_DIAGNOSTICS: "1",
	};
	delete environment.NODE_TEST_CONTEXT;
	return environment;
}

function waitForChildClose(child: ReturnType<typeof spawn>) {
	return new Promise<{ status: number | null; signal: NodeJS.Signals | null }>(
		(resolve, reject) => {
			child.once("error", reject);
			child.once("close", (status, signal) => resolve({ status, signal }));
		},
	);
}

async function readPid(filename: string) {
	const text = await readFile(filename, "utf8");
	const pid = Number(text);
	if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(pid) || pid <= 1) {
		throw new Error("invalid watchdog descendant PID");
	}
	return pid;
}

async function waitForPid(filename: string) {
	for (let attempt = 0; attempt < 50; attempt += 1) {
		try {
			return await readPid(filename);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`timed out waiting for ${filename}`);
}

function killIfAlive(pid: number) {
	try {
		process.kill(pid, "SIGKILL");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
	}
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
