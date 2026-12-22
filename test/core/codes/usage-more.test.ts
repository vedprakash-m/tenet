import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const cli = path.resolve("dist/cli.js");
const cases = [
	["AB-1", "TN-USAGE-BLESS", ["bless", "one", "two", "three"]],
	["AB-2", "TN-USAGE-BOARD", ["board", "extra"]],
	["AB-3", "TN-USAGE-CONTEXT", ["context", "extra"]],
	["AB-4", "TN-USAGE-MCP", ["mcp", "extra"]],
	["AB-5", "TN-USAGE-INIT", ["init", "extra"]],
	["AB-6", "TN-USAGE-SPLIT", ["split"]],
	["AB-7", "TN-USAGE-UPGRADE", ["upgrade", "extra"]],
	["AB-8", "TN-USAGE-VERIFY", ["verify", "extra"]],
	["AB-9", "TN-USAGE-UNKNOWN-FLAG", ["check", "--not-real"]],
	["AB-10", "TN-USAGE-REF", ["board", "--since", "not-a-real-ref"]],
] as const;

for (const [tag, code, args] of cases) {
	test(`[${tag}] ${code} is emitted by CLI usage`, async (t) => {
		const cwd = await mkdtemp(path.join(os.tmpdir(), "tenet-usage-"));
		t.after(() => rm(cwd, { recursive: true, force: true }));
		const git = spawnSync("git", ["init", "--quiet"], { cwd, encoding: "utf8", windowsHide: true });
		assert.equal(git.status, 0, git.stderr);
		const commit = spawnSync("git", ["-c", "user.name=Tenet Test", "-c", "user.email=tenet-test@example.invalid", "commit", "--allow-empty", "--quiet", "-m", "base"], { cwd, encoding: "utf8", windowsHide: true });
		assert.equal(commit.status, 0, commit.stderr);
		const child = spawnSync(process.execPath, [cli, "--json", ...args], { cwd, encoding: "utf8", windowsHide: true });
		assert.equal(child.status, 2, child.stderr);
		const result = JSON.parse(child.stdout);
		assert.equal(result.errors[0]?.code, code);
		assert.ok(result.errors[0]?.message);
		assert.ok(result.errors[0]?.fix);
	});
}
