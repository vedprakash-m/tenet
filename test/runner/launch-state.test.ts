import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

test("runner releases a lease when the pre-launch check fails", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "launch-check-failure");
	assert.equal(proof.released, true);
});

test("runner records an ended event when the result is refused", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "result-refused");
	assert.equal(proof.records, 2);
});
