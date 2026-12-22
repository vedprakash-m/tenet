import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateGate } from "../../../dist/kernel/gate.js";
import { replayWorkGraph } from "../../../dist/kernel/reduce.js";
import { loadKit } from "../../../dist/policy/kit.js";
import { loadPolicy } from "../../../dist/policy/load.js";
import { resolveCitations } from "../../../dist/specs/citations.js";
import { parseDoc } from "../../../dist/specs/parse.js";

const instant = "2026-12-22T12:00:00Z";
const work = "CP-1234";
const id = (value: string) => value.toUpperCase().padStart(26, "0");
const event = (value: string, type: string, prev: string[] = [], data = {}, itemWork = work) => ({ id: id(value), work: itemWork, type, prev: prev.map(id), data });

test("[AB-1] TN-CITE-TEST is emitted for an absent test segment", () => {
	const doc = parseDoc("intent.md", ["---", "tenet: {spec: 1}", "sections: {}", "---", "## Requirements", "- R-1 A test. {origin: observed; cites: test: retry.test.ts > absent}"].join("\n"));
	const findings = resolveCitations(doc, (file) => file === "retry.test.ts" ? "test('other', () => {});" : null);
	assert.equal(findings[0]?.code, "TN-CITE-TEST");
});

test("[AB-2] TN-SPEC-DUP-SECTION is emitted for duplicate headings", () => {
	const doc = parseDoc("intent.md", ["---", "tenet: {spec: 1}", "sections: {}", "---", "## Repeated", "first", "## Repeated", "second"].join("\n"));
	assert.ok(doc.problems.some((finding) => finding.code === "TN-SPEC-DUP-SECTION"));
});

test("[AB-3] TN-KIT-MISSING is emitted for an absent kit", async (t) => {
	const cwd = await mkdtemp(path.join(os.tmpdir(), "tenet-code-kit-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	await writeFile(path.join(cwd, "tenet.yaml"), "standard: 0.1.0-alpha.0\n");
	const policy = await loadPolicy({ cwd });
	await assert.rejects(loadKit({ ...policy, kit_path: "missing-kit" }), (error) => error.code === "TN-KIT-MISSING");
});

test("[AB-4] TN-KIT-INVALID is emitted for an unsupported kit entry", async (t) => {
	const cwd = await mkdtemp(path.join(os.tmpdir(), "tenet-code-kit-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const kit = path.join(cwd, "kit");
	const target = path.join(cwd, "target");
	await writeFile(path.join(cwd, "tenet.yaml"), "standard: 0.1.0-alpha.0\n");
	await mkdir(kit);
	await mkdir(target);
	await symlink(target, path.join(kit, "link"), process.platform === "win32" ? "junction" : "dir");
	const policy = await loadPolicy({ cwd });
	await assert.rejects(loadKit({ ...policy, kit_path: "kit" }), (error) => error.code === "TN-KIT-INVALID");
});

test("[AB-5] TN-EV-NO-CREATE is emitted without a canonical creation", () => {
	const result = replayWorkGraph([], work, {}, instant);
	assert.ok(result.findings.some((finding) => finding.code === "TN-EV-NO-CREATE"));
});

test("[AB-6] TN-EV-CROSS-WORK is emitted for a predecessor from another work", () => {
	const result = replayWorkGraph([event("a", "work.created", [], { station: "intake" }), event("b", "work.changed", ["x"]), event("x", "work.created", [], { station: "intake" }, "CP-9999")], work, {}, instant);
	assert.ok(result.findings.some((finding) => finding.code === "TN-EV-CROSS-WORK"));
});

test("[AB-7] TN-EV-RESOLVE is emitted for an incomplete eligible resolution", async () => {
	const fixture = JSON.parse(await readFile(path.resolve("pkg/conformance/events/n05-stale-forge-and-incomplete-resolve/input.json"), "utf8"));
	const result = replayWorkGraph(fixture.incomplete_resolve_events, fixture.incomplete_resolve_events[0].work, {}, "2026-11-23T12:10:00Z", new Set(fixture.incomplete_resolve_events.filter((event) => event.type === "decision.made").map((event) => event.id)));
	assert.ok(result.findings.some((finding) => finding.code === "TN-EV-RESOLVE"));
});

const gate = (overrides = {}) => ({ evaluated_at: instant, work: { id: work, station: "build" }, subject: { kind: "work", digest: "sha256:" + "a".repeat(64) }, policy: { level: "observe" }, claims: [], evidence: [], decisions: [], ...overrides });

test("[AB-8] TN-GATE-FROZEN is emitted for frozen work", () => {
	assert.ok(evaluateGate(gate({ frozen: true })).reasons.includes("TN-GATE-FROZEN"));
});

test("[AB-9] TN-GATE-CONFLICT is emitted for conflicting work", () => {
	assert.ok(evaluateGate(gate({ conflict: { ids: ["a", "b"] } })).reasons.includes("TN-GATE-CONFLICT"));
});

test("[AB-10] TN-GATE-STOP is emitted when a stop threshold is met", () => {
	assert.ok(evaluateGate(gate({ stop: { threshold: "failing", value: 3 } })).reasons.includes("TN-GATE-STOP"));
});
