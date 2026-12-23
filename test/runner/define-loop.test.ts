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

async function assignment(cwd: string, step: string) {
	const value = { schema_version: 1, work: "CP-A", station: "define", step, attempt: 1, card: "tenet/packets/CP-A-test/agent.md", skill: "", allowed_paths: [] };
	const digest = "sha256:" + sha256(jcs(value));
	const filename = `.tenet/runs/CP-A/assignments/define-${step}-1.json`;
	const absolute = path.join(cwd, filename);
	await mkdir(path.dirname(absolute), { recursive: true });
	await writeFile(absolute, JSON.stringify(value, null, 2) + "\n");
	await writeFile(absolute.replace(/\.json$/, ".receipt.json"), JSON.stringify({
		assignment_digest: digest, fence: null, actor: "fixture",
		card: { name: value.card, digest: "sha256:" + sha256("fixture") }, inputs: [], checked_at: "2026-01-01T00:00:00Z",
	}, null, 2) + "\n");
	return { assignment: value, digest, path: filename };
}

async function acceptance(cwd: string, result: Record<string, unknown>) {
	const step = String(result.step);
	const digest = "sha256:" + sha256(jcs(result));
	const accepted = { ...result, accepted_at: "2026-01-01T00:00:00Z", digest };
	const filename = `.tenet/runs/CP-A/results/define-${step}-1.json`;
	const journal = `.tenet/runs/CP-A/journal/${sha256(digest)}.json`;
	await mkdir(path.dirname(path.join(cwd, filename)), { recursive: true });
	await mkdir(path.dirname(path.join(cwd, journal)), { recursive: true });
	await writeFile(path.join(cwd, filename), JSON.stringify(accepted, null, 2) + "\n");
	await writeFile(path.join(cwd, journal), JSON.stringify({ result: accepted, result_path: filename, events: [] }, null, 2) + "\n");
}

async function coreFixture(repo: Awaited<ReturnType<typeof tmpRepo>>, initial = 0) {
	const calls: string[] = [];
	const results: Array<Record<string, unknown>> = [];
	const host = path.join(repo.path, ".tenet", "host.mjs");
	await mkdir(path.dirname(host), { recursive: true });
	await writeFile(host, `
import { readFile } from "node:fs/promises";
const assignment = JSON.parse(await readFile(process.argv[4], "utf8"));
const summary = assignment.step === "review"
  ? { findings: [{ id: "F-1", origin: "introduced", location: "src/a.ts:1", substantiated: true }], status: "complete" }
  : { step: assignment.step };
if (assignment.step === "tests") {
  console.log(JSON.stringify({outputs:[],summary:{step:"tests"}}));
  process.exit(0);
}
console.log(JSON.stringify({ outputs: [], summary }));
`);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"] } },
	}));
	let position = initial;
	const core = {
		async workNext() {
			const action = position === 0 ? { who: "agent", action: "run-loop", command: "tenet assign --step shape --work CP-A" }
				: position === 1 ? { who: "agent", action: "run-loop", command: "tenet assign --step review --work CP-A" }
				: position === 2 ? { who: "recorder", action: "wait-for-approval-request", command: "git fetch --no-tags origin +refs/tenet/records:refs/tenet/records" }
				: position === 3 ? { who: "agent", action: "run-loop", command: "tenet assign --step tests --work CP-A" }
				: { who: "Owner", action: "decide", command: "tenet decide --work CP-A" };
			return { records_revision: null, work, next_actions: [action] };
		},
		async workAssign(input: { cwd: string; step: string }) { calls.push(input.step); return await assignment(input.cwd, input.step); },
		async workResult(input: { cwd: string; file: string }) {
			const result = JSON.parse(await readFile(input.file, "utf8")) as Record<string, unknown>;
			results.push(result); await acceptance(input.cwd, result); position += 1;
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
	return { core, forge, calls, results, approve: () => { position = 3; } };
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
});

test("runner accepts a verified approval from the fetched records ref", async (t) => {
	const repo = await repository(t, "define-recorded");
	repo.git(["remote", "set-url", "origin", "https://github.com/owner/repo.git"]);
	const request = "sha256:" + "1".repeat(64);
	await repo.write("decisions/requests/request.json", JSON.stringify({ request_id: request, repository: "owner/repo", target: "CP-A",
		decision_name: "approve-definition", definition_digest: binding.definition_digest, criteria_digest: binding.criteria_digest }) + "\n");
	await repo.write(`decisions/${"2".repeat(64)}.json`, JSON.stringify({ request_id: request, name: "approve-definition", target: "CP-A",
		kind: "approve", subject: { digest: binding.definition_digest }, "x-criteria-digest": binding.criteria_digest,
		proof: { strength: "forge-verified" } }) + "\n");
	repo.git(["add", "decisions"]); repo.git(["commit", "-qm", "records"]);
	const tip = repo.git(["rev-parse", "HEAD"]).trim();
	repo.git(["update-ref", "refs/tenet/records", tip]);
	const { reservation } = await reserve(repo.path, "CP-A", repo.path, null, new Date(Date.now() + 60_000));
	reservation.launch_intent = { adapter: "command", station: "build", step: "build", attempt: 1, assignment_digest: "sha256:" + "a".repeat(64) };
	reservation.receipts = { commit: { commit: "same", tree: "tree", paths: [] }, push: { remote: "origin", ref: "refs/heads/work", sha: "same" },
		build_candidate: { commit: "same", ...binding } };
	const core = await loadCoreApi();
	const context = { core: { ...core, workInspect: async () => ({ events: [] }), workCriteriaBinding: async () => binding },
		stdin: process.stdin, stdout: process.stdout, now: () => new Date() };
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), false);
	reservation.records_revision = tip;
	assert.equal(await readyEligible("CP-A", "careful", "build", reservation, context), true);
});
