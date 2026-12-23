import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { start } = await import("../../runner/dist/index.js");
const { readyEligible } = await import("../../runner/dist/runner.js");
const { reserve } = await import("../../runner/dist/state.js");
const { loadCoreApi } = await import("../../runner/dist/core-api.js");

const work = { alias: "CP-A", id: "CP-A", station: "define", status: "active", lane: "careful", endpoint: null };
const lease = { id: "lease", expires: "2099-01-01T00:00:00Z" };
const binding = { definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64) };
const policyRevision = "sha256:" + "b".repeat(64);

async function packetBinding(repo: Awaited<ReturnType<typeof tmpRepo>>) {
	repo.git(["switch", "tenet/cp-a-test"]);
	const definition = "# Definition\n\nImplements: R-1\n";
	const criteria = JSON.stringify({ schema_version: 1, work: "CP-A", implements: ["R-1"], acceptance: [] }) + "\n";
	await repo.write("tenet/packets/CP-A-test/definition.md", definition);
	await repo.write("tenet/packets/CP-A-test/criteria.json", criteria);
	repo.git(["add", "tenet/packets"]); repo.git(["commit", "-qm", "definition and criteria"]);
	return { definition_digest: "sha256:" + sha256(Buffer.from(definition)), criteria_digest: "sha256:" + sha256(Buffer.from(criteria)) };
}

async function requestRecord(repo: Awaited<ReturnType<typeof tmpRepo>>, overrides: Record<string, unknown> = {}, current = binding) {
	const input = {
		repository: "owner/repo", work: "pr-1", target: "CP-A",
		subject: { kind: "definition", digest: current.definition_digest }, decision_kind: "approve",
		decision_name: "approve-definition", definition_digest: current.definition_digest, criteria_digest: current.criteria_digest,
		question: "Approve the definition?", choices: [{ id: "1", label: "stop" }, { id: "2", label: "revise" }, { id: "3", label: "approve" }],
		evaluation_id: "eval-1", policy_revision: policyRevision, allowed_actors: ["owner"], ...overrides,
	};
	const request = { ...input, request_id: "sha256:" + sha256(jcs({ domain: "tenet.decision.request.v1", ...input })) };
	await repo.write("decisions/requests/request.json", JSON.stringify(request) + "\n");
	await repo.write("decisions/presentations/request.json", JSON.stringify({
		request_id: request.request_id, repository: "owner/repo", work: "pr-1", evaluation_id: "eval-1",
		commit: "a".repeat(40), presented_at: "2026-01-01T00:00:00Z", visible_source_id: "1",
		proof: { owners: [{ id: "owner", forge_accounts: ["ved"] }], level: "verify", pr_author: "agent", minimum_strength: "forge-verified" },
	}) + "\n");
	repo.git(["add", "decisions"]); repo.git(["commit", "-qm", "request"]);
	return request;
}

async function decisionRecord(repo: Awaited<ReturnType<typeof tmpRepo>>, request: Record<string, unknown>, key: string, overrides: Record<string, unknown> = {}, current = binding) {
	const decision = {
		request_id: request.request_id, name: "approve-definition", target: "CP-A", kind: "approve",
		subject: { kind: "definition", digest: current.definition_digest }, "x-criteria-digest": current.criteria_digest,
		evaluation_id: "eval-1", actor: "owner", proof: { strength: "forge-verified", via: "review", policy_revision: policyRevision },
		...overrides,
	};
	await repo.write(`decisions/${key.repeat(64)}.json`, JSON.stringify(decision) + "\n");
	repo.git(["add", "decisions"]); repo.git(["commit", "-qm", `decision-${key}`]);
	const tip = repo.git(["rev-parse", "HEAD"]).trim();
	repo.git(["update-ref", "refs/tenet/records", tip]);
	return tip;
}

async function rewriteRequest(repo: Awaited<ReturnType<typeof tmpRepo>>, mutate: (request: Record<string, unknown>) => void) {
	const filename = path.join(repo.path, "decisions/requests/request.json");
	const request = JSON.parse(await readFile(filename, "utf8")) as Record<string, unknown>;
	delete request.request_id;
	mutate(request);
	request.request_id = "sha256:" + sha256(jcs({ domain: "tenet.decision.request.v1", ...request }));
	await writeFile(filename, JSON.stringify(request) + "\n");
	for (const relative of ["decisions/presentations/request.json", `decisions/${"2".repeat(64)}.json`]) {
		const pathToRecord = path.join(repo.path, relative);
		const value = JSON.parse(await readFile(pathToRecord, "utf8")) as Record<string, unknown>;
		value.request_id = request.request_id;
		await writeFile(pathToRecord, JSON.stringify(value) + "\n");
	}
}

