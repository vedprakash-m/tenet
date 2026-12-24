import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { projectNextActions } from "../../dist/views/next.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { start } = await import("../../runner/dist/index.js");
const { RunnerError } = await import("../../runner/dist/errors.js");
const { readyEligible } = await import("../../runner/dist/runner.js");
const { reserve } = await import("../../runner/dist/state.js");
const { loadCoreApi } = await import("../../runner/dist/core-api.js");

async function repository(t: { after: (cleanup: () => Promise<void>) => void }, label: string) {
	const repo = await tmpRepo(label);
	t.after(repo.cleanup);
	await repo.write("README.md", "initial\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-qm", "initial"]);
	repo.git(["branch", "-m", "main"]);
	const parent = await mkdtemp(path.join(os.tmpdir(), "tenet-careful-origin-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const remote = path.join(parent, "origin.git");
	assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
	assert.equal(spawnSync("git", [`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"], { encoding: "utf8" }).status, 0);
	repo.git(["remote", "add", "origin", remote]);
	repo.git(["push", "origin", "main"]);
	repo.git(["remote", "set-head", "origin", "main"]);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, "-e", "0"] } },
	}));
	return repo;
}

const work = (station = "intake") => ({
	alias: "CP-A", id: "CP-A", station, status: "active", lane: "careful", endpoint: null,
});

const lease = { id: "lease", expires: "2099-01-01T00:00:00Z" };

test("runner reports why a checked-out work branch is waiting", async (t) => {
	const repo = await repository(t, "careful-busy");
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	const errors: Array<{ code: string; message: string; fix: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: ["CP-A"], core: {},
		onError: (error) => errors.push(error),
	});
	assert.equal(result.works[0]?.state, "waiting-human");
	assert.equal(result.works[0]?.code, "TN-RUNNER-BUSY");
	assert.equal(errors.length, 1);
	assert.match(errors[0]?.message ?? "", /checked out|checkout/i);
	assert.match(errors[0]?.fix ?? "", /commit.*switch|switch.*commit/i);
});

test("runner advances intake to define and assigns shape", async (t) => {
	const repo = await repository(t, "careful-intake");
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", branch]);
	repo.git(["switch", "main"]);
	const calls: string[] = [];
	let station = "intake";
	const core = {
		async workNext() {
			return { records_revision: null, work: work(station), next_actions: projectNextActions(work(station), [], undefined, undefined, station === "define" ? "shape" : undefined) };
		},
		async workMove(input: { target: string }) { calls.push(`move:${input.target}`); station = input.target; return { work: work(station), events: [], next: null }; },
		async workAssign(input: { step: string }) { calls.push(`assign:${input.step}`); throw new RunnerError("TN-TEST-STEP", "shape reached", { exitCode: 1 }); },
		async workLease() { return { work: work(station), events: [], next: null, lease }; },
		async workRelease() { return { work: work(station), events: [], next: null }; },
	};
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], core });
	assert.deepEqual(calls, ["move:define", "assign:shape"], JSON.stringify(result));
});

test("runner honors an explicit new-work base without origin HEAD", async (t) => {
	const repo = await repository(t, "careful-base");
	repo.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
	const branch = "tenet/cp-new-test";
	const calls: string[] = [];
	const core = {
		async workNew(input: { cwd: string; base: string }) {
			assert.equal(input.base, "main");
			const packet = path.join(input.cwd, "tenet", "packets", "CP-NEW-test");
			await mkdir(packet, { recursive: true });
			await writeFile(path.join(packet, "packet.yaml"), "id: CP-NEW\n");
			assert.equal(spawnSync("git", ["switch", "-c", branch], { cwd: input.cwd, encoding: "utf8" }).status, 0);
			return { work: { ...work("define"), alias: "CP-NEW", id: "CP-NEW" }, branch, events: [], next: null };
		},
		async workNext() { return { records_revision: null, work: { ...work("define"), alias: "CP-NEW", id: "CP-NEW", status: "done" }, next_actions: [] }; },
		async workLease() { return { work: work(), events: [], next: null, lease }; },
		async workRelease() { return { work: work(), events: [], next: null }; },
	};
	const forge = {
		async preflight() { calls.push("preflight"); },
		async findPullRequests(input: { base: string }) {
			calls.push(`find:${input.base}`);
			assert.equal(repo.git(["ls-remote", "origin", `refs/heads/${branch}`]).trim(), "");
			return [];
		},
		async createDraft(input: { base: string }) {
			calls.push(`create:${input.base}`);
			assert.notEqual(repo.git(["ls-remote", "origin", `refs/heads/${branch}`]).trim(), "");
			return { number: 7, head: branch, base: input.base };
		},
		async ready() {},
		async headForPullRequest() { return branch; },
	};
	const result = await start({ cwd: repo.path, adapter: "command", newWork: { title: "Explicit base", type: "feature", workType: "feature", lane: "careful", base: "main" }, core, forge });
	assert.equal(result.works[0]?.state, "reached", JSON.stringify(result));
	assert.deepEqual(calls, ["preflight", "find:main", "create:main"]);
});

test("runner checks forge access before new-work state or branch creation", async (t) => {
	const repo = await repository(t, "careful-preflight");
	let called = 0;
	const errors: Array<{ code: string }> = [];
	const core = { async workNew() { called += 1; throw new Error("workNew must not run"); } };
	const forge = {
		async preflight() { throw new RunnerError("TN-ENV-GIT-FAILED", "GitHub CLI cannot open pull requests", { exitCode: 3 }); },
		async findPullRequests() { return []; },
		async createDraft() { throw new Error("must not create"); },
		async ready() {},
		async headForPullRequest() { return ""; },
	};
	const result = await start({ cwd: repo.path, adapter: "command", newWork: { title: "Preflight", type: "feature", workType: "feature", lane: "careful", base: "main" }, core, forge, onError: (error) => errors.push(error) });
	assert.equal(result.works[0]?.code, "TN-ENV-GIT-FAILED");
	assert.equal(called, 0);
	assert.equal(errors[0]?.code, "TN-ENV-GIT-FAILED");
	await assert.rejects(stat(path.join(repo.path, ".tenet", "runs", "new")), /ENOENT/);
	await assert.rejects(stat(path.join(repo.path, ".tenet", "runner", "works")), /ENOENT/);
});

test("runner stops successfully at an Owner approval request", async (t) => {
	const repo = await repository(t, "careful-owner");
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", branch]);
	repo.git(["switch", "main"]);
	const core = {
		async workNext() {
			return { records_revision: null, work: work("define"), next_actions: [{
				who: "Owner", action: "decide", command: "tenet decide --work CP-A --option approve request",
				request: { id: "request", name: "approve-definition", options: ["approve"] },
			}] };
		},
		async workLease() { return { work: work("define"), events: [], next: null, lease }; },
		async workRelease() { return { work: work("define"), events: [], next: null }; },
	};
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core });
	assert.equal(result.works[0]?.state, "reached", JSON.stringify(result));
	const errors: Array<{ code: string; fix: string }> = [];
	const waiting = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "done", core, onError: (error) => errors.push(error) });
	assert.equal(waiting.works[0]?.state, "waiting-human");
	assert.equal(errors[0]?.code, "TN-RUNNER-BUSY");
	assert.match(errors[0]?.fix ?? "", /tenet decide --work CP-A/);
});

test("runner refuses a repeated successful move instead of looping", async (t) => {
	const repo = await repository(t, "careful-repeat-move");
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", branch]);
	repo.git(["switch", "main"]);
	let moves = 0;
	const core = {
		async workNext() {
			return { records_revision: null, work: work("intake"), next_actions: [{
				who: "agent", action: "move", command: "tenet move --work CP-A --to define",
			}] };
		},
		async workMove() {
			moves += 1;
			if (moves > 1) throw new RunnerError("TN-TEST-LOOP", "move repeated", { exitCode: 1 });
			return { work: work("define"), events: [], next: null };
		},
		async workLease() { return { work: work(), events: [], next: null, lease }; },
		async workRelease() { return { work: work(), events: [], next: null }; },
	};
	const errors: Array<{ code: string; message: string }> = [];
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], core, onError: (error) => errors.push(error) });
	assert.equal(result.works[0]?.code, "TN-WORK-STALE", JSON.stringify(errors));
	assert.equal(moves, 1);
	assert.match(errors[0]?.message ?? "", /same move|did not advance/i);
});

test("runner never executes a move assigned to the Owner", async (t) => {
	const repo = await repository(t, "careful-owner-move");
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", branch]);
	repo.git(["switch", "main"]);
	let moves = 0;
	const core = {
		async workNext() {
			return { records_revision: null, work: work("intake"), next_actions: [{
				who: "Owner", action: "move", command: "tenet move --work CP-A --to define",
			}] };
		},
		async workMove() { moves += 1; throw new Error("Owner move must not run"); },
		async workLease() { return { work: work(), events: [], next: null, lease }; },
		async workRelease() { return { work: work(), events: [], next: null }; },
	};
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "done", core });
	assert.equal(result.works[0]?.state, "waiting-human");
	assert.equal(moves, 0);
});

for (const [label, action, command] of [
	["escalate command", "escalate", 'tenet escalate --work CP-A --reason "3 blocking evaluations" --trigger 01JDF000000000000000000071'],
	["stop/escalate without command", "stop/escalate", null],
] as const) test(`runner escalates before considering a careful pull request ready (${label})`, async (t) => {
	const repo = await repository(t, "careful-escalate");
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]); repo.git(["commit", "-qm", "packet"]); repo.git(["push", "origin", branch]); repo.git(["switch", "main"]);
	let escalate = false;
	let ready = 0;
	let escalations = 0;
	const escalationArguments: Array<{ reason: string; trigger?: string }> = [];
	const core = {
		async workNext() {
			return { records_revision: null, work: work("define"), next_actions: escalate
				? [{ who: "agent", action, command }]
				: [{ who: "Owner", action: "decide", command: "tenet decide --work CP-A" }] };
		},
		async workLease() { return { work: work(), events: [], next: null, lease }; },
		async workRelease() { return { work: work(), events: [], next: null }; },
		async workEscalate(input: { reason: string; trigger?: string }) {
			escalations += 1; escalationArguments.push({ reason: input.reason, ...(input.trigger ? { trigger: input.trigger } : {}) });
			return { work: work(), events: [], next: null, report: "report" };
		},
	};
	const forge = {
		async findPullRequests() { return []; }, async createDraft() { return { number: 1, head: branch, base: "main" }; },
		async ready() { ready += 1; }, async headForPullRequest() { return branch; },
	};
	await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "approval", core, forge });
	const filename = path.join(repo.path, ".tenet", "runner", "works", "CP-A.json");
	const state = JSON.parse(await readFile(filename, "utf8"));
	state.receipts.pull_request = { number: 1, head: branch, base: "main" };
	await writeFile(filename, JSON.stringify(state));
	escalate = true;
	const result = await start({ cwd: repo.path, adapter: "command", works: ["CP-A"], until: "pull-request", core, forge });
	assert.equal(result.works[0]?.state, "escalated", JSON.stringify(result));
	assert.equal(ready, 0);
	assert.equal(escalations, 1);
	assert.deepEqual(escalationArguments, command ? [{ reason: "3 blocking evaluations", trigger: "01JDF000000000000000000071" }] : [{ reason: "Runner stop threshold reached." }]);
});

test("careful readiness requires approval for the current definition and criteria", async (t) => {
	const repo = await repository(t, "careful-ready-binding");
	const { reservation } = await reserve(repo.path, "CP-A", repo.path, null, new Date(Date.now() + 60_000));
	reservation.launch_intent = { adapter: "command", station: "build", step: "build", attempt: 1, assignment_digest: "sha256:" + "a".repeat(64) };
	reservation.receipts = {
		commit: { commit: "same", tree: "tree", paths: [] },
		push: { remote: "origin", ref: "refs/heads/work", sha: "same" },
	};
	const core = await loadCoreApi();
	const binding = { definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64) };
	let station: string | null = "build";
	reservation.receipts.build_candidate = { commit: "same", ...binding };
	const event = (definition: string, criteria: string) => ({
		type: "decision.made", data: { name: "approve-definition", option: "approve", definition_digest: definition, criteria_digest: criteria },
	});
	const context = (events: Array<ReturnType<typeof event>>) => ({
		core: { ...core, workInspect: async () => ({ events }), workCriteriaBinding: async () => binding,
			definitionAnswer: async () => {
				const latest = [...events].reverse().find((entry) => entry.type === "decision.made" && entry.data.name === "approve-definition");
				return { verdict: latest?.data.option === "approve" && latest.data.definition_digest === binding.definition_digest &&
					latest.data.criteria_digest === binding.criteria_digest ? "approve" : null };
			} },
		stdin: process.stdin, stdout: process.stdout, now: () => new Date(),
	});
	assert.equal(await readyEligible("CP-A", "careful", station, reservation, context([event("old", binding.criteria_digest)])), false);
	assert.equal(await readyEligible("CP-A", "careful", station, reservation, context([event(binding.definition_digest, "old")])), false);
	assert.equal(await readyEligible("CP-A", "careful", station, reservation, context([event(binding.definition_digest, binding.criteria_digest)])), true);
	const ready = () => readyEligible("CP-A", "careful", station, reservation, context([event(binding.definition_digest, binding.criteria_digest)]));
	station = "verify";
	assert.equal(await ready(), true);
	for (const early of ["define", "intake", null]) {
		station = early;
		assert.equal(await ready(), false, `ready at ${early}`);
	}
	station = "verify";
	reservation.receipts.build_candidate = { commit: "an earlier build", ...binding };
	assert.equal(await ready(), false);
	reservation.receipts.build_candidate = { commit: "same", ...binding, criteria_digest: "an earlier definition" };
	assert.equal(await ready(), false);
	delete reservation.receipts.build_candidate;
	assert.equal(await ready(), false);
	station = "build";
	assert.equal(await ready(), false);
});
