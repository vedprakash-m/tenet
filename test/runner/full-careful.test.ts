import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { sharedApproval } from "../helpers/sharedApproval.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { loadCoreApi, start } = await import("../../runner/dist/index.js");
const { workAssign, workResult } = await import("../../dist/work/assignments.js");
const { jcs, sha256 } = await import("../../dist/core/hash.js");

const sink = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
const streams = (cwd: string) => ({ cwd, stdin: process.stdin, stdout: sink(), now: () => new Date() });
const digest = (value: string | Buffer) => "sha256:" + createHash("sha256").update(value).digest("hex");

async function approval(worktree: string, work: string): Promise<void> {
	// The recorder owns this event; the fixture simulates it only when requested by the test.
	const packets = path.join(worktree, "tenet", "packets");
	const packet = (await readdir(packets)).find((name) => name.startsWith(`${work}-`));
	assert.ok(packet);
	const directory = path.join(packets, packet);
	const events = path.join(directory, "events");
	const previous = await Promise.all((await readdir(events)).filter((name) => name.endsWith(".json")).map(async (name) =>
		JSON.parse(await readFile(path.join(events, name), "utf8")) as { id: string; prev: string[] }));
	const referenced = new Set(previous.flatMap((event) => event.prev));
	const heads = previous.filter((event) => !referenced.has(event.id)).map((event) => event.id).sort();
	const id = "01JDF000000000000000000999";
	await writeFile(path.join(events, `${id}.json`), JSON.stringify({
		id, prev: heads, type: "decision.requested", work, time: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), by: "Recorder",
		data: {
			name: "approve-definition", kind: "approve", options: ["approve"],
			definition_digest: digest(await readFile(path.join(directory, "definition.md"))),
			criteria_digest: digest(await readFile(path.join(directory, "criteria.json"))),
		},
	}, null, 2) + "\n");
}