async function readiness(repo: Awaited<ReturnType<typeof tmpRepo>>, events: Array<{ type: string; time?: string; data?: Record<string, unknown> }> = [], current = binding) {
	const { reservation } = await reserve(repo.path, "CP-A", repo.path, null, new Date(Date.now() + 60_000));
	reservation.branch = "tenet/cp-a-test";
	reservation.launch_intent = { adapter: "command", station: "build", step: "build", attempt: 1, assignment_digest: "sha256:" + "a".repeat(64) };
	reservation.receipts = { commit: { commit: "same", tree: "tree", paths: [] }, push: { remote: "origin", ref: "refs/heads/work", sha: "same" },
		build_candidate: { commit: "same", ...current } };
	const core = await loadCoreApi();
	const context = { core: { ...core, workInspect: async () => ({ events }), workCriteriaBinding: async () => current },
		stdin: process.stdin, stdout: process.stdout, now: () => new Date() };
	return { reservation, context };
}

async function repository(t: { after: (cleanup: () => Promise<void>) => void }, label: string) {
	const repo = await tmpRepo(label);
	t.after(repo.cleanup);
	await repo.write("README.md", "initial\n");
	repo.git(["add", "."]); repo.git(["commit", "-qm", "initial"]); repo.git(["branch", "-m", "main"]);
	const parent = await mkdtemp(path.join(os.tmpdir(), "tenet-define-origin-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const remote = path.join(parent, "origin.git");
	assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
	assert.equal(spawnSync("git", [`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"], { encoding: "utf8" }).status, 0);
	repo.git(["remote", "add", "origin", remote]); repo.git(["push", "origin", "main"]); repo.git(["remote", "set-head", "origin", "main"]);
	repo.git(["switch", "-c", "tenet/cp-a-test"]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]); repo.git(["commit", "-qm", "packet"]); repo.git(["push", "origin", "tenet/cp-a-test"]); repo.git(["switch", "main"]);
	return repo;
}

async function assignment(cwd: string, step: string, station = "define", card = "tenet/packets/CP-A-test/agent.md") {
	const value = { schema_version: 1, work: "CP-A", station, step, attempt: 1, card, skill: "", allowed_paths: [] };
	const digest = "sha256:" + sha256(jcs(value));
	const filename = `.tenet/runs/CP-A/assignments/${station}-${step}-1.json`;
	const absolute = path.join(cwd, filename);
	await mkdir(path.dirname(absolute), { recursive: true });
	await writeFile(absolute, JSON.stringify(value, null, 2) + "\n");
	await writeFile(absolute.replace(/\.json$/, ".receipt.json"), JSON.stringify({
		assignment_digest: digest, fence: null, actor: "fixture",
		card: { name: value.card, digest: "sha256:" + sha256("fixture") }, inputs: [], checked_at: "2026-01-01T00:00:00Z",
	}, null, 2) + "\n");
	return { assignment: value, digest, path: filename };
}

async function acceptance(cwd: string, result: Record<string, unknown>, station = "define") {
	const step = String(result.step);
	const digest = "sha256:" + sha256(jcs(result));
	const accepted = { ...result, accepted_at: "2026-01-01T00:00:00Z", digest };
	const filename = `.tenet/runs/CP-A/results/${station}-${step}-1.json`;
	const journal = `.tenet/runs/CP-A/journal/${sha256(digest)}.json`;
	await mkdir(path.dirname(path.join(cwd, filename)), { recursive: true });
	await mkdir(path.dirname(path.join(cwd, journal)), { recursive: true });
	await writeFile(path.join(cwd, filename), JSON.stringify(accepted, null, 2) + "\n");
	await writeFile(path.join(cwd, journal), JSON.stringify({ result: accepted, result_path: filename, events: [] }, null, 2) + "\n");
}

async function coreFixture(repo: Awaited<ReturnType<typeof tmpRepo>>, initial = 0, advisory?: string, foreign = false, station = "define", missingEvidence = false, options: { card?: string; step?: string; request?: boolean; moveFirst?: boolean } = {}) {
	const calls: string[] = [];
	const results: Array<Record<string, unknown>> = [];
	let moves = 0;
	const host = path.join(repo.path, ".tenet", "host.mjs");
	await mkdir(path.dirname(host), { recursive: true });
	await writeFile(host, `
import { readFile } from "node:fs/promises";
const assignment = JSON.parse(await readFile(process.argv[4], "utf8"));
const summary = assignment.step === "review"
  ? { findings: [{ id: "F-1", origin: "introduced", location: "src/a.ts:1", substantiated: true }], status: "complete" }
  : { step: assignment.step };
if (assignment.step === "tests") {
  console.log(JSON.stringify({outputs:[],summary:{step:"tests"},${missingEvidence ? "" : 'evidence:["AB-1 fails before the change"],'}}));
  process.exit(0);
}
console.log(JSON.stringify({ outputs: [], summary }));
`);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"] } },
	}));
	let position = initial;
	let pinReads = 0;
	const core = {
		async workNext() {
			const action = position === 0 ? { who: "agent", action: "run-loop", command: "tenet assign --step shape --work CP-A" }
				: position === 1 ? initial === -1 ? { who: "Owner", action: "decide", command: "tenet decide --work CP-A" }
					: { who: "agent", action: "run-loop", command: "tenet assign --step review --work CP-A" }
				: position === 2 ? { who: "recorder", action: "wait-for-approval-request", command: "git fetch --no-tags origin +refs/tenet/records:refs/tenet/records" }
				: position === 3 ? { who: "agent", action: "run-loop", command: `tenet assign --step ${options.step ?? "tests"} --work CP-A` }
				: position === -1 ? { who: "agent", action: "move", command: "tenet move --work CP-A --to define" }
				: position === 5 ? { who: "agent", action: "run-loop", command: "tenet assign --step work --work CP-A" }
				: position === 6 ? { who: "agent", action: "run-loop", command: "tenet assign --step inspect --work CP-A" }
				: { who: "Owner", action: "decide", command: "tenet decide --work CP-A" };
			const note = position === 3 && advisory ? [{
				who: "recorder", action: advisory, command: null,
				...(options.request ? { request: { id: "decision", name: "approve-definition" } } : {}),
			}, ...(options.moveFirst && moves === 0 ? [{ who: "agent", action: "move", command: "tenet move --work CP-A --to define" }] : []), action] : [action];
			if (position === 4 && advisory && pinReads++ === 0) return { records_revision: null, work, next_actions: [
				{ who: "recorder", action: advisory, command: null },
				{ who: "agent", action: "run-loop", command: "tenet record --pin-tests --work CP-A" },
			] };
			if (position === 4 || position === 6 && initial === 5) return { records_revision: null, work: { ...work, station }, next_actions: [
				{ who: "Owner", action: "decide", command: "tenet decide --work CP-A" },
			] };
			return { records_revision: null, work: position === -1 ? { ...work, station: "intake" } : { ...work, station }, next_actions: note };
		},
		async workMove(input: { cwd: string; target: string }) {
			assert.equal(input.target, "define");
			moves += 1;
			await writeFile(path.join(input.cwd, "tenet/packets/CP-A-test/packet.yaml"), "id: CP-A\nstage: define\n");
			await mkdir(path.join(input.cwd, "tenet/packets/CP-A-test/events"), { recursive: true });
			await writeFile(path.join(input.cwd, "tenet/packets/CP-A-test/events/move.json"), JSON.stringify({
				id: "01JDF000000000000000000001", prev: [], type: "work.moved", work: "CP-A",
				time: "2026-01-01T00:00:00Z", by: "fixture", data: { station: "define" },
			}) + "\n");
			if (foreign) await writeFile(path.join(input.cwd, "tenet/evil.txt"), "foreign\n");
			position = options.moveFirst ? 3 : 0;
			return { work, events: [], next: null };
		},
		async workAssign(input: { cwd: string; step: string }) { calls.push(input.step); return await assignment(input.cwd, input.step, station, options.card); },
		async workResult(input: { cwd: string; file: string }) {
			const result = JSON.parse(await readFile(input.file, "utf8")) as Record<string, unknown>;
			results.push(result); await acceptance(input.cwd, result, station); position += 1;
			return { work, events: [], next: null, accepted: true };
		},
		async workLease() { return { work, events: [], next: null, lease }; },
		async workRelease() { return { work, events: [], next: null }; },
		async recordRun() { return { work, events: [], next: null }; },
		async workCriteriaBinding() { return binding; },
	};
	const forge = {
		async findPullRequests(input: { head: string; base: string }) { return [{ number: 1, head: input.head, base: input.base }]; },
		async createDraft(input: { head: string; base: string }) { return { number: 1, head: input.head, base: input.base }; },
		async ready() {}, async headForPullRequest() { return "tenet/cp-a-test"; },
	};
	return { core, forge, calls, results, moves: () => moves, approve: () => { position = 3; } };
}

test("runner follows shape to review and passes reviewer findings to core", async (t) => {
	const repo = await repository(t, "define-follow");
	const fixture = await coreFixture(repo);
	const errors: Array<{ message: string }> = [];
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge, onError: (error) => errors.push(error) });
	assert.deepEqual(fixture.calls, ["shape", "review"], JSON.stringify(result));
	assert.equal(result.works[0]?.state, "waiting-human", JSON.stringify(result));
	assert.match(errors[0]?.message ?? "", /recorder.*approval request/i);
	const proposed = fixture.results[1]?.proposed_events as Array<{ type: string; data: { kind: string; payload: { findings: unknown[] } } }>;
	assert.equal(proposed?.[0]?.type, "evidence.recorded");
	assert.equal(proposed?.[0]?.data.kind, "review");
	assert.equal(proposed?.[0]?.data.payload.findings.length, 1);
});

test("runner waits for the recorder without running its fetch command", async (t) => {
	const repo = await repository(t, "define-recorder");
	const fixture = await coreFixture(repo, 2);
	const errors: Array<{ message: string }> = [];
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge, onError: (error) => errors.push(error) });
	assert.equal(result.works[0]?.state, "waiting-human", JSON.stringify(result));
	assert.deepEqual(fixture.calls, []);
	assert.match(errors[0]?.message ?? "", /recorder.*approval request/i);
});

test("runner starts tests after approval without redispatching shape or review", async (t) => {
	const repo = await repository(t, "define-tests");
	const fixture = await coreFixture(repo);
	const first = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.equal(first.works[0]?.state, "waiting-human", JSON.stringify(first));
	assert.deepEqual(fixture.calls, ["shape", "review"]);
	fixture.approve();
	const resumed = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.equal(resumed.works[0]?.state, "reached", JSON.stringify(resumed));
	assert.deepEqual(fixture.calls, ["shape", "review", "tests"]);
	assert.deepEqual(fixture.results[2]?.evidence, ["AB-1 fails before the change"]);
});

test("runner ignores only approval-detected-only when a runnable step is offered", async (t) => {
	const repo = await repository(t, "define-advisory");
	const fixture = await coreFixture(repo, 3, "approval-detected-only");
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, ["tests"], JSON.stringify(result));
	assert.equal(result.works[0]?.state, "reached", JSON.stringify(result));
});

test("runner still stops for another recorder action beside runnable tests", async (t) => {
	const repo = await repository(t, "define-recorder-block");
	const fixture = await coreFixture(repo, 3, "wait-for-approval-request");
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, []);
	assert.equal(result.works[0]?.state, "waiting-human", JSON.stringify(result));
});

test("runner commits and pushes the intake move with the shape step", async (t) => {
	const repo = await repository(t, "define-move-publication");
	const fixture = await coreFixture(repo, -1);
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, ["shape"], JSON.stringify(result));
	const tip = repo.git(["ls-remote", "origin", "refs/heads/tenet/cp-a-test"]).split(/\s+/)[0];
	assert.ok(tip);
	assert.match(repo.git(["show", `${tip}:tenet/packets/CP-A-test/packet.yaml`]), /stage: define/);
	const event = JSON.parse(repo.git(["show", `${tip}:tenet/packets/CP-A-test/events/move.json`]));
	assert.equal(event.type, "work.moved");
});

test("runner refuses a foreign path written by the intake move", async (t) => {
	const repo = await repository(t, "define-move-foreign");
	const fixture = await coreFixture(repo, -1, undefined, true);
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, []);
	assert.equal(result.works[0]?.code, "TN-RUNNER-CONFIG", JSON.stringify(result));
});

test("runner runs the pin script beside approval-detected-only", async (t) => {
	const repo = await repository(t, "define-pin-script");
	const fixture = await coreFixture(repo, 4, "approval-detected-only");
	const marker = path.join(repo.path, ".tenet", "pin-ran");
	const bin = path.join(repo.path, ".tenet", "bin");
	await mkdir(bin, { recursive: true });
	if (process.platform === "win32") {
		await writeFile(path.join(bin, "tenet.cmd"), `@echo off\r\nnode -e "require('node:fs').writeFileSync(process.argv[1],'yes')" "${marker.replaceAll("\\", "\\\\")}"\r\n`);
	} else {
		await writeFile(path.join(bin, "tenet"), `#!/bin/sh\nprintf yes > '${marker}'\n`, { mode: 0o755 });
	}
	const old = process.env.PATH;
	process.env.PATH = `${bin}${path.delimiter}${old ?? ""}`;
	t.after(() => { process.env.PATH = old; });
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.equal(await readFile(marker, "utf8"), "yes");
	assert.equal(result.works[0]?.state, "reached", JSON.stringify(result));
});

test("runner refuses test-writer output without real baseline evidence", async (t) => {
	const repo = await repository(t, "define-missing-evidence");
	const fixture = await coreFixture(repo, 3, undefined, false, "define", true);
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, ["tests"]);
	assert.deepEqual(fixture.results, []);
	assert.equal(result.works[0]?.code, "TN-WORK-PIN", JSON.stringify(result));
});

test("runner requires evidence for the test-writer card path on a custom step", async (t) => {
	const repo = await repository(t, "define-custom-test-writer");
	const fixture = await coreFixture(repo, 3, undefined, false, "define", true, { card: "kit/agents/test-writer.md", step: "write-tests" });
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, ["write-tests"]);
	assert.deepEqual(fixture.results, []);
	assert.equal(result.works[0]?.code, "TN-WORK-PIN", JSON.stringify(result));
});

test("runner waits for an approval-detected-only request instead of running tests", async (t) => {
	const repo = await repository(t, "define-advisory-request");
	const fixture = await coreFixture(repo, 3, "approval-detected-only", false, "define", false, { request: true });
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.deepEqual(fixture.calls, []);
	assert.equal(result.works[0]?.state, "waiting-human", JSON.stringify(result));
});

test("runner preserves a move before runnable tests beside the approval advisory", async (t) => {
	const repo = await repository(t, "define-advisory-move");
	const fixture = await coreFixture(repo, 3, "approval-detected-only", false, "define", false, { moveFirst: true });
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.equal(fixture.moves(), 1, JSON.stringify(result));
	assert.deepEqual(fixture.calls, ["tests"]);
	assert.equal(result.works[0]?.state, "reached", JSON.stringify(result));
});

for (const [station, position] of [["build", 5], ["verify", 6]] as const) test(`runner publishes an external ${station} move with its next agent step`, async (t) => {
	const repo = await repository(t, `external-${station}`);
	const fixture = await coreFixture(repo, position, undefined, false, station);
	const worktree = path.join(repo.path, ".tenet/runs/CP-A/worktree");
	await mkdir(path.dirname(worktree), { recursive: true });
	repo.git(["worktree", "add", worktree, "tenet/cp-a-test"]);
	await writeFile(path.join(worktree, "tenet/packets/CP-A-test/packet.yaml"), `id: CP-A\nstage: ${station}\n`);
	await mkdir(path.join(worktree, "tenet/packets/CP-A-test/events"), { recursive: true });
	await writeFile(path.join(worktree, "tenet/packets/CP-A-test/events/01JDF000000000000000000002.json"), JSON.stringify({
		id: "01JDF000000000000000000002", prev: [], type: "work.moved", work: "CP-A",
		time: "2026-01-01T00:00:00Z", by: "fixture", data: { station },
	}) + "\n");
	await writeFile(path.join(worktree, "tenet/packets/CP-A-test/unrelated.txt"), "not a move\n");
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core: fixture.core, forge: fixture.forge });
	assert.ok(result.works[0]?.state === "reached" || result.works[0]?.state === "waiting-ci", JSON.stringify(result));
	assert.deepEqual(fixture.calls, [station === "build" ? "work" : "inspect"]);
	const tip = repo.git(["ls-remote", "origin", "refs/heads/tenet/cp-a-test"]).split(/\s+/)[0];
	assert.match(repo.git(["show", `${tip}:tenet/packets/CP-A-test/packet.yaml`]), new RegExp(`stage: ${station}`));
	assert.equal(JSON.parse(repo.git(["show", `${tip}:tenet/packets/CP-A-test/events/01JDF000000000000000000002.json`])).type, "work.moved");
	assert.equal(repo.git(["ls-tree", "-r", "--name-only", tip, "--", "tenet/packets/CP-A-test/unrelated.txt"]).trim(), "");
});

