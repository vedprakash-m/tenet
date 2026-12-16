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

test("runner releases a lease when recording start fails", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "record-start-failure");
	assert.equal(proof.released, true);
	assert.equal(proof.restored, true);
});

test("runner preserves a durable fenced state while spawning the host", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "launch-intent");
	assert.equal(proof.records, 2);
	assert.equal(proof.hostIdentityPersisted, true);
});

test("runner replays an unrecorded start request after restart", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "record-start-recovery");
	assert.equal(proof.replayed, true);
});

test("runner keeps its original lease fence across renewal", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "renew-fence");
	assert.equal(proof.records, 2);
});

test("runner records failed adapters as terminal without reading a result", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "failed");
	assert.equal(proof.state, "failed");
	assert.equal(proof.records, 4);
	assert.deepEqual(proof.usage, {
		input_tokens: 5,
		output_tokens: 2,
		cost: {
			amount: 3,
			unit: "premium-request",
			status: "known",
			basis: "local-adapter-evidence",
		},
	});
});

test("runner records cancelled adapters as terminal without reading a result", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "cancelled");
	assert.equal(proof.state, "stopped");
	assert.equal(proof.records, 2);
	assert.equal(proof.leaseSequence, 3);
	assert.deepEqual(proof.usage, {
		input_tokens: 5,
		output_tokens: 2,
		cost: { amount: null, unit: null, status: "unknown" },
	});
});
