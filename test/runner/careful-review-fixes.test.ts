import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], { cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32" });
assert.equal(build.status, 0, build.stdout + build.stderr);
const { start } = await import("../../runner/dist/index.js");
const { readyEligible } = await import("../../runner/dist/runner.js");
const { recoverCreationReservation, reserve } = await import("../../runner/dist/state.js");
const { loadCoreApi } = await import("../../runner/dist/core-api.js");

type Cleanup = { after: (cleanup: () => Promise<void>) => void };
type Reported = { code: string; message: string; fix: string };

async function repository(t: Cleanup, label: string) {
	const repo = await tmpRepo(label);
	t.after(repo.cleanup);
	await repo.write("README.md", "initial\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-qm", "initial"]);
	repo.git(["branch", "-m", "main"]);
	const parent = await mkdtemp(path.join(os.tmpdir(), "tenet-review-origin-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const remote = path.join(parent, "origin.git");
	assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
	repo.git(["remote", "add", "origin", remote]);
	repo.git(["push", "origin", "main"]);
	repo.git(["remote", "set-head", "origin", "main"]);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, "-e", "0"] } },
	}));
	const branch = "tenet/cp-a-test";
	repo.git(["switch", "-c", branch]);
	await repo.write("tenet/packets/CP-A-test/packet.yaml", "id: CP-A\n");
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", branch]);
	repo.git(["switch", "main"]);
	return repo;
}

const work = (station = "define") => ({
	alias: "CP-A", id: "CP-A", station, status: "active", lane: "careful", endpoint: null,
});
const lease = { id: "lease", expires: "2099-01-01T00:00:00Z" };
const ownerAction = { who: "Owner", action: "decide", command: "tenet decide --work CP-A" };

function fakeCore(git: (args: string[]) => string, actions: () => Array<Record<string, unknown>>) {
	const calls = { moves: 0, leases: 0, results: 0, escalations: [] as string[] };
	const core = {
		async workNext() {
			let records: string | null = null;
			try { records = git(["rev-parse", "--verify", "--quiet", "refs/tenet/records"]).trim() || null; } catch { records = null; }
			return { records_revision: records, work: work(), next_actions: actions() };
		},
		async workLease() { calls.leases += 1; return { work: work(), events: [], next: null, lease }; },
		async workRelease() { return { work: work(), events: [], next: null }; },
		async workMove() { calls.moves += 1; return { work: work(), events: [], next: null }; },
		async workResult() { calls.results += 1; throw new Error("must not accept"); },
		async workEscalate(input: { reason: string }) {
			calls.escalations.push(input.reason);
			return { work: work(), events: [], next: null, report: "report" };
		},
	};
	return { core, calls };
}

async function run(cwd: string, core: unknown, until = "approval") {
	const errors: Reported[] = [];
	try {
		const result = await start({ cwd, adapter: "command", works: ["CP-A"], until, core, onError: (error: Reported) => errors.push(error) });
		return { state: result.works[0]?.state as string | undefined, errors };
	} catch (error) {
		errors.push(error as Reported);
		return { state: "threw", errors };
	}
}

test("a withdrawn approval no longer makes a careful change ready", async (t) => {
	const repo = await repository(t, "withdrawn-approval");
	const { reservation } = await reserve(repo.path, "CP-A", repo.path, null, new Date(Date.now() + 60_000));
	reservation.launch_intent = { adapter: "command", station: "build", step: "build", attempt: 1, assignment_digest: `sha256:${"a".repeat(64)}` };
	reservation.receipts = {
		commit: { commit: "same", tree: "tree", paths: [] },
		push: { remote: "origin", ref: "refs/heads/work", sha: "same" },
	};
	const core = await loadCoreApi();
	const binding = { definition_digest: `sha256:${"d".repeat(64)}`, criteria_digest: `sha256:${"c".repeat(64)}` };
	reservation.receipts.build_candidate = { commit: "same", ...binding };
	const decided = (option: string) => ({ type: "decision.made", data: { name: "approve-definition", option, ...binding } });
	const other = { type: "decision.made", data: { name: "resolve-conflict", option: "revise" } };
	const ready = (events: unknown[]) => readyEligible("CP-A", "careful", "build", reservation, {
		core: { ...core, workInspect: async () => ({ events }), workCriteriaBinding: async () => binding,
			definitionAnswer: async () => {
				const latest = [...events].reverse().find((entry) => (entry as { type?: string; data?: { name?: string } }).type === "decision.made" &&
					(entry as { data?: { name?: string } }).data?.name === "approve-definition") as { data?: { option?: string } } | undefined;
				return { verdict: latest?.data?.option === "approve" ? "approve" : latest?.data?.option === "revise" ? "revise" : "unproven" };
			} },
		stdin: process.stdin, stdout: process.stdout, now: () => new Date(),
	});
	assert.equal(await ready([decided("approve"), decided("revise")]), false);
	assert.equal(await ready([decided("approve"), decided("reject")]), false);
	assert.equal(await ready([decided("approve"), other]), true);
	assert.equal(await ready([decided("approve"), decided("revise"), decided("approve")]), true);
});

test("work that waits for the Owner needs no base branch, and agent work still does", async (t) => {
	const repo = await repository(t, "late-base");
	repo.git(["remote", "set-head", "origin", "--delete"]);
	let actions: Array<Record<string, unknown>> = [ownerAction];
	const { core, calls } = fakeCore(repo.git, () => actions);
	const waiting = await run(repo.path, core);
	assert.equal(waiting.state, "reached", JSON.stringify(waiting));
	actions = [{ who: "agent", action: "move", command: "tenet move --work CP-A --to build" }];
	const agent = await run(repo.path, core);
	assert.equal(calls.moves, 0);
	assert.match(JSON.stringify(agent.errors.map(({ message, fix }) => `${message} ${fix}`)), /base branch.*--base/);
});

