import assert from "node:assert/strict";
import test from "node:test";
import { errorFinding, exitCodeFor, fail, result } from "../../dist/core/output.js";

test("[AB-1] output gives incompatible policy exit 1 in every mode", () => {
	assert.equal(exitCodeFor([fail("TN-POLICY-INCOMPATIBLE", "conflict", "align")]), 1);
	assert.equal(exitCodeFor([fail("TN-POLICY-LOOSEN", "loosened", "fix")]), 4);
});

test("output prefers nested findings", () => {
	const nested = fail("TN-NESTED", "nested", "fix nested");
	const outer = { ...fail("TN-OUTER", "outer", "fix outer"), finding: nested };
	assert.equal(errorFinding(outer), nested);
	const fallback = { finding: {}, ...fail("TN-OUTER", "outer", "fix outer") };
	assert.equal(errorFinding(fallback), fallback);
});

test("output rejects non-error findings", () => {
	assert.equal(errorFinding({ ...fail("TN-WARNING", "warning", "fix"), severity: "warning" }), undefined);
});

test("output rejects invalid finding lines", () => {
	assert.equal(errorFinding({ ...fail("TN-LINE", "line", "fix"), line: 0 }), undefined);
	assert.equal(errorFinding({ ...fail("TN-LINE", "line", "fix"), line: 1.5 }), undefined);
});

test("output allows warnings and advisories in the envelope", () => {
	const warning = { ...fail("TN-WARNING", "warning", "fix"), severity: "warning" as const };
	const advise = { ...fail("TN-ADVISE", "advise", "fix"), severity: "advise" as const };
	assert.equal(result("test", null, [warning, advise]).ok, true);
	assert.equal(result("test", null, [warning, fail("TN-ERROR", "error", "fix")]).ok, false);
});

test("output ignores non-error exit codes", () => {
	const usage = { ...fail("TN-USAGE-UNKNOWN", "usage", "fix"), severity: "warning" as const };
	assert.equal(exitCodeFor([usage]), 0);
});

test("output preserves usage environment and policy precedence", () => {
	const usage = fail("TN-USAGE-UNKNOWN", "usage", "fix");
	const environment = fail("TN-ENV-GIT", "git", "fix");
	const policy = fail("TN-POLICY-RULE", "policy", "fix");
	assert.equal(exitCodeFor([policy, environment, usage]), 2);
	assert.equal(exitCodeFor([policy, environment]), 3);
	assert.equal(exitCodeFor([policy]), 4);
});
