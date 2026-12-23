import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";

const digest = (value: unknown) => "sha256:" + sha256(jcs(value));
const raw = (value: Buffer) => "sha256:" + sha256(value);
const edge = { from: "A", to: "A" };
const report = (edges = [edge]) => Buffer.from(JSON.stringify({
	schema_version: 1, coverage: { complete: true, analyzed_modules: ["A"] }, scope_digest: digest("scope"),
	entries: [{ kind: "finding_set", area: "area", indicator: "architecture", findings: [], architecture_graph: { modules: ["A"], edges: edges.map(({ from, to }) => ({ from_module: from, to_module: to })) } }],
}));

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
	const cwd = await mkdtemp(path.join(os.tmpdir(), "tenet-supervision-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const source = Buffer.from("source");
	await writeFile(path.join(cwd, "a.ts"), source);
	const script = path.join(cwd, "checker.mjs");
	await writeFile(script, `import fs from "node:fs"; const send = (value) => fs.writeSync(3, JSON.stringify(value) + "\\n");
const mode = process.argv[2];
if (mode === "no-telemetry") { process.stdout.write(Buffer.from(process.argv[4], "base64")); process.exit(0); }
send({ type: "file", path: "a.ts", source_sha256: process.argv[3] });
send({ type: "unit", module: "A", id: "parser", completed: true, files_parsed: 1 });
send({ type: "unit", module: "A", id: "edges", completed: true, edges: mode === "substitute" ? [{ from: "A", to: "B" }] : [{ from: "A", to: "A" }] });
if (mode === "partial") process.exit(0);
process.stdout.write(Buffer.from(process.argv[4], "base64"));
`);
	const executable = process.execPath;
	const config = Buffer.from("pinned checker config");
	const scope = { digest: digest("scope"), files: [{ path: "a.ts", source_sha256: raw(source) }], modules: [{ id: "A", units: ["edges", "parser"] }] };
	const binding = { repository: "owner/repo", run_id: "run", attempt: 1, check: "health", slot: "report", tested_commit: "tested", base_commit: "base",
		executable_sha256: raw(await readFile(executable)), config_sha256: raw(config), expected_scope: scope };
	const command = (mode = "ok", bytes = report()) => ({ executable, args: [script, mode, raw(source), bytes.toString("base64")], config });
	return { cwd, binding, command };
}

test("CP0064 built-in checker launches the pinned executable directly and observes independent telemetry", async (t) => {
	const { superviseHealthCheck } = await import("../../../dist/verify/health-supervision.js");
	const proof = await fixture(t);
	const value = await superviseHealthCheck(proof.binding.expected_scope, proof.command(), { cwd: proof.cwd, binding: proof.binding });
	assert.deepEqual(value.findings, []);
	assert.deepEqual(value.report, report());
	assert.equal(value.runner_receipt?.capability, "built-in-verifier");
	assert.deepEqual(value.runner_receipt?.files, proof.binding.expected_scope.files);
	assert.deepEqual(value.runner_receipt?.modules, [{ id: "A", files_parsed: 1, edge_count: 1, units: [{ id: "edges", completed: true }, { id: "parser", completed: true }] }]);
});

test("CP0064 detects a silent cycle edge omission and equal-count substitution", async (t) => {
	const { superviseHealthCheck } = await import("../../../dist/verify/health-supervision.js");
	const proof = await fixture(t);
	const omitted = await superviseHealthCheck(proof.binding.expected_scope, proof.command("ok", report([])), { cwd: proof.cwd, binding: proof.binding });
	assert.equal(omitted.runner_receipt, null);
	assert.ok(omitted.findings.some((finding) => finding.code === "TN-HEALTH-PROVENANCE"));
	const substituted = await superviseHealthCheck(proof.binding.expected_scope, proof.command("substitute"), { cwd: proof.cwd, binding: proof.binding });
	assert.equal(substituted.runner_receipt, null);
	assert.ok(substituted.findings.some((finding) => finding.code === "TN-HEALTH-PROVENANCE"));
});

test("CP0064 refuses wrong executable/config and never starts the checker", async (t) => {
	const { superviseHealthCheck } = await import("../../../dist/verify/health-supervision.js");
	const proof = await fixture(t);
	const bad = await superviseHealthCheck(proof.binding.expected_scope, proof.command(), { cwd: proof.cwd, binding: { ...proof.binding, executable_sha256: digest("other") } });
	assert.equal(bad.runner_receipt, null);
	assert.ok(bad.findings.some((finding) => finding.code === "TN-HEALTH-PROVENANCE"));
	const changed = await superviseHealthCheck(proof.binding.expected_scope, { ...proof.command(), config: Buffer.from("changed") }, { cwd: proof.cwd, binding: proof.binding });
	assert.equal(changed.runner_receipt, null);
	assert.ok(changed.findings.some((finding) => finding.code === "TN-HEALTH-PROVENANCE"));
});

test("CP0064 does not grant a receipt for missing telemetry or a failed checker", async (t) => {
	const { superviseHealthCheck } = await import("../../../dist/verify/health-supervision.js");
	const proof = await fixture(t);
	const missing = await superviseHealthCheck({ ...proof.binding.expected_scope, files: [{ path: "missing.ts", source_sha256: digest("missing") }] }, proof.command(), { cwd: proof.cwd, binding: proof.binding });
	assert.equal(missing.runner_receipt, null);
	assert.ok(missing.findings.some((finding) => finding.code === "TN-GATE-UNKNOWN"));
	const noTelemetry = await superviseHealthCheck(proof.binding.expected_scope, proof.command("no-telemetry"), { cwd: proof.cwd, binding: proof.binding });
	assert.equal(noTelemetry.runner_receipt, null);
	assert.ok(noTelemetry.findings.some((finding) => finding.code === "TN-GATE-UNKNOWN"));
	const failed = await superviseHealthCheck(proof.binding.expected_scope, { ...proof.command(), args: ["-e", "process.exit(2)"] }, { cwd: proof.cwd, binding: proof.binding });
	assert.equal(failed.runner_receipt, null);
	assert.ok(failed.findings.some((finding) => finding.code === "TN-GATE-UNKNOWN"));
});

test("CP0064 run-checks uses Tenet's protected checker without project setup and keeps raw checks advisory", async (t) => {
	const { runChecks } = await import("../../../dist/verify/run-checks.js");
	const proof = await fixture(t);
	const policy = { standard: "0.1.1", level: "verify" as const, checks: { health: {
		run: "must-not-run", setup: ["must-not-run"], report: "tenet-health-json", inputs: [],
		tool: { name: "tenet", version: "1", config_digest: proof.binding.config_sha256 },
	} } };
	const options = { cwd: proof.cwd, repository: "owner/repo", directory: "bundle",
		run: { id: "run", attempt: 1, workflow: "health", job: "health", index: 0 },
		tested: { kind: "head" as const, commit: "tested", head: "tested", base: "base" },
		health_supervision: { health: { scope: proof.binding.expected_scope, command: proof.command(), executable_sha256: proof.binding.executable_sha256, config_sha256: proof.binding.config_sha256 } } };
	const deps = { check: async () => ({ findings: [], summary: { errors: 0, warnings: 0, advises: 0 } }), touched: async () => [], deltas: async () => [],
		execute: async () => { throw new Error("project setup must not run"); } };
	const result = await runChecks(policy, options, deps);
	assert.equal(result.bundle.checks[0]?.outcome, "success");
	assert.equal(result.bundle.checks[0]?.runner_receipt?.capability, "built-in-verifier");
	assert.deepEqual(result.files.get("reports/health.json"), report());
	const raw = await runChecks(policy, { ...options, directory: "raw", health_supervision: {} }, {
		...deps, execute: async () => ({ exitCode: 0, stdout: report(), timedOut: false }),
	});
	assert.equal(raw.bundle.checks[0]?.runner_receipt, undefined);
});
