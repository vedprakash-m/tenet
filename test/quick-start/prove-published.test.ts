import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertInstalledVersion, assertOutput, documentedCommands, installPublished, reportPending, runAll, runJourney, validateVersion } from "../../scripts/quick-start/prove-published.mjs";

const npm = "fake-npm";
const packageDirs = (prefix: string, name: string) => path.join(prefix, ...(process.platform === "win32" ? [] : ["lib"]), "node_modules", "@vedprakash-m", name);

test("[AB-1] published proof rejects a wrong installed version", async (t) => {
	const prefix = await mkdtemp(path.join(os.tmpdir(), "tenet-published-test-"));
	t.after(() => rm(prefix, { recursive: true, force: true }));
	const calls: string[][] = [];
	for (const name of ["tenet", "tenet-runner"]) {
		const directory = packageDirs(prefix, name);
		await mkdir(directory, { recursive: true });
		await writeFile(path.join(directory, "package.json"), JSON.stringify({ version: name === "tenet" ? "0.4.0" : "0.3.0" }));
	}
	const invoke = (command: string, args: string[]) => {
		calls.push(args);
		return "0.4.0";
	};
	await assert.rejects(installPublished("0.4.0", prefix, npm, invoke), /tenet-runner: installed version "0.3.0" does not match requested 0.4.0/);
	assert.ok(calls[0]?.includes("https://registry.npmjs.org"));
	assert.ok(calls[0]?.includes("@vedprakash-m/tenet@0.4.0"));
	assert.ok(calls[0]?.includes("@vedprakash-m/tenet-runner@0.4.0"));
	assert.throws(() => assertInstalledVersion("0.3.0", "0.4.0", "tenet"), /does not match/);
});

test("[AB-2] published proof fails when a documented command is missing", async () => {
	const document = await readFile(path.resolve("docs/quick-start/new-project.md"), "utf8");
	assert.throws(() => documentedCommands(document.replace("git commit -m \"Start project\"", ""), "new-project"), /documented commands changed or are missing/);
	const existing = await readFile(path.resolve("docs/quick-start/existing-repository.md"), "utf8");
	assert.throws(() => documentedCommands(existing.replace("tenet onboard --inventory-only", ""), "existing-repository"), /documented commands changed or are missing/);
});

test("[AB-3] published proof fails when documented output changes", () => {
	assert.doesNotThrow(() => assertOutput("tenet check", "Check: 0 errors · 0 warnings · 0 advises\n"));
	assert.throws(() => assertOutput("tenet check", "Check: 0 errors · 1 warning · 0 advises\n"), /documented zero-finding output changed/);
	const existing = "The configured specifications have not been drafted. at tenet/intent.md\nwhy: TN-ONBOARD-REQUIRED\n→ Run `tenet onboard` to draft the configured specifications.\n";
	assert.doesNotThrow(() => assertOutput("tenet check", existing, "existing-repository"));
	assert.throws(() => assertOutput("tenet check", "Check: 0 errors · 0 warnings · 0 advises\n", "existing-repository"), /exactly one TN-ONBOARD-REQUIRED/);
	assert.throws(() => assertOutput("tenet check", existing + "why: TN-OTHER\n", "existing-repository"), /exactly one TN-ONBOARD-REQUIRED/);
	assert.throws(() => assertOutput("tenet check", existing.replace("TN-ONBOARD-REQUIRED", "TN-OTHER"), "existing-repository"), /exactly one TN-ONBOARD-REQUIRED/);
	assert.throws(() => assertOutput("tenet onboard --inventory-only", "Working tree has uncommitted changes."), /documented inventory assignment output changed/);
	assert.doesNotThrow(() => assertOutput("tenet board", "No specifications found · run tenet onboard\n"));
	assert.throws(() => assertOutput("tenet board", ""), /documented board output changed/);
});

test("[AB-4] published proof fails on registry install failure without a fallback", async (t) => {
	const prefix = await mkdtemp(path.join(os.tmpdir(), "tenet-published-failure-"));
	t.after(() => rm(prefix, { recursive: true, force: true }));
	const calls: string[][] = [];
	await assert.rejects(installPublished("0.4.0", prefix, npm, (_command, args) => {
		calls.push(args);
		throw new Error("registry install failed");
	}), /registry install failed/);
	assert.equal(calls.length, 1);
	assert.equal(calls[0]?.filter((arg) => arg.startsWith("@vedprakash-m/")).length, 2);
	assert.throws(() => validateVersion("latest"), /exact npm version/);
	assert.throws(() => validateVersion("0.4.0;echo bad"), /exact npm version/);
});

test("[AB-5] published proof reports both journeys when either documented step fails", async () => {
	const visited: string[] = [];
	await assert.rejects(runAll(["new-project", "existing-repository"], async (journey) => {
		visited.push(journey);
		throw new Error(`${journey} failure`);
	}), /new-project: new-project failure[\s\S]*existing-repository: existing-repository failure/);
	assert.deepEqual(visited, ["new-project", "existing-repository"]);
});

test("[AB-5] published proof names the journey and command and expects exit 1 only for the existing check", async (t) => {
	const prefix = await mkdtemp(path.join(os.tmpdir(), "tenet-published-journey-"));
	const repository = path.join(prefix, "repo");
	t.after(() => rm(prefix, { recursive: true, force: true }));
	const packageDirectory = packageDirs(prefix, "tenet");
	await mkdir(packageDirectory, { recursive: true });
	await mkdir(repository);
	await writeFile(path.join(packageDirectory, "package.json"), JSON.stringify({ version: "0.4.0" }));
	const statuses: (number | undefined)[] = [];
	const invoke = (_command: string, _args: string[], _cwd: string, _env: object, _input?: string, status?: number) => {
		statuses.push(status);
		if (status === 1) return "The configured specifications have not been drafted. at tenet/intent.md\nwhy: TN-ONBOARD-REQUIRED\n→ Run `tenet onboard` to draft the configured specifications.\n";
		return "Check: 0 errors · 0 warnings · 0 advises\n";
	};
	await runJourney("new-project", ["tenet check"], prefix, repository, invoke);
	await runJourney("existing-repository", ["tenet check"], prefix, repository, invoke);
	assert.deepEqual(statuses, [0, 1]);
	await assert.rejects(runJourney("new-project", ["tenet check"], prefix, repository, () => {
		throw new Error("exit 1, expected 0");
	}), /new-project: tenet check: exit 1, expected 0/);
});

test("[AB-6] published proof reports drafting and blessing as pending rather than passed", () => {
	const lines: string[] = [];
	reportPending((line) => lines.push(line));
	assert.equal(lines.length, 3);
	assert.ok(lines.some((line) => line.startsWith("PENDING agent-drafting")));
	assert.ok(lines.some((line) => line.startsWith("PENDING human-blessing")));
	assert.ok(lines.some((line) => line.startsWith("PENDING careful-change")));
	assert.ok(lines.every((line) => !line.startsWith("PASS")));
});
