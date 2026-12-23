import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { loadCoreApi, start } = await import("../../runner/dist/index.js");
const sink = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
const streams = (cwd: string) => ({ cwd, stdin: process.stdin, stdout: sink(), now: () => new Date() });

async function fixture(t: { after: (cleanup: () => Promise<void> | void) => void }) {
	const repo = await tmpRepo("careful-recovery");
	t.after(repo.cleanup);
	await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
	await repo.write("tenet.yaml", "standard: 0.4.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
	await repo.write(".gitignore", ".tenet/\n");
	repo.git(["add", "."]); repo.git(["commit", "-qm", "initial"]); repo.git(["branch", "-m", "main"]);
	const external = await mkdtemp(path.join(os.tmpdir(), "tenet-careful-recovery-"));
	t.after(() => rm(external, { recursive: true, force: true }));
	const remote = path.join(external, "origin.git");
	assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
	assert.equal(spawnSync("git", [`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"], { encoding: "utf8" }).status, 0);
	repo.git(["remote", "add", "origin", remote]); repo.git(["push", "origin", "main"]); repo.git(["remote", "set-head", "origin", "main"]);
	const marker = path.join(external, "host");
	const hold = path.join(external, "hold");
	const host = path.join(external, "host.mjs");
	await writeFile(host, `
import { createHash } from "node:crypto";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
const assignment = JSON.parse(await readFile(process.argv[4], "utf8"));
await writeFile(${JSON.stringify(marker)}, String(process.pid));
await import("node:fs/promises").then((fs) => fs.appendFile(${JSON.stringify(marker + ".steps")}, assignment.step + "\\n"));
if (await stat(${JSON.stringify(hold)}).then(() => true, () => false)) setInterval(() => {}, 1000);
else if (assignment.step === "review") console.log(JSON.stringify({outputs:[],summary:{findings:[],status:"complete"}}));
else {
  const packets = "tenet/packets";
  const packet = (await readdir(packets)).find((name) => name.startsWith(assignment.work + "-"));
  const definition = path.join(packets, packet, "definition.md");
  const criteria = path.join(packets, packet, "criteria.json");
  await writeFile(definition, "---\\nallowed_paths: [src/**, test/**]\\n---\\n# Definition\\n\\nImplements: R-1\\n\\n- AB-1 Recovery works.\\n");
  await writeFile(criteria, JSON.stringify({schema_version:1,work:assignment.work,implements:["R-1"],acceptance:[{id:"AB-1",text:"Recovery works.",class:"scope-bound",methods:["review"],pass_rule:"binary",test_ids:["tenet_AB_1"]}]},null,2)+"\\n");
  const outputs = [];
  for (const file of [definition, criteria]) outputs.push(file.replaceAll("\\\\", "/")+"@sha256:"+createHash("sha256").update(await readFile(file)).digest("hex"));
  console.log(JSON.stringify({outputs}));
}
`);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"] } },
	}));
	const core = await loadCoreApi();
	const created = await core.workNew({ ...streams(repo.path), title: "Recovery careful", type: "feature", work_type: "feature", lane: "careful", base: "main" });
	assert.ok(created.work?.alias); assert.ok(created.branch);
	repo.git(["add", "tenet"]); repo.git(["commit", "-qm", "packet"]); repo.git(["push", "origin", created.branch]); repo.git(["switch", "main"]);
	const forge = {
		async findPullRequests(input: { head: string; base: string }) { return [{ number: 1, head: input.head, base: input.base }]; },
		async createDraft(input: { head: string; base: string }) { return { number: 1, head: input.head, base: input.base }; },
		async ready() {}, async headForPullRequest() { return created.branch ?? ""; },
	};
	return { repo, core, work: created.work.alias, marker, hold, forge };
}

function child(repo: string, work: string, pauseAcceptance = false) {
	const script = path.join(repo, ".tenet", "runner-child.mjs");
	return writeFile(script, `
const { start, loadCoreApi } = await import(${JSON.stringify(new URL("../../runner/dist/index.js", import.meta.url).href)});
const core = await loadCoreApi();
if (process.env.TENET_PAUSE_ACCEPTANCE === "1") {
  const real = core.workResult;
  core.workResult = async (input) => {
    const result = await real(input);
    await import("node:fs/promises").then((fs) => fs.writeFile(${JSON.stringify(path.join(repo, ".tenet", "acceptance-ready"))}, "ready"));
    await new Promise(() => setInterval(() => {}, 1000));
    return result;
  };
}
const forge = { async findPullRequests(input) { return [{number:1,head:input.head,base:input.base}]; }, async createDraft(input) { return {number:1,head:input.head,base:input.base}; }, async ready() {}, async headForPullRequest() { return ""; } };
const result = await start({cwd:${JSON.stringify(repo)},adapter:"command",works:[${JSON.stringify(work)}],until:"approval",core,forge});
console.log(JSON.stringify(result));
`).then(() => {
		const process = spawn(processExec(), [script], {
			cwd: repo, stdio: "inherit",
			env: { ...globalThis.process.env, ...(pauseAcceptance ? { TENET_PAUSE_ACCEPTANCE: "1" } : {}) },
		});
		return process;
	});
}

function processExec(): string { return process.execPath; }

async function waitFor(predicate: () => Promise<boolean>, milliseconds = 60_000): Promise<void> {
	const deadline = Date.now() + milliseconds;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.fail("recovery condition did not become true");
}

async function exited(child: ReturnType<typeof spawn>): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

test("killing the runner after host launch leaves an actionable next start", async (t) => {
	const { repo, core, work, marker, hold, forge } = await fixture(t);
	await writeFile(hold, "hold");
	const runner = await child(repo.path, work);
	t.after(() => { if (runner.exitCode === null) runner.kill(); });
	await waitFor(() => stat(marker).then(() => true, () => false));
	const host = Number(await readFile(marker, "utf8"));
	t.after(() => { try { process.kill(host); } catch {} });
	runner.kill();
	await exited(runner);
	await rm(hold, { force: true });
	try { process.kill(host); } catch {}
	const errors: Array<{ code: string; fix: string }> = [];
	const next = await start({ cwd: repo.path, adapter: "command", works: [work], until: "approval", core, forge, onError: (error) => errors.push(error) });
	assert.ok(next.works[0]?.state === "reached" || next.works[0]?.state === "waiting-ci" ||
		(next.works[0]?.code === "TN-RUNNER-BUSY" && /stop/i.test(errors[0]?.fix ?? "")), JSON.stringify({ next, errors }));
});

test("killing during acceptance replays the journal and continues", async (t) => {
	const { repo, core, work, marker, forge } = await fixture(t);
	const runner = await child(repo.path, work, true);
	t.after(() => { if (runner.exitCode === null) runner.kill(); });
	const journal = path.join(repo.path, ".tenet", "runs", work, "worktree", ".tenet", "runs", work, "journal");
	const reservation = path.join(repo.path, ".tenet", "runner", "works", `${work}.json`);
	try {
		await waitFor(() => stat(marker).then(() => true, () => false));
		await waitFor(() => stat(path.join(repo.path, ".tenet", "acceptance-ready")).then(() => true, () => false));
		assert.ok((await readdir(journal)).length > 0);
		assert.equal(JSON.parse(await readFile(reservation, "utf8")).phase, "accepting");
	} finally {
		runner.kill("SIGKILL");
		await exited(runner);
	}
	const errors: Array<{ code: string; message: string }> = [];
	const next = await start({ cwd: repo.path, adapter: "command", works: [work], until: "approval", core, forge, onError: (error) => errors.push(error) });
	assert.equal(await readFile(marker, "utf8").then(Boolean), true);
	assert.equal(next.works[0]?.state, "waiting-human", JSON.stringify({ next, errors }));
	assert.equal(errors[0]?.code, "TN-RUNNER-BUSY");
	assert.match(errors[0]?.message ?? "", /define change is saved.*recorder.*approval request/i);
	const journals = await readdir(journal);
	const contents = await Promise.all(journals.map(async (name) => [name, JSON.parse(await readFile(path.join(journal, name), "utf8")).result]));
	assert.deepEqual(contents.map(([, result]) => result.step).sort(), ["review", "shape"], JSON.stringify(contents));
	assert.equal(journals.length, 2, JSON.stringify(contents));
	assert.deepEqual((await readFile(marker + ".steps", "utf8")).trim().split("\n"), ["shape", "review"]);
});

for (const assignmentPath of [undefined, "tenet/packets/forged.json"]) {
	test(`forged commit intent refuses ${assignmentPath ?? "missing"} assignment path`, async (t) => {
		const { repo, core, work, marker, forge } = await fixture(t);
		const runner = await child(repo.path, work, true);
		t.after(() => { if (runner.exitCode === null) runner.kill("SIGKILL"); });
		const worktree = path.join(repo.path, ".tenet", "runs", work, "worktree");
		const journal = path.join(worktree, ".tenet", "runs", work, "journal");
		const results = path.join(worktree, ".tenet", "runs", work, "results");
		const reservation = path.join(repo.path, ".tenet", "runner", "works", `${work}.json`);
		try {
			await waitFor(() => stat(marker).then(() => true, () => false));
			await waitFor(() => stat(path.join(repo.path, ".tenet", "acceptance-ready")).then(() => true, () => false));
		} finally {
			runner.kill("SIGKILL");
			await exited(runner);
		}
		const state = JSON.parse(await readFile(reservation, "utf8"));
		if (assignmentPath === undefined) delete state.pending_acceptance.assignment_path;
		else state.pending_acceptance.assignment_path = assignmentPath;
		const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).stdout.trim();
		const tree = spawnSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: worktree, encoding: "utf8" }).stdout.trim();
		state.pending_acceptance.commit_intent = {
			parent: head, tree, paths: [], snapshot: state.pending_acceptance.before_result,
		};
		await writeFile(reservation, JSON.stringify(state, null, 2) + "\n");
		await rm(journal, { recursive: true, force: true });
		await rm(results, { recursive: true, force: true });
		const errors: Array<{ code: string; message: string }> = [];
		const next = await start({ cwd: repo.path, adapter: "command", works: [work], until: "approval", core, forge, onError: (error) => errors.push({ code: error.code, message: error.message }) });
		assert.equal(next.works[0]?.code, "TN-RUNNER-CONFIG", JSON.stringify(errors));
		assert.match(errors[0]?.message ?? "", /assignment path|journal|result/i);
		assert.equal(spawnSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).stdout.trim(), head);
	});
}