test("a result left half-saved by an older runner is refused before anything changes", async (t) => {
	const repo = await repository(t, "older-pending");
	const { core, calls } = fakeCore(repo.git, () => [ownerAction]);
	assert.equal((await run(repo.path, core)).state, "reached");
	const filename = path.join(repo.path, ".tenet", "runner", "works", "CP-A.json");
	const state = JSON.parse(await readFile(filename, "utf8"));
	Object.assign(state, { phase: "accepting", expires_at: "2020-01-01T00:00:00Z", pending_acceptance: {
		actor: "agent", result_file: ".tenet/result.json", quick: false, output_paths: [], allowed_paths: [], core_paths: [],
		result_sha256: "0".repeat(64), before_core: { head: "a", files: [] }, before_result: { head: "a", files: [] }, terminal_state: { state: "exited" }, subruns: [],
	} });
	const before = JSON.stringify(state);
	await writeFile(filename, before);
	const leases = calls.leases;
	const refused = await run(repo.path, core);
	assert.match(JSON.stringify(refused.errors.map(({ message, fix }) => `${message} ${fix}`)), /older tenet-runner.*0\.4\.1/);
	assert.equal(calls.leases, leases);
	assert.equal(calls.results, 0);
	assert.equal(await readFile(filename, "utf8"), before);
});

test("retrying start --new refuses the same half-saved result before anything changes", async (t) => {
	const repo = await repository(t, "older-creation");
	await reserve(repo.path, "CP-A", repo.path, null, new Date("2020-01-01T00:00:00Z"), 1, { fingerprint: "same", base_head: "a", base: "main" });
	const filename = path.join(repo.path, ".tenet", "runner", "works", "CP-A.json");
	const state = JSON.parse(await readFile(filename, "utf8"));
	state.identity.boot_id = "an-earlier-boot";
	state.phase = "accepting";
	state.pending_acceptance = { quick: false, result_file: ".tenet/result.json" };
	const before = JSON.stringify(state);
	await writeFile(filename, before);
	await assert.rejects(recoverCreationReservation(repo.path, "same"), (error: Reported) => {
		assert.match(`${error.message} ${error.fix}`, /older tenet-runner.*0\.4\.1/);
		return true;
	});
	assert.equal(await readFile(filename, "utf8"), before);
});

test("a local replacement object cannot make rewritten records look continuous", async (t) => {
	const repo = await repository(t, "replaced-records");
	const commit = (text: string) => repo.git(["commit-tree", "HEAD^{tree}", "-m", text]).trim();
	const push = (revision: string) => repo.git(["push", "--force", "origin", `${revision}:refs/tenet/records`]);
	const { core } = fakeCore(repo.git, () => [ownerAction]);
	const kept = commit("kept");
	push(kept);
	assert.equal((await run(repo.path, core)).state, "reached");
	const rewritten = commit("rewritten");
	push(rewritten);
	repo.git(["replace", "--graft", rewritten, kept]);
	const refused = await run(repo.path, core);
	assert.equal(repo.git(["rev-parse", "refs/tenet/records"]).trim(), kept);
	assert.match(JSON.stringify(refused.errors.map(({ message }) => message)), /do not continue/);
});

for (const place of ["main checkout", "linked worktree"] as const) {
	test(`the runner keeps its records when origin rewrites them (${place})`, async (t) => {
		const repo = await repository(t, "rewritten-records");
		const commit = (parent: string | null, text: string) => repo.git([
			"commit-tree", "HEAD^{tree}", ...(parent ? ["-p", parent] : []), "-m", text,
		]).trim();
		const push = (revision: string) => repo.git(["push", "--force", "origin", `${revision}:refs/tenet/records`]);
		const kept = () => repo.git(["rev-parse", "refs/tenet/records"]).trim();
		let cwd = repo.path;
		if (place === "linked worktree") {
			cwd = path.join(path.dirname(repo.path), `${path.basename(repo.path)}-linked`);
			t.after(() => rm(cwd, { recursive: true, force: true }));
			repo.git(["worktree", "add", "-q", "--detach", cwd]);
			await mkdir(path.join(cwd, ".tenet"), { recursive: true });
			await writeFile(path.join(cwd, ".tenet", "runner.yaml"), await readFile(path.join(repo.path, ".tenet", "runner.yaml"), "utf8"));
		}
		const { core } = fakeCore(repo.git, () => [ownerAction]);
		const first = commit(null, "first");
		push(first);
		assert.equal((await run(cwd, core)).state, "reached");
		assert.equal(kept(), first);
		const second = commit(first, "second");
		push(second);
		assert.equal((await run(cwd, core)).state, "reached");
		assert.equal(kept(), second);
		push(commit(null, "rewritten"));
		const refused = await run(cwd, core);
		assert.equal(kept(), second);
		assert.match(JSON.stringify(refused.errors.map(({ message }) => message)), /do not continue/);
		assert.equal(repo.git(["for-each-ref", "refs/tenet/staging"]).trim(), "");
	});
}

test("the runner acts on an escalation that is not the first action and keeps its whole reason", async (t) => {
	const repo = await repository(t, "second-escalation");
	const { core, calls } = fakeCore(repo.git, () => [
		{ who: "agent", action: "move", command: "tenet move --work CP-A --to build" },
		{ who: "agent", action: "escalate", command: "tenet escalate --work CP-A --reason \"the \\\"shape\\\" step failed\"" },
	]);
	const result = await run(repo.path, core, "done");
	assert.equal(result.state, "escalated", JSON.stringify(result));
	assert.equal(calls.moves, 0);
	assert.deepEqual(calls.escalations, ['the "shape" step failed']);
});
