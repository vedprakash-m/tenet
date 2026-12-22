import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const cli = path.resolve("dist/cli.js");
const cases = [
	["AB-1", "TN-USAGE-COMMAND", ["not-a-command"]],
	["AB-2", "TN-USAGE-CWD", ["--cwd"]],
	["AB-3", "TN-USAGE-OPTION-VALUE", ["check", "--base"]],
	["AB-4", "TN-USAGE-AGENT", ["agent", "invalid"]],
	["AB-5", "TN-USAGE-DOCTOR", ["doctor", "extra"]],
	["AB-6", "TN-USAGE-FIX", ["fix", "extra"]],
	["AB-7", "TN-USAGE-LEVEL", ["level", "invalid"]],
	["AB-8", "TN-USAGE-ONBOARD", ["onboard", "--pr", "1"]],
	["AB-9", "TN-USAGE-REMOVE", ["remove", "extra"]],
	["AB-10", "TN-USAGE-RULES", ["rules", "budget", "invalid"]],
] as const;

for (const [tag, code, args] of cases) {
	test(`[${tag}] ${code} is emitted by CLI usage`, () => {
		const child = spawnSync(process.execPath, [cli, "--json", ...args], { cwd: process.cwd(), encoding: "utf8", windowsHide: true });
		assert.equal(child.status, 2, child.stderr);
		const result = JSON.parse(child.stdout);
		assert.equal(result.ok, false);
		assert.equal(result.errors[0]?.code, code);
		assert.ok(result.errors[0]?.message);
		assert.ok(result.errors[0]?.fix);
	});
}