test("runner accepts a verified approval from the fetched records ref", async (t) => {
	const repo = await repository(t, "define-recorded");
	repo.git(["remote", "set-url", "origin", "https://github.com/owner/repo.git"]);
	const current = await packetBinding(repo);
	const request = await requestRecord(repo, {}, current);
	const tip = await decisionRecord(repo, request, "2", {}, current);
	const { reservation, context } = await readiness(repo, [], current);
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), false);
	reservation.records_revision = tip;
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), true);
});

test("runner uses the shared verdict for a matching local approval", async (t) => {
	const repo = await repository(t, "define-local-shared");
	const current = await packetBinding(repo);
	const event = (option: string) => ({ type: "decision.made", time: "2026-01-01T00:00:00Z",
		data: { name: "approve-definition", option, ...current } });
	const events = [event("approve")];
	const { reservation, context } = await readiness(repo, events, current);
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), true);
	events.push(event("revise"));
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), false);
});

for (const choice of ["1", "2"]) test(`runner refuses a later recorded choice ${choice} after approval`, async (t) => {
	const repo = await repository(t, `define-withdrawn-${choice}`);
	repo.git(["remote", "set-url", "origin", "https://github.com/owner/repo.git"]);
	const current = await packetBinding(repo);
	const request = await requestRecord(repo, {}, current);
	await decisionRecord(repo, request, "f", {}, current);
	const tip = await decisionRecord(repo, request, "1", { kind: "choose", choice_id: choice }, current);
	const { reservation, context } = await readiness(repo, [], current);
	reservation.records_revision = tip;
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), false);
});

