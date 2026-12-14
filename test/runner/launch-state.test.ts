import assert from "node:assert/strict";
import test from "node:test";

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