async function runFullCareful(t: { after: (cleanup: () => Promise<void>) => void }, simulateApproval: boolean, until: "approval" | "pull-request" | "done" = "approval") {
	const require = createRequire(path.join(process.cwd(), "runner", "dist", "core-api.js"));
	assert.equal(await realpath(require.resolve("@vedprakash-m/tenet")), await realpath(path.join(process.cwd(), "dist", "sdk.js")));
	const repo = await tmpRepo("full-careful");
	t.after(repo.cleanup);
	await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
	await repo.write("tenet.yaml", "standard: 0.4.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks: {}\n");
	await repo.write(".gitignore", ".tenet/\n");
	repo.git(["add", "."]);
	repo.git(["commit", "-qm", "initial"]);
	repo.git(["branch", "-m", "main"]);
	const external = await mkdtemp(path.join(os.tmpdir(), "tenet-full-careful-"));
	t.after(() => rm(external, { recursive: true, force: true }));
	const remote = path.join(external, "origin.git");
	assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
	assert.equal(spawnSync("git", [`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"], { encoding: "utf8" }).status, 0);
	repo.git(["remote", "add", "origin", remote]);
	repo.git(["push", "origin", "main"]);
	repo.git(["remote", "set-head", "origin", "main"]);
	const marker = path.join(external, "agent-launched");
	const host = path.join(external, "host.mjs");
	await writeFile(host, `
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
const assignmentPath = process.argv[4];
const assignment = JSON.parse(await readFile(assignmentPath, "utf8"));
await import("node:fs/promises").then((fs) => fs.appendFile(${JSON.stringify(marker + ".count")}, assignment.step + "\\n"));
if (assignment.step === "review") {
  console.log(JSON.stringify({outputs:[],summary:{findings:[],status:"complete"}}));
  process.exit(0);
}
const packets = "tenet/packets";
const packet = (await readdir(packets)).find((name) => name.startsWith(assignment.work + "-"));
if (!packet) throw new Error("packet missing");
const definition = path.join(packets, packet, "definition.md");
const criteria = path.join(packets, packet, "criteria.json");
await writeFile(definition, "---\\nallowed_paths: [src/**, test/**]\\n---\\n# Definition\\n\\nImplements: R-1\\n\\n- AB-1 The careful change reaches approval.\\n");
await writeFile(criteria, JSON.stringify({schema_version:1,work:assignment.work,implements:["R-1"],acceptance:[{id:"AB-1",text:"The careful change reaches approval.",class:"scope-bound",methods:["review"],pass_rule:"binary",test_ids:["tenet_AB_1"]}]},null,2)+"\\n");
const outputs = [];
for (const file of [definition, criteria]) {
  const hash = createHash("sha256").update(await readFile(file)).digest("hex");
  outputs.push(file.replaceAll("\\\\", "/")+"@sha256:"+hash);
}
await writeFile(${JSON.stringify(marker)}, "launched");
console.log(JSON.stringify({outputs,summary:{step:assignment.step},"x-judge":{judged_commit:"a".repeat(40),judged_tree:"b".repeat(40),verdict:"accept",findings:[]}}));
`);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, default_adapter: "command",
		adapters: { command: { argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"] } },
	}));
	const core = await loadCoreApi();
	const created = await core.workNew({
		...streams(repo.path), title: "Complete careful run", type: "feature", work_type: "feature", lane: "careful", base: "main",
	});
	assert.ok(created.work?.alias);
	assert.ok(created.branch);
	const work = created.work.alias;
	repo.git(["add", "tenet"]);
	repo.git(["commit", "-qm", "packet"]);
	repo.git(["push", "origin", created.branch]);
	repo.git(["switch", "main"]);
	let requested = false;
	let readyCalls = 0;
	const forge = {
		async findPullRequests(input: { cwd: string; head: string; base: string }) {
			const journal = path.join(input.cwd, ".tenet", "runs", work, "journal");
			const files = await readdir(journal).catch((error) => {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
				throw error;
			});
			if (simulateApproval && files.length > 0 && !requested) {
				await approval(input.cwd, work);
				requested = true;
			}
			return [{ number: 1, head: input.head, base: input.base }];
		},
		async createDraft(input: { head: string; base: string }) { return { number: 1, head: input.head, base: input.base }; },
		async ready() { readyCalls += 1; },
		async headForPullRequest() { return created.branch ?? ""; },
	};
	const errors: Array<{ code: string; message: string }> = [];
	const result = await start({
		cwd: repo.path, adapter: "command", works: [work], until, core, forge,
		onError: (error) => errors.push(error),
	});
	assert.equal(await readFile(marker, "utf8").catch(async (error) => {
		const count = await readFile(marker + ".count", "utf8").catch(() => "");
		throw new Error(`${String(error)}; ${JSON.stringify({ result, errors: errors.map((error) => ({ code: error.code, message: error.message })), count })}`, { cause: error });
	}), "launched");
	const journalDirectory = path.join(repo.path, ".tenet", "runs", work, "worktree", ".tenet", "runs", work, "journal");
	const journalNames = await readdir(journalDirectory);
	const journals = await Promise.all(journalNames.map(async (name) => JSON.parse(await readFile(path.join(journalDirectory, name), "utf8"))));
	assert.ok(journals.some((journal) => journal.result?.["x-judge"]?.verdict === "accept"));
	const launches = () => readFile(marker + ".count", "utf8").then((text) => text.trim().split("\n"));
	assert.deepEqual(await launches(), simulateApproval ? ["shape"] : ["shape", "review"]);
	if (simulateApproval) {
		assert.equal(result.works[0]?.state, "reached", JSON.stringify({ result, errors }));
		assert.equal(requested, true);
		assert.deepEqual(errors, []);
		const worktree = path.join(repo.path, ".tenet", "runs", work, "worktree");
		const next = await core.workNext({ ...streams(worktree), work });
		assert.equal(next.next_actions[0]?.who, "Owner");
		assert.equal(next.next_actions[0]?.request?.name, "approve-definition");
	} else {
		assert.equal(result.works[0]?.state, "waiting-human", JSON.stringify({ result, errors }));
		assert.equal(requested, false);
		assert.equal(readyCalls, 0);
		assert.equal(errors.length, 1);
		assert.match(errors[0]?.message ?? "", /define change is saved.*recorder.*approval request/i);
		assert.doesNotMatch(errors[0]?.message ?? "", /cannot create|careful changes stop here|retry/i);
		const restartErrors: Array<{ code: string; message: string }> = [];
		const restart = await start({ cwd: repo.path, adapter: "command", works: [work], until, core, forge, onError: (error) => restartErrors.push(error) });
		assert.equal(restart.works[0]?.state, "waiting-human", JSON.stringify({ restart, restartErrors }));
		assert.match(restartErrors[0]?.message ?? "", /define change is saved.*recorder.*approval request/i);
		assert.deepEqual(await launches(), ["shape", "review"]);
		assert.equal(readyCalls, 0);
	}
	return { repo, work };
}

async function packet(repo: Awaited<ReturnType<typeof tmpRepo>>, work: string) {
	const parent = path.join(repo.path, ".tenet", "runs", work, "worktree");
	const names = await readdir(path.join(parent, "tenet", "packets"));
	const name = names.find((entry) => entry.startsWith(`${work}-`));
	assert.ok(name);
	return { cwd: parent, directory: `tenet/packets/${name}` };
}

async function localApproval(repo: Awaited<ReturnType<typeof tmpRepo>>, work: string) {
	const { cwd, directory } = await packet(repo, work);
	const id = "01JDF000000000000000000998";
	const files = await readdir(path.join(cwd, directory, "events"));
	const previous = await Promise.all(files.filter((name) => name.endsWith(".json")).map(async (name) =>
		JSON.parse(await readFile(path.join(cwd, directory, "events", name), "utf8")) as { id: string; prev: string[] }));
	const heads = previous.filter((event) => !previous.some((other) => other.prev.includes(event.id))).map((event) => event.id);
	const definition = digest(await readFile(path.join(cwd, directory, "definition.md")));
	const criteria = digest(await readFile(path.join(cwd, directory, "criteria.json")));
	await writeFile(path.join(cwd, directory, "events", `${id}.json`), JSON.stringify({ id, prev: heads, type: "decision.made",
		work, time: "2026-12-23T10:00:00Z", by: "Owner", data: { name: "approve-definition", option: "approve", request: "local",
			definition_digest: definition, criteria_digest: criteria } }));
	return { cwd, directory };
}

test("a real careful start stops at a simulated Owner approval request", async (t) => {
	await runFullCareful(t, true);
});

test("a real careful start reviews shape then waits for the recorder without redispatch", async (t) => {
	await runFullCareful(t, false);
});

test("a careful pull-request start reviews shape and keeps the draft while waiting for the recorder", async (t) => {
	await runFullCareful(t, false, "pull-request");
});

test("a default careful start reviews shape and stops at the recorder without waiting for CI", async (t) => {
	await runFullCareful(t, false, "done");
});

test("full careful reaches the writer with local approval and does not count it", async (t) => {
	const { repo, work } = await runFullCareful(t, true);
	const { cwd } = await localApproval(repo, work);
	const assigned = (await workAssign(work, { step: "tests" }, { cwd, actor: "writer" })).result;
	await writeFile(path.join(cwd, ".tenet", "legacy-result.json"), JSON.stringify({ work, step: "tests", attempt: assigned.assignment.attempt,
		assignment_digest: assigned.digest, outputs: [], proposed_events: [] }));
	const accepted = await workResult(work, ".tenet/legacy-result.json", { cwd, actor: "writer" });
	assert.equal(accepted.result.accepted, true);
	assert.deepEqual(accepted.result.events, []);
	assert.match(accepted.findings[0]?.message ?? "", /not count as a verified outcome.*shared approval/i);
});

test("full careful reaches a builder when the writer was accepted before careful receipts", async (t) => {
	const { repo, work } = await runFullCareful(t, true);
	const { cwd, directory } = await packet(repo, work);
	await sharedApproval({ ...repo, path: cwd }, directory);
	const writer = { work, step: "tests", attempt: 1, assignment_digest: digest("old"), outputs: [], proposed_events: [] };
	const writerDigest = "sha256:" + sha256(jcs(writer));
	const accepted = { ...writer, accepted_at: "2026-12-23T10:00:00Z", digest: writerDigest };
	const resultPath = `.tenet/runs/${work}/results/define-tests-1.json`;
	const journal = `.tenet/runs/${work}/journal/${sha256(writerDigest)}.json`;
	await mkdir(path.dirname(path.join(cwd, resultPath)), { recursive: true });
	await mkdir(path.dirname(path.join(cwd, journal)), { recursive: true });
	await writeFile(path.join(cwd, resultPath), JSON.stringify(accepted, null, 2) + "\n");
	await writeFile(path.join(cwd, journal), JSON.stringify({ result: accepted, result_path: resultPath, events: [] }, null, 2) + "\n");
	const packetPath = path.join(cwd, directory, "packet.yaml");
	const packetText = await readFile(packetPath, "utf8");
	assert.match(packetText, /^stage: define$/m);
	await writeFile(packetPath, packetText.replace(/^stage:.*$/m, "stage: build"));
	const pin = "01JDF000000000000000000888";
	const names = await readdir(path.join(cwd, directory, "events"));
	const events = await Promise.all(names.filter((name) => name.endsWith(".json")).map(async (name) =>
		JSON.parse(await readFile(path.join(cwd, directory, "events", name), "utf8")) as { id: string; prev: string[] }));
	const heads = events.filter((event) => !events.some((other) => other.prev.includes(event.id))).map((event) => event.id);
	await writeFile(path.join(cwd, directory, "events", `${pin}.json`), JSON.stringify({ id: pin, prev: heads,
		type: "evidence.recorded", work, time: "2026-12-23T10:00:00Z", by: "fixture", data: { kind: "pin", pin: "pin", digest: digest("pin") } }));
	const assignment = { work, station: "build", step: "work", attempt: 1, card: "builder", inputs: [],
		allowed_paths: [`${directory}/**`], budget_tokens: 1000, deadline: "2026-12-23T12:00:00Z" };
	const assignmentDigest = "sha256:" + sha256(jcs(assignment));
	const assignmentPath = `.tenet/runs/${work}/assignments/build-work-1`;
	await mkdir(path.dirname(path.join(cwd, assignmentPath)), { recursive: true });
	await writeFile(path.join(cwd, `${assignmentPath}.json`), JSON.stringify(assignment));
	await writeFile(path.join(cwd, `${assignmentPath}.receipt.json`), JSON.stringify({ assignment_digest: assignmentDigest, fence: null,
		actor: "builder", card: { name: "builder", digest: digest("builder") }, inputs: [], checked_at: "2026-12-23T10:00:00Z" }));
	await writeFile(path.join(cwd, ".tenet", "legacy-builder.json"), JSON.stringify({ work, step: "work", attempt: 1,
		assignment_digest: assignmentDigest, outputs: [], proposed_events: [] }));
	const result = await workResult(work, ".tenet/legacy-builder.json", { cwd, actor: "builder" });
	assert.equal(result.result.accepted, true);
	assert.deepEqual(result.result.events, []);
	assert.match(result.findings[0]?.message ?? "", /not count as a verified outcome.*writer/i);
});