test("a later recorded revise withdraws a matching local approval", async (t) => {
	const repo = await repository(t, "define-local-withdrawn");
	repo.git(["remote", "set-url", "origin", "https://github.com/owner/repo.git"]);
	const current = await packetBinding(repo);
	const request = await requestRecord(repo, {}, current);
	const tip = await decisionRecord(repo, request, "3", { kind: "choose", choice_id: "2" }, current);
	const { reservation, context } = await readiness(repo, [{ type: "decision.made", time: "2026-01-01T00:00:00Z", data: {
		name: "approve-definition", option: "approve", ...current,
	} }], current);
	reservation.records_revision = tip;
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), false);
});

for (const [label, mutation] of [
	["missing presentation", async (repo: Awaited<ReturnType<typeof tmpRepo>>) => { await rm(path.join(repo.path, "decisions/presentations/request.json")); }],
	["wrong request hash", async (repo: Awaited<ReturnType<typeof tmpRepo>>) => {
		const filename = path.join(repo.path, "decisions/requests/request.json");
		const request = JSON.parse(await readFile(filename, "utf8")) as Record<string, unknown>;
		request.question = "Changed without a new request ID";
		await writeFile(filename, JSON.stringify(request) + "\n");
	}],
	["wrong decision kind", async (repo: Awaited<ReturnType<typeof tmpRepo>>) => {
		await rewriteRequest(repo, (request) => { request.decision_kind = "choose"; });
	}],
	["wrong request work", async (repo: Awaited<ReturnType<typeof tmpRepo>>) => {
		await rewriteRequest(repo, (request) => { request.work = "CP-A"; });
	}],
	["wrong actor", async (repo: Awaited<ReturnType<typeof tmpRepo>>) => {
		const filename = path.join(repo.path, `decisions/${"2".repeat(64)}.json`);
		const decision = JSON.parse(await readFile(filename, "utf8")) as Record<string, unknown>;
		decision.actor = "mallory"; await writeFile(filename, JSON.stringify(decision) + "\n");
	}],
	["wrong evaluation", async (repo: Awaited<ReturnType<typeof tmpRepo>>) => {
		const filename = path.join(repo.path, `decisions/${"2".repeat(64)}.json`);
		const decision = JSON.parse(await readFile(filename, "utf8")) as Record<string, unknown>;
		decision.evaluation_id = "eval-wrong"; await writeFile(filename, JSON.stringify(decision) + "\n");
	}],
] as const) test(`runner refuses recorded approval with ${label}`, async (t) => {
	const repo = await repository(t, `define-invalid-${label.replaceAll(" ", "-")}`);
	repo.git(["remote", "set-url", "origin", "https://github.com/owner/repo.git"]);
	const current = await packetBinding(repo);
	const request = await requestRecord(repo, {}, current);
	await decisionRecord(repo, request, "2", {}, current);
	await mutation(repo);
	repo.git(["add", "-A"]); repo.git(["commit", "-qm", "mutate"]);
	const tip = repo.git(["rev-parse", "HEAD"]).trim();
	repo.git(["update-ref", "refs/tenet/records", tip]);
	const { reservation, context } = await readiness(repo, [], current);
	reservation.records_revision = tip;
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), false);
});
