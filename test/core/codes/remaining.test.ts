import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import { fakeTty } from "../../helpers/fakeTty.ts";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);
const { runCli } = await import("../../../runner/dist/cli.js");
const { start } = await import("../../../runner/dist/runner.js");

test("[AB-1] TN-USAGE-RUNNER is emitted by the runner CLI for invalid usage", async () => {
	const io = fakeTty();
	const code = await runCli({ argv: ["start", "CP-1234", "--parallel", "0", "--json"], stdout: io.stdout, stderr: io.stderr });
	assert.equal(code, 2);
	const envelope = JSON.parse(io.stdout.text);
	assert.equal(envelope.errors[0]?.code, "TN-USAGE-RUNNER");
	assert.match(envelope.errors[0]?.message, /--parallel must be a positive integer/);
});

test("[AB-2] TN-USAGE-PARALLEL is emitted by the public runner for an invalid pool size", async (t) => {
	const repo = await tmpRepo("code-runner-parallel");
	t.after(repo.cleanup);
	await repo.write("README.md", "fixture\n");
	repo.git(["add", "."]);
	repo.git(["commit", "--quiet", "-m", "base"]);
	await repo.write(".tenet/runner.yaml", JSON.stringify({
		schema_version: 1, adapters: { command: { argv: [process.execPath, "-e", "0"] } },
	}));
	await assert.rejects(start({ cwd: repo.path, works: ["CP-1234"], adapter: "command", parallel: 0 }), (error) => {
		assert.equal(error.code, "TN-USAGE-PARALLEL");
		assert.equal(error.exitCode, 2);
		return true;
	});
});

test("[AB-3] TN-RECORD-NOT-KEPT is emitted when the recorder cannot persist a proof", async (t) => {
	const repo = await tmpRepo("code-record-not-kept");
	t.after(repo.cleanup);
	repo.git(["commit", "--allow-empty", "--quiet", "-m", "base"]);
	const head = repo.git(["rev-parse", "HEAD"]).trim();
	const repository = "fixture/checkout";
	await repo.write("event.json", JSON.stringify({
		action: "completed", repository: { full_name: repository },
		workflow_run: {
			id: 42, run_attempt: 1, name: "Tenet tests", head_sha: head,
			run_started_at: "2026-12-22T12:00:00Z", pull_requests: [],
		},
	}));
	const environment = {
		GITHUB_API_URL: "https://forge.invalid", GITHUB_EVENT_NAME: "workflow_run",
		GITHUB_EVENT_PATH: path.join(repo.path, "event.json"), GITHUB_REPOSITORY: repository,
		TENET_GITHUB_TOKEN: "fixture-not-a-credential", TENET_RECORDS_ONLY: "1",
	};
	for (const [key, value] of Object.entries(environment)) {
		const original = process.env[key];
		process.env[key] = value;
		t.after(() => {
			if (original === undefined) delete process.env[key];
			else process.env[key] = original;
		});
	}
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: URL) => {
		calls.push(url.pathname);
		if (url.pathname.endsWith("/pulls")) return Response.json([]);
		if (url.pathname.endsWith("/artifacts")) return Response.json({ artifacts: [] });
		throw new Error(`unexpected mocked request ${url.pathname}`);
	});
	const io = fakeTty();
	const exit = await run(["--json", "verify", "--record"], { cwd: repo.path, ...io, checkEnvironment: false });
	assert.equal(exit, 1, io.stdout.text);
	const envelope = JSON.parse(io.stdout.text);
	assert.equal(envelope.ok, false);
	assert.equal(envelope.result.wrote, false);
	assert.ok(envelope.errors.some((finding) => finding.code === "TN-RECORD-NOT-KEPT"));
	assert.ok(calls.some((call) => call.endsWith("/artifacts")));
});
