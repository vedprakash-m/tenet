import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
	test(`[${tag}] ${code} is emitted by CLI usage`, () => {
		const child = spawnSync(process.execPath, [cli, "--json", ...args], { cwd: process.cwd(), encoding: "utf8", windowsHide: true });
		assert.equal(child.status, 2, child.stderr);
		const result = JSON.parse(child.stdout);
		assert.equal(result.errors[0]?.code, code);
		assert.ok(result.errors[0]?.message);
		assert.ok(result.errors[0]?.fix);
	});
}
