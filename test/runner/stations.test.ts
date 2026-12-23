import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../..",
);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

test("command adapter takes careful work through every station to a local pull-request branch", {
	timeout: 110_000,
}, async () => {
	const { runStationLoop } = await import("./e2e-loop.ts");
	const proof = await runStationLoop();
	assert.deepEqual(proof.stations, [
		"intake",
		"define",
		"build",
		"verify",
		"integrate",
		"close",
	]);
	assert.equal(proof.records, 4);
	assert.equal(proof.pull, 17);
	assert.equal(proof.branch, "tenet/cp-stations-careful");
});

test("a step after build that changes the source no longer counts as the accepted build", {
	timeout: 110_000,
}, async () => {
	const { runStationLoop } = await import("./e2e-loop.ts");
	assert.deepEqual(await runStationLoop({ strayVerify: true }), { state: "waiting-human", readyCalls: 1, build: undefined });
});
