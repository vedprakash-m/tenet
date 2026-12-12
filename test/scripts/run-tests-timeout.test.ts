import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("the suite runner reports and fails an active test timeout", {
	timeout: 15_000,
}, async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-test-timeout-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(path.join(root, "test"));
	await writeFile(
		path.join(root, "test", "never-finishes.test.js"),
		`import test from "node:test";
setInterval(() => {}, 10_000);
test("never finishes", async () => new Promise(() => {}));
`,
	);
	const environment = {
		...process.env,
		TENET_TEST_TIMEOUT_MS: "50",
		TENET_TEST_SUITE_TIMEOUT_MS: "3000",
		TENET_TEST_DIAGNOSTICS: "1",
	};
	delete environment.NODE_TEST_CONTEXT;

	const child = spawnSync(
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

	assert.notEqual(child.status, 0, child.stdout);
	assert.equal(child.error, undefined);
	const output = `${child.stdout}${child.stderr}`;
	assert.match(output, /TENET TEST START .*never finishes/);
	assert.match(output, /test timed out after 50ms/);
	assert.match(output, /TENET TEST END fail .*never finishes/);
	assert.match(output, /Tenet test suite timed out after 3000 ms/);
});
