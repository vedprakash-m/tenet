import assert from "node:assert/strict";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";

const digest = (value: unknown) => "sha256:" + sha256(jcs(value));
const scope = {
	digest: digest({ subject: "tested", paths: ["src/a.ts"] }),
	files: [{ path: "src/a.ts", source_sha256: digest("source") }],
	modules: [{ id: "A", units: ["parser", "edges"] }],
};
const pinned = {
	repository: "owner/repo", run_id: "run", attempt: 1, check: "health", slot: "report",
	tested_commit: "tested", base_commit: "base", executable_sha256: digest("executable"), config_sha256: digest("config"), expected_scope: scope,
};
const receipt = {
	schema_version: 1 as const, capability: "built-in-verifier" as const, repository: pinned.repository,
	run_id: pinned.run_id, attempt: pinned.attempt, check: pinned.check, slot: pinned.slot,
	tested_commit: pinned.tested_commit, base_commit: pinned.base_commit,
	executable_sha256: pinned.executable_sha256, config_sha256: pinned.config_sha256,
	report_sha256: digest("report"), expected_scope_sha256: scope.digest,
	files: [{ path: "src/a.ts", source_sha256: digest("source") }],
	modules: [{ id: "A", files_parsed: 1, edge_count: 1, units: [{ id: "edges", completed: true }, { id: "parser", completed: true }] }],
	edge_digest: digest([["A", "A"]]),
};
const check = { name: "health", slot: "report", report_sha256: digest("report").slice(7) };

test("CP0064 admits canonical receipt and identical retry without changing coverage", async () => {
	const { admitRunnerReceipt } = await import("../../../dist/verify/health-supervision.js");
	const first = admitRunnerReceipt(check, pinned, receipt);
	assert.deepEqual(first, { coverage: { complete: true, analyzed_paths: ["src/a.ts"], analyzed_modules: ["A"] }, findings: [] });
	assert.deepEqual(admitRunnerReceipt(check, pinned, structuredClone(receipt)), first);
});

test("CP0064 refuses swapped run, attempt, check, slot, commits, executable, config and report", async () => {
	const { admitRunnerReceipt } = await import("../../../dist/verify/health-supervision.js");
	for (const [field, value] of Object.entries({ run_id: "other", attempt: 2, check: "other", slot: "secondary", tested_commit: "other", base_commit: "other", executable_sha256: digest("other"), config_sha256: digest("other"), report_sha256: digest("other") })) {
		const valueToUse = { ...receipt, [field]: value };
		const result = admitRunnerReceipt(check, pinned, valueToUse);
		assert.equal(result.coverage.complete, false, field);
		assert.ok(result.findings.some((finding) => finding.code === "TN-HEALTH-PROVENANCE"), field);
	}
	assert.equal(admitRunnerReceipt({ ...check, slot: "other" }, pinned, receipt).coverage.complete, false);
});

test("CP0064 refuses missing files, units, and silently altered edge evidence", async () => {
	const { admitRunnerReceipt } = await import("../../../dist/verify/health-supervision.js");
	for (const value of [
		{ ...receipt, files: [] },
		{ ...receipt, files: [{ path: "src/a.ts", source_sha256: digest("changed") }] },
		{ ...receipt, modules: [{ id: "A", files_parsed: 1, edge_count: 1, units: [{ id: "parser", completed: true }] }] },
		{ ...receipt, edge_digest: digest([["A", "B"]]) },
	]) {
		const result = admitRunnerReceipt(check, { ...pinned, expected_edge_digest: digest([["A", "A"]]) }, value);
		assert.equal(result.coverage.complete, false);
		assert.ok(result.findings.some((finding) => finding.code === "TN-GATE-UNKNOWN" || finding.code === "TN-HEALTH-PROVENANCE"));
	}
});

test("CP0064 rejects noncanonical ordering and unknown producer capability", async () => {
	const { admitRunnerReceipt } = await import("../../../dist/verify/health-supervision.js");
	const reversed = { ...receipt, modules: [{ ...receipt.modules[0]!, units: [...receipt.modules[0]!.units].reverse() }] };
	assert.equal(admitRunnerReceipt(check, pinned, reversed).coverage.complete, false);
	assert.equal(admitRunnerReceipt(check, pinned, { ...receipt, capability: "subject-declared" }).coverage.complete, false);
});
