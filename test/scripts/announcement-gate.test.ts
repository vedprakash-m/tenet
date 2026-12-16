import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "../../scripts/announcement-gate.mjs";

test("announcement gate requires a kernel endpoint, satisfied claims and a time", () => {
	assert.deepEqual(classify(1, [{ id: "CP-0001", lane: "careful" }], null), {
		status: "missing", lane: "careful",
		missing: ["work outcome", "checked/integrated endpoint", "claims satisfied", "verification time"],
	});
	assert.deepEqual(classify(1, [], { lane: "quick", endpoint: "checked", all_claims_satisfied: true, verified_at: "2026-12-15T00:00:00Z" }), {
		status: "verified", lane: "quick", missing: [],
	});
	assert.deepEqual(classify(1, [], { lane: "careful", endpoint: "integrated", all_claims_satisfied: false, verified_at: "2026-12-15T00:00:00Z" }), {
		status: "missing", lane: "careful", missing: ["claims satisfied"],
	});
	assert.equal(classify(1, [], { lane: "deep", endpoint: "checked" }).status, "out-of-scope");
});
