import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFile,
	cp,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	symlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const runner = path.join(root, "runner");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function copilotResult(filesModified: string[]): string {
	return `${JSON.stringify({
		type: "result",
		exitCode: 0,
		usage: { codeChanges: { filesModified } },
	})}\n`;
}

async function exactPathMatches(
	allowedPaths: string[],
	filename: string,
): Promise<boolean> {
	return allowedPaths.includes(filename);
}

function capture(): { stream: NodeJS.WritableStream; text: () => string } {
	let output = "";
	return {
		stream: new Writable({
			write(chunk, _encoding, callback) {
				output += chunk.toString();
				callback();
			},
		}),
		text: () => output,
	};
}

const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

const {
	actionRunsHost,
	aggregateExit,
	activeReservationLogPaths,
	commandAdapter,
	defaults,
	loadConfig,
	loadCoreApi,
	mainCheckout,
	recordOnce,
	reserve,
	saveReservation,
	selectAdapter,
	start,
	startedRecord,
	stopReservation,
	validateConfig,
	withReservationStateLock,
} = await import("../../runner/dist/index.js");
const { help, runCli } = await import("../../runner/dist/cli.js");
const { captureProcessIdentity, probeProcessIdentity, stopProcessIdentity } =
	await import("../../runner/dist/index.js");
const {
	cancelManaged,
	managedResult,
	managedRunCounts,
	managedStatus,
	startManaged,
} = await import("../../runner/dist/adapters/managed.js");
const { commitAcceptedOutput, persistStartedRun, validateAdapterOutputs } =
	await import("../../runner/dist/runner.js");

test("runner package pins the exact core version and only the core at runtime", async () => {
	const core = JSON.parse(
		await readFile(path.join(root, "package.json"), "utf8"),
	);
	const manifest = JSON.parse(
		await readFile(path.join(runner, "package.json"), "utf8"),
	);
	assert.equal(manifest.version, core.version);
	assert.deepEqual(manifest.dependencies, {
		"@vedprakash-m/tenet": core.version,
	});
	assert.deepEqual(manifest.files, ["dist", "schema", "adapters"]);
	assert.equal(manifest.bin["tenet-runner"], "dist/cli.js");
});

test("owned runner worktree refuses a different branch", async () => {
	const repo = await tmpRepo("runner-owned-worktree");
	const branch = "tenet/cp-a-stale";
	const different = "tenet/cp-a-replacement";
	const owned = path.join(repo.path, ".tenet", "runs", "CP-A", "worktree");
	try {
		await repo.write("README.md", "worktree proof\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initialize worktree proof"]);
		repo.git(["branch", branch]);
		repo.git(["branch", different]);
		await mkdir(path.dirname(owned), { recursive: true });
		repo.git(["worktree", "add", owned, branch]);
		const { ensureWorktree } = await import("../../runner/dist/worktrees.js");
		const result = await ensureWorktree(repo.path, "CP-A", different);
		assert.equal(result.path, owned);
		assert.deepEqual(result.waiting, {
			work: "CP-A",
			state: "waiting-human",
			attempt: 0,
			code: "TN-RUNNER-BUSY",
		});
	} finally {
		await repo.cleanup();
	}
});

test("runner refuses a work branch advanced after worktree preparation", async () => {
	const repo = await tmpRepo("runner-stale-remote");
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-stale-origin-"),
	);
	const remote = path.join(temporary, "origin.git");
	const writer = path.join(temporary, "writer");
	const branch = "tenet/cp-a-stale";
	const owned = path.join(repo.path, ".tenet", "runs", "CP-A", "worktree");
	const gitAt = (cwd: string, args: string[]) => {
		const result = spawnSync("git", args, {
			cwd,
			encoding: "utf8",
			windowsHide: true,
		});
		assert.equal(result.status, 0, result.stdout + result.stderr);
		return result.stdout.trim();
	};
	try {
		await repo.write("README.md", "base\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initialize stale remote proof"]);
		repo.git(["branch", "-m", "main"]);
		repo.git(["branch", branch]);
		gitAt(temporary, ["init", "--bare", remote]);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main", branch]);
		await mkdir(path.dirname(owned), { recursive: true });
		repo.git(["worktree", "add", owned, branch]);
		const { pinFetchedBranch } = await import("../../runner/dist/runner.js");
		await pinFetchedBranch(owned, "CP-A", branch);

		gitAt(temporary, ["clone", remote, writer]);
		gitAt(writer, ["config", "user.name", "Tenet Test"]);
		gitAt(writer, ["config", "user.email", "tenet-test@example.invalid"]);
		gitAt(writer, ["switch", branch]);
		await writeFile(path.join(writer, "README.md"), "remote advance\n");
		gitAt(writer, ["add", "README.md"]);
		gitAt(writer, ["commit", "-m", "Advance remote branch"]);
		gitAt(writer, ["push", "origin", branch]);

		await assert.rejects(
			pinFetchedBranch(owned, "CP-A", branch),
			(error: { code?: string; message?: string }) => {
				assert.equal(error.code, "TN-WORK-STALE");
				assert.match(error.message ?? "", /changed on origin/);
				return true;
			},
		);
	} finally {
		await repo.cleanup();
		await rm(temporary, { recursive: true, force: true });
	}
});

test("accepted publication resumes from the exact committed candidate", async () => {
	const repo = await tmpRepo("runner-accepted-publication");
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-accepted-origin-"),
	);
	const remote = path.join(temporary, "origin.git");
	const branch = "tenet/cp-a-accepted";
	const gitAt = (cwd: string, args: string[]) => {
		const result = spawnSync("git", args, {
			cwd,
			encoding: "utf8",
			windowsHide: true,
		});
		assert.equal(result.status, 0, result.stdout + result.stderr);
		return result.stdout.trim();
	};
	try {
		await repo.write("README.md", "candidate\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial accepted candidate"]);
		repo.git(["branch", "-m", "main"]);
		repo.git(["switch", "-c", branch]);
		gitAt(temporary, ["init", "--bare", remote]);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "origin", "main", branch]);
		gitAt(temporary, [
			`--git-dir=${remote}`,
			"symbolic-ref",
			"HEAD",
			"refs/heads/main",
		]);
		repo.git(["remote", "set-head", "origin", "main"]);
		const commit = repo.git(["rev-parse", "HEAD"]).trim();
		const previous = {
			schema_version: 1 as const,
			work: "CP-A",
			host: os.hostname(),
			boot_id: "old-boot",
			identity: {
				host: os.hostname(),
				boot_id: "old-boot",
				pid: 99999994,
				started_at: "0",
				command: "gone",
			},
			attempt: 2,
			fence: "accepted-fence",
			launched_at: "2026-01-01T00:00:00Z",
			expires_at: new Date(Date.now() + 1_800_000).toISOString(),
			branch,
			worktree: repo.path,
			adapter: "command" as const,
			run_id: "accepted-run",
			phase: "accepted",
			step: "build",
			recovery_action: "accepted publication interrupted",
			records_revision: null,
			stop_state: "none" as const,
			lease_id: "accepted-fence",
			receipts: {
				commit: {
					commit,
					tree: repo.git(["rev-parse", "HEAD^{tree}"]).trim(),
					paths: ["README.md"],
				},
			},
		};
		const current = {
			...previous,
			identity: {
				host: os.hostname(),
				boot_id: "new-boot",
				pid: process.pid,
				started_at: "now",
				command: "test",
			},
			receipts: { commit: { ...previous.receipts.commit } },
		};
		const pullRequest = { number: 17, head: branch, base: "main" };
		const forge = {
			async findPullRequests() {
				return [pullRequest];
			},
			async createDraft() {
				throw new Error("duplicate draft must not be created");
			},
			async ready() {},
			async headForPullRequest() {
				return branch;
			},
		};
		const { recoverAcceptedPublication } = await import(
			"../../runner/dist/runner.js"
		);
		await recoverAcceptedPublication(repo.path, current, previous, forge);
		assert.equal(current.receipts.push?.sha, commit);
		assert.deepEqual(current.receipts.pull_request, pullRequest);
		assert.equal(
			repo.git(["ls-remote", "origin", branch]).split("\t")[0],
			commit,
		);

		await repo.write("README.md", "person changed the accepted candidate\n");
		repo.git(["add", "README.md"]);
		repo.git(["commit", "-m", "Change accepted candidate"]);
		await assert.rejects(
			recoverAcceptedPublication(repo.path, current, previous, forge),
			/TN-RUNNER-CONFIG|accepted reservation/,
		);
	} finally {
		await repo.cleanup();
		await rm(temporary, { recursive: true, force: true });
	}
});

test("result acceptance resumes after a coordinator interruption", async () => {
	const repo = await tmpRepo("runner-result-acceptance");
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-result-origin-"),
	);
	const remote = path.join(temporary, "origin.git");
	const branch = "tenet/cp-a-result";
	const gitAt = (cwd: string, args: string[]) => {
		const result = spawnSync("git", args, {
			cwd,
			encoding: "utf8",
			windowsHide: true,
		});
		assert.equal(result.status, 0, result.stdout + result.stderr);
		return result.stdout.trim();
	};
	try {
		await repo.write("README.md", "base\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initialize result recovery"]);
		repo.git(["branch", "-m", "main"]);
		repo.git(["switch", "-c", branch]);
		gitAt(temporary, ["init", "--bare", remote]);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "origin", "main", branch]);
		gitAt(temporary, [
			`--git-dir=${remote}`,
			"symbolic-ref",
			"HEAD",
			"refs/heads/main",
		]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write("candidate.txt", "runner proof\n");
		const resultFile = path.join(
			repo.path,
			".tenet",
			"runner",
			"results",
			"CP-A-build-1.json",
		);
		await mkdir(path.dirname(resultFile), { recursive: true });
		const resultContents = `${JSON.stringify({
			work: "CP-A",
			step: "build",
			attempt: 1,
			assignment_digest: "assignment",
			outputs: [
				`candidate.txt@sha256:${createHash("sha256")
					.update("runner proof\n")
					.digest("hex")}`,
			],
			proposed_events: [],
		})}\n`;
		await writeFile(resultFile, resultContents);
		const head = repo.git(["rev-parse", "HEAD"]).trim();
		const candidateDigest = createHash("sha256")
			.update("runner proof\n")
			.digest("hex");
		const storedIndex = Object.fromEntries(
			repo
				.git(["ls-files", "--stage", "-z"])
				.split("\0")
				.filter(Boolean)
				.map((entry) => {
					const separator = entry.indexOf("\t");
					return [entry.slice(separator + 1), entry.slice(0, separator)];
				}),
		);
		const snapshot = (files: Record<string, string>) => ({
			head,
			files,
			index: storedIndex,
		});
		const reservation = {
			schema_version: 1 as const,
			work: "CP-A",
			host: os.hostname(),
			boot_id: "boot",
			identity: {
				host: os.hostname(),
				boot_id: "boot",
				pid: process.pid,
				started_at: "now",
				command: "test",
			},
			attempt: 2,
			fence: "lease-2",
			launched_at: new Date().toISOString(),
			expires_at: new Date(Date.now() + 1_800_000).toISOString(),
			branch,
			worktree: repo.path,
			adapter: "command" as const,
			run_id: "acceptance-run",
			phase: "accepting",
			step: "build",
			recovery_action: "durable acceptance",
			records_revision: null,
			stop_state: "none" as const,
			lease_id: "lease-2",
			pending_acceptance: {
				actor: "test-adapter",
				result_file: path.relative(repo.path, resultFile),
				quick: false,
				output_paths: ["candidate.txt"],
				allowed_paths: ["candidate.txt"],
				core_paths: [],
				result_sha256: createHash("sha256")
					.update(resultContents)
					.digest("hex"),
				before_core: snapshot({}),
				before_result: snapshot({ "candidate.txt": candidateDigest }),
				terminal_state: {
					state: "done" as const,
					exit_code: 0,
					usage: {
						cost: { amount: null, unit: null, status: "unknown" as const },
					},
				},
				subruns: [
					{ step: "build", attempt: 1, assignment_digest: "assignment" },
				],
			},
			receipts: {},
		};
		const untrustedCommitReservation = structuredClone(reservation);
		let resultCalls = 0;
		const acceptedPath = path.join(
			repo.path,
			"tenet",
			"packets",
			"CP-A-result",
			"accepted.txt",
		);
		const core = fakeCore({
			workResult: async () => {
				await mkdir(path.dirname(acceptedPath), { recursive: true });
				await writeFile(acceptedPath, "accepted\n");
				resultCalls += 1;
				if (resultCalls === 1) throw new Error("coordinator interrupted");
				return { accepted: true, ...mutation() };
			},
		});
		const pullRequest = { number: 18, head: branch, base: "main" };
		const context = {
			checkout: repo.path,
			core,
			forge: {
				async findPullRequests() {
					return [pullRequest];
				},
				async createDraft() {
					throw new Error("duplicate draft must not be created");
				},
				async ready() {},
				async headForPullRequest() {
					return branch;
				},
			},
		};
		let terminalCalls = 0;
		const { completeAcceptedResult } = await import(
			"../../runner/dist/runner.js"
		);
		const quickReservation = structuredClone(reservation);
		if (quickReservation.pending_acceptance)
			quickReservation.pending_acceptance.quick = true;
		await writeFile(
			resultFile,
			`${JSON.stringify({
				...JSON.parse(resultContents),
				proposed_events: [{ type: "tampered" }],
			})}\n`,
		);
		await assert.rejects(
			completeAcceptedResult("CP-A", quickReservation, context, async () => {}),
			/changed after its durable acceptance snapshot/,
		);
		await writeFile(resultFile, resultContents);
		await writeFile(path.join(repo.path, "candidate.txt"), "tampered\n");
		await assert.rejects(
			completeAcceptedResult("CP-A", quickReservation, context, async () => {}),
			/digest did not match/,
		);
		await writeFile(path.join(repo.path, "candidate.txt"), "runner proof\n");
		const unexpectedCorePath = path.join(
			repo.path,
			"tenet",
			"packets",
			"CP-A-result",
			"unexpected.txt",
		);
		await mkdir(path.dirname(unexpectedCorePath), { recursive: true });
		await writeFile(unexpectedCorePath, "unexpected\n");
		await assert.rejects(
			completeAcceptedResult("CP-A", reservation, context, async () => {}),
			/outside the durable result snapshot/,
		);
		await rm(unexpectedCorePath);
		await assert.rejects(
			completeAcceptedResult("CP-A", reservation, context, async () => {
				terminalCalls += 1;
			}),
			/coordinator interrupted/,
		);
		assert.equal(reservation.phase, "accepting");
		assert.equal(reservation.pending_acceptance !== undefined, true);
		await assert.rejects(
			completeAcceptedResult("CP-A", reservation, context, async () => {
				terminalCalls += 1;
				throw new Error("coordinator interrupted after commit");
			}),
			/coordinator interrupted after commit/,
		);
		assert.equal(reservation.phase, "accepted");
		assert.equal(reservation.pending_acceptance !== undefined, true);
		await completeAcceptedResult("CP-A", reservation, context, async () => {
			terminalCalls += 1;
		});
		assert.equal(resultCalls, 2);
		assert.equal(terminalCalls, 2);
		assert.equal(reservation.phase, "accepted");
		assert.equal(reservation.pending_acceptance, undefined);
		assert.equal(repo.git(["show", "HEAD:candidate.txt"]), "runner proof\n");
		assert.equal(
			repo.git(["show", "HEAD:tenet/packets/CP-A-result/accepted.txt"]),
			"accepted\n",
		);
		await assert.rejects(
			completeAcceptedResult(
				"CP-A",
				untrustedCommitReservation,
				context,
				async () => {},
			),
			/without its durable tree intent/,
		);
		assert.equal(resultCalls, 2);
	} finally {
		await repo.cleanup();
		await rm(temporary, { recursive: true, force: true });
	}
});

test("lease renewal preserves the acceptance recovery fence", async () => {
	const { applyReservationLease } = await import("../../runner/dist/runner.js");
	const reservation = {
		fence: "lease-1",
		lease_id: "lease-1",
		expires_at: "2026-01-01T00:00:00.000Z",
	};
	applyReservationLease(reservation, {
		id: "lease-2",
		expires: "2026-01-01T00:30:00.000Z",
	});
	assert.equal(reservation.fence, "lease-1");
	assert.equal(reservation.lease_id, "lease-2");
	assert.equal(reservation.expires_at, "2026-01-01T00:30:00.000Z");
});

test("recovered refusal is terminal and clears the pending acceptance", async () => {
	const repo = await tmpRepo("runner-recovered-refusal");
	try {
		await repo.write("README.md", "base\n");
		repo.git(["add", "README.md"]);
		repo.git(["commit", "-m", "Initialize refusal proof"]);
		const candidate = "runner proof\n";
		await repo.write("candidate.txt", candidate);
		const result = `${JSON.stringify({
			work: "CP-A",
			step: "build",
			attempt: 1,
			assignment_digest: "assignment",
			outputs: [
				`candidate.txt@sha256:${createHash("sha256")
					.update(candidate)
					.digest("hex")}`,
			],
			proposed_events: [],
		})}\n`;
		const resultFile = path.join(
			repo.path,
			".tenet",
			"runner",
			"results",
			"CP-A-build-1.json",
		);
		await mkdir(path.dirname(resultFile), { recursive: true });
		await writeFile(resultFile, result);
		const candidateDigest = createHash("sha256")
			.update(candidate)
			.digest("hex");
		const beforeCore = {
			head: repo.git(["rev-parse", "HEAD"]).trim(),
			files: {},
			index: Object.fromEntries(
				repo
					.git(["ls-files", "--stage", "-z"])
					.split("\0")
					.filter(Boolean)
					.map((entry) => {
						const separator = entry.indexOf("\t");
						return [entry.slice(separator + 1), entry.slice(0, separator)];
					}),
			),
		};
		const reservation = {
			schema_version: 1 as const,
			work: "CP-A",
			host: os.hostname(),
			boot_id: "boot",
			identity: {
				host: os.hostname(),
				boot_id: "boot",
				pid: process.pid,
				started_at: "now",
				command: "test",
			},
			attempt: 2,
			fence: "lease-1",
			launched_at: new Date().toISOString(),
			expires_at: new Date(Date.now() + 1_800_000).toISOString(),
			branch: "tenet/cp-a-refused",
			worktree: repo.path,
			adapter: "command" as const,
			run_id: "refused-run",
			phase: "accepting",
			step: "build",
			recovery_action: "durable acceptance",
			records_revision: null,
			stop_state: "none" as const,
			lease_id: "lease-1",
			pending_acceptance: {
				actor: "test-adapter",
				result_file: path.relative(repo.path, resultFile),
				quick: false,
				output_paths: ["candidate.txt"],
				allowed_paths: ["candidate.txt"],
				core_paths: [],
				result_sha256: createHash("sha256").update(result).digest("hex"),
				before_core: beforeCore,
				before_result: {
					...beforeCore,
					files: { "candidate.txt": candidateDigest },
				},
				terminal_state: {
					state: "done" as const,
					exit_code: 0,
					usage: {
						cost: { amount: null, unit: null, status: "unknown" as const },
					},
				},
				subruns: [
					{ step: "build", attempt: 1, assignment_digest: "assignment" },
				],
			},
			receipts: {},
		};
		const terminal: unknown[] = [];
		const { completeAcceptedResult } = await import(
			"../../runner/dist/runner.js"
		);
		await assert.rejects(
			completeAcceptedResult(
				reservation.work,
				reservation,
				{
					checkout: repo.path,
					core: fakeCore({
						workResult: async () => ({
							accepted: false,
							...mutation(),
						}),
					}),
					forge: {
						async findPullRequests() {
							return [];
						},
						async createDraft() {
							throw new Error("unexpected draft");
						},
						async ready() {},
						async headForPullRequest() {
							return reservation.branch;
						},
					},
				},
				async (state) => {
					terminal.push(state);
				},
			),
			{ code: "TN-WORK-STALE" },
		);
		assert.equal(reservation.phase, "stale-result");
		assert.equal(reservation.pending_acceptance, undefined);
		assert.equal(terminal.length, 1);
		assert.equal((terminal[0] as { state: string }).state, "failed");
	} finally {
		await repo.cleanup();
	}
});

test("runner preserves literal Git receipt paths at commit", async () => {
	const repo = await tmpRepo("runner-literal-receipt");
	try {
		await repo.write("file1.txt", "old one\n");
		await repo.write("file2.txt", "old two\n");
		await repo.write("file[12].txt", "old literal\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		await repo.write("file1.txt", "new one\n");
		await repo.write("file2.txt", "new two\n");
		await repo.write("file[12].txt", "new literal\n");
		await commitAcceptedOutput(
			repo.path,
			"CP-TEST",
			"test-adapter",
			["file[12].txt"],
			[],
		);
		assert.equal(repo.git(["show", "HEAD:file[12].txt"]), "new literal\n");
		assert.equal(repo.git(["show", "HEAD:file1.txt"]), "old one\n");
		assert.equal(repo.git(["show", "HEAD:file2.txt"]), "old two\n");
		assert.match(repo.git(["status", "--short"]), /file1\.txt/);
		assert.match(repo.git(["status", "--short"]), /file2\.txt/);
	} finally {
		await repo.cleanup();
	}
});

test("runner core path matching includes dotfiles", async () => {
	const core = await loadCoreApi();
	assert.ok(core.pathMatches);
	assert.equal(await core.pathMatches(["**"], ".env"), true);
	assert.equal(
		await core.pathMatches(["src/**"], "src/.generated/config.json"),
		true,
	);
	assert.equal(
		await core.pathMatches(["src/**", "!src/.private/**"], ".env"),
		false,
	);
	assert.equal(
		await core.pathMatches(
			["src/**", "!src/.private/**"],
			"src/.private/key.json",
		),
		false,
	);
	assert.equal(await core.pathMatches(["./!hidden"], "allowed.txt"), true);
});

test("runner canonicalizes a symlinked checkout before reserving paths", async (t) => {
	if (process.platform === "win32") {
		t.skip("directory symlinks require additional Windows privileges");
		return;
	}
	const repo = await tmpRepo("runner-realpath");
	const aliasRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-realpath-"),
	);
	const alias = path.join(aliasRoot, "checkout");
	try {
		await symlink(repo.path, alias, "dir");
		assert.equal(
			await mainCheckout(alias),
			await import("node:fs/promises").then((fs) => fs.realpath(repo.path)),
		);
	} finally {
		await rm(aliasRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner config is strict and applies the documented defaults", async () => {
	const config = validateConfig({
		schema_version: 1,
		default_adapter: "command",
		adapters: { command: { argv: ["node", "host.mjs", "{assignment}"] } },
		limits: { timeout_minutes: 15 },
	});
	assert.equal(config.default_adapter, "command");
	assert.equal(config.limits.timeout_minutes, 15);
	assert.equal(config.limits.ci_wait_minutes, 60);
	assert.throws(() => validateConfig({ schema_version: 1, unknown: true }), {
		code: "TN-RUNNER-CONFIG",
	});
	assert.throws(
		() =>
			validateConfig({
				schema_version: 1,
				default_adapter: "copilot-cli",
				limits: { usd_per_step: 2 },
			}),
		/USD cap is not enforced/,
	);
});

test("runner reports malformed YAML as runner configuration", async () => {
	const repo = await tmpRepo("runner-malformed-config");
	try {
		await repo.write("README.md", "malformed runner config\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial malformed config proof"]);
		await repo.write(".tenet/runner.yaml", "schema_version: 1\nlimits: [\n");
		await assert.rejects(loadConfig(repo.path), {
			code: "TN-RUNNER-CONFIG",
		});
	} finally {
		await repo.cleanup();
	}
});

test("Claude adapter preserves usage and hashes host worktree changes", async () => {
	const { claudeChangedOutputs, claudeWorktreeSnapshot, parseClaudeOutput } =
		await import("../../runner/dist/adapters/claude-code.js");
	const repo = await tmpRepo("claude-output");
	try {
		await repo.write("tracked.txt", "before\n");
		await repo.write(".gitignore", "ignored.txt\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		const before = await claudeWorktreeSnapshot(repo.path);
		await repo.write("tracked.txt", "after\n");
		await repo.write("ignored.txt", "ignored host output\n");
		const outputs = await claudeChangedOutputs(repo.path, before);
		assert.equal(outputs.length, 2);
		assert.ok(outputs.some((output) => output.startsWith("tracked.txt@")));
		assert.ok(outputs.some((output) => output.startsWith("ignored.txt@")));
		const parsed = parseClaudeOutput(
			`${JSON.stringify({
				type: "result",
				result: "complete",
				total_cost_usd: 0.25,
				usage: { input_tokens: 7, output_tokens: 3 },
			})}\n`,
			0,
			outputs,
		);
		assert.deepEqual(parsed.output.outputs, outputs);
		assert.deepEqual(parsed.status.usage, {
			input_tokens: 7,
			output_tokens: 3,
			cost: { amount: 0.25, unit: "USD", status: "known" },
		});
		const ended = (await import("../../runner/dist/index.js")).endedRecord(
			"CP-CLAUDE",
			"claude-run",
			1,
			"done",
			parsed.status.usage,
			parsed.status.usage?.cost,
			[
				{
					step: "build",
					attempt: 1,
					assignment_digest: `sha256:${"b".repeat(64)}`,
				},
			],
		);
		assert.deepEqual(ended.data, {
			state: "done",
			usage: parsed.status.usage,
			cost: { amount: 0.25, unit: "USD", status: "known" },
			subrun_summaries: [
				{
					step: "build",
					attempt: 1,
					assignment_digest: `sha256:${"b".repeat(64)}`,
				},
			],
		});
	} finally {
		await repo.cleanup();
	}
});

test("Claude adapter emits and validates a deletion tombstone", async () => {
	const { claudeChangedOutputs, claudeWorktreeSnapshot } = await import(
		"../../runner/dist/adapters/claude-code.js"
	);
	const repo = await tmpRepo("claude-delete-output");
	try {
		await repo.write("deleted.txt", "remove me\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		const before = await claudeWorktreeSnapshot(repo.path);
		await rm(path.join(repo.path, "deleted.txt"));
		repo.git(["add", "-A"]);
		const staged = await claudeWorktreeSnapshot(repo.path);
		const stagedOutputs = await claudeChangedOutputs(repo.path, before);
		assert.deepEqual(stagedOutputs, ["deleted.txt@deleted"]);
		assert.deepEqual(
			await validateAdapterOutputs(
				repo.path,
				before,
				staged,
				stagedOutputs,
				["deleted.txt"],
				exactPathMatches,
			),
			{
				paths: ["deleted.txt"],
				resultReceipts: ["deleted.txt@deleted"],
			},
		);
		repo.git(["commit", "--quiet", "-m", "delete output"]);
		const after = await claudeWorktreeSnapshot(repo.path);
		const outputs = await claudeChangedOutputs(repo.path, before);
		assert.deepEqual(outputs, ["deleted.txt@deleted"]);
		assert.deepEqual(
			await validateAdapterOutputs(
				repo.path,
				before,
				after,
				outputs,
				["deleted.txt"],
				exactPathMatches,
			),
			{
				paths: ["deleted.txt"],
				resultReceipts: ["deleted.txt@deleted"],
			},
		);
		await assert.rejects(
			validateAdapterOutputs(
				repo.path,
				before,
				after,
				outputs,
				["other.txt"],
				exactPathMatches,
			),
			/outside the assignment allowed paths/,
		);
		await repo.write("deleted.txt", "restored\n");
		await assert.rejects(
			validateAdapterOutputs(
				repo.path,
				before,
				after,
				outputs,
				["deleted.txt"],
				exactPathMatches,
			),
			/existing path/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("Claude adapter emits a tombstone and hash for a rename", async () => {
	const { claudeChangedOutputs, claudeWorktreeSnapshot } = await import(
		"../../runner/dist/adapters/claude-code.js"
	);
	const repo = await tmpRepo("claude-rename-output");
	try {
		await repo.write("old.txt", "rename me\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		const before = await claudeWorktreeSnapshot(repo.path);
		await rename(
			path.join(repo.path, "old.txt"),
			path.join(repo.path, "new.txt"),
		);
		repo.git(["add", "-A"]);
		const staged = await claudeWorktreeSnapshot(repo.path);
		const stagedOutputs = await claudeChangedOutputs(repo.path, before);
		assert.ok(stagedOutputs.includes("old.txt@deleted"));
		assert.ok(
			stagedOutputs.some((output) =>
				/^new\.txt@sha256:[0-9a-f]{64}$/.test(output),
			),
		);
		await validateAdapterOutputs(
			repo.path,
			before,
			staged,
			stagedOutputs,
			["new.txt", "old.txt"],
			exactPathMatches,
		);
		repo.git(["commit", "--quiet", "-m", "rename output"]);
		const after = await claudeWorktreeSnapshot(repo.path);
		const outputs = await claudeChangedOutputs(repo.path, before);
		assert.equal(outputs.length, 2);
		assert.ok(outputs.includes("old.txt@deleted"));
		assert.ok(
			outputs.some((output) => /^new\.txt@sha256:[0-9a-f]{64}$/.test(output)),
		);
		const validated = await validateAdapterOutputs(
			repo.path,
			before,
			after,
			outputs,
			["new.txt", "old.txt"],
			exactPathMatches,
		);
		assert.deepEqual(validated.paths, ["new.txt", "old.txt"]);
		assert.deepEqual(validated.resultReceipts, outputs);
	} finally {
		await repo.cleanup();
	}
});

test("Copilot adapter emits and validates a deletion tombstone", async () => {
	const { parseCopilotOutput } = await import(
		"../../runner/dist/adapters/copilot-cli.js"
	);
	const { claudeWorktreeSnapshot } = await import(
		"../../runner/dist/adapters/claude-code.js"
	);
	const repo = await tmpRepo("copilot-delete-output");
	try {
		await repo.write("deleted.txt", "remove me\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		const before = await claudeWorktreeSnapshot(repo.path);
		await rm(path.join(repo.path, "deleted.txt"));
		repo.git(["add", "-A"]);
		const staged = await claudeWorktreeSnapshot(repo.path);
		const stagedParsed = parseCopilotOutput(
			copilotResult(["deleted.txt"]),
			0,
			repo.path,
		);
		assert.deepEqual(
			await validateAdapterOutputs(
				repo.path,
				before,
				staged,
				stagedParsed.output.outputs,
				["deleted.txt"],
				exactPathMatches,
			),
			{
				paths: ["deleted.txt"],
				resultReceipts: ["deleted.txt@deleted"],
			},
		);
		repo.git(["commit", "--quiet", "-m", "delete output"]);
		const after = await claudeWorktreeSnapshot(repo.path);
		const parsed = parseCopilotOutput(
			copilotResult(["deleted.txt"]),
			0,
			repo.path,
		);
		assert.deepEqual(parsed.output.outputs, ["deleted.txt@deleted"]);
		assert.deepEqual(
			await validateAdapterOutputs(
				repo.path,
				before,
				after,
				parsed.output.outputs,
				["deleted.txt"],
				exactPathMatches,
			),
			{
				paths: ["deleted.txt"],
				resultReceipts: ["deleted.txt@deleted"],
			},
		);
		await repo.write("deleted.txt", "restored\n");
		await assert.rejects(
			validateAdapterOutputs(
				repo.path,
				before,
				after,
				parsed.output.outputs,
				["deleted.txt"],
				exactPathMatches,
			),
			/existing path/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("Copilot adapter emits a tombstone and hash for a rename", async () => {
	const { parseCopilotOutput } = await import(
		"../../runner/dist/adapters/copilot-cli.js"
	);
	const { claudeWorktreeSnapshot } = await import(
		"../../runner/dist/adapters/claude-code.js"
	);
	const repo = await tmpRepo("copilot-rename-output");
	try {
		await repo.write("old.txt", "rename me\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		const before = await claudeWorktreeSnapshot(repo.path);
		await rename(
			path.join(repo.path, "old.txt"),
			path.join(repo.path, "new.txt"),
		);
		repo.git(["add", "-A"]);
		const staged = await claudeWorktreeSnapshot(repo.path);
		const stagedParsed = parseCopilotOutput(
			copilotResult(["new.txt", "old.txt"]),
			0,
			repo.path,
		);
		await validateAdapterOutputs(
			repo.path,
			before,
			staged,
			stagedParsed.output.outputs,
			["new.txt", "old.txt"],
			exactPathMatches,
		);
		repo.git(["commit", "--quiet", "-m", "rename output"]);
		const after = await claudeWorktreeSnapshot(repo.path);
		const parsed = parseCopilotOutput(
			copilotResult(["new.txt", "old.txt"]),
			0,
			repo.path,
		);
		assert.equal(parsed.output.outputs.length, 2);
		assert.ok(parsed.output.outputs.includes("old.txt@deleted"));
		assert.ok(
			parsed.output.outputs.some((output) =>
				/^new\.txt@sha256:[0-9a-f]{64}$/.test(output),
			),
		);
		const validated = await validateAdapterOutputs(
			repo.path,
			before,
			after,
			parsed.output.outputs,
			["new.txt", "old.txt"],
			exactPathMatches,
		);
		assert.deepEqual(validated.paths, ["new.txt", "old.txt"]);
		assert.deepEqual(validated.resultReceipts, parsed.output.outputs);
	} finally {
		await repo.cleanup();
	}
});

test("adapters treat ENOTDIR as a tombstone when a parent becomes a file", async () => {
	const { claudeChangedOutputs, claudeWorktreeSnapshot } = await import(
		"../../runner/dist/adapters/claude-code.js"
	);
	const { parseCopilotOutput } = await import(
		"../../runner/dist/adapters/copilot-cli.js"
	);
	const repo = await tmpRepo("adapter-enotdir-output");
	try {
		await repo.write("parent/child.txt", "remove me\n");
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		const before = await claudeWorktreeSnapshot(repo.path);
		await rm(path.join(repo.path, "parent"), {
			recursive: true,
		});
		await repo.write("parent", "replacement\n");
		repo.git(["add", "-A"]);
		const after = await claudeWorktreeSnapshot(repo.path);
		const claudeOutputs = await claudeChangedOutputs(repo.path, before);
		assert.ok(claudeOutputs.includes("parent/child.txt@deleted"));
		assert.ok(
			claudeOutputs.some((output) =>
				/^parent@sha256:[0-9a-f]{64}$/.test(output),
			),
		);
		await validateAdapterOutputs(
			repo.path,
			before,
			after,
			claudeOutputs,
			["parent", "parent/child.txt"],
			exactPathMatches,
		);
		const copilotOutputs = parseCopilotOutput(
			copilotResult(["parent", "parent/child.txt"]),
			0,
			repo.path,
		).output.outputs;
		assert.ok(copilotOutputs.includes("parent/child.txt@deleted"));
		assert.ok(
			copilotOutputs.some((output) =>
				/^parent@sha256:[0-9a-f]{64}$/.test(output),
			),
		);
		await validateAdapterOutputs(
			repo.path,
			before,
			after,
			copilotOutputs,
			["parent", "parent/child.txt"],
			exactPathMatches,
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner bridges the real CP-0020 next and recordRun contracts", async () => {
	const repo = await tmpRepo("runner-core-contract");
	const worktreeRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-worktree-"),
	);
	const worktree = path.join(worktreeRoot, "checkout");
	let addedWorktree = false;
	try {
		await cp(path.join(root, "kit"), path.join(repo.path, "kit"), {
			recursive: true,
		});
		await repo.write(
			"tenet.yaml",
			[
				"standard: 0.3.0",
				"kit_path: kit",
				"level: observe",
				"paths: {records: tenet}",
				"owners: [{id: owner, name: Owner, roles: [owner]}]",
				"stop: {failing_evaluations: 3}",
				"checks: {}",
				"",
			].join("\n"),
		);
		await repo.write(
			"tenet/packets/CP-1234-contract/packet.yaml",
			[
				"id: CP-1234",
				'title: "Recorder contract"',
				"type: feature",
				"lane: careful",
				"stage: build",
				"status: active",
				"history:",
				"  - {at: 2026-12-01T00:00Z, to: intake, by: Owner}",
				"  - {at: 2026-12-01T00:01Z, from: intake, to: build, by: Owner}",
				"",
			].join("\n"),
		);
		repo.git(["add", "."]);
		repo.git(["commit", "--quiet", "-m", "fixture"]);
		repo.git(["worktree", "add", "--quiet", "-b", "contract-test", worktree]);
		addedWorktree = true;
		const assignmentDigest = `sha256:${"a".repeat(64)}`;
		const runId = "00000000-0000-4000-8000-000000000099";
		const request = {
			// The production runner passes the per-work checkout as cwd, not the
			// repository checkout that owns reservations and transcripts.
			schema_version: 1,
			type: "run.ended",
			work: "CP-1234",
			by: "runner",
			run_id: runId,
			seq: 1,
			data: {
				state: "done",
				usage: {
					input_tokens: 5,
					output_tokens: 2,
					cost: {
						amount: 3,
						unit: "premium-request",
						status: "known",
						basis: "local-adapter-evidence",
					},
				},
				cost: {
					amount: 3,
					unit: "premium-request",
					status: "known",
					basis: "local-adapter-evidence",
				},
				subrun_summaries: [
					{
						step: "build",
						attempt: 1,
						assignment_digest: assignmentDigest,
					},
				],
			},
		} as const;
		const core = await loadCoreApi();
		const streams = testStreams(worktree);
		const next = await core.workNext({ ...streams, work: "CP-1234" });
		assert.equal(next.work.alias, "CP-1234");
		const lease = await core.workLease({
			...streams,
			work: "CP-1234",
			minutes: 10,
		});
		assert.equal(lease.lease.id.length, 26);
		await recordOnce(core, streams, request);
		const recordedPath = path.join(
			worktree,
			".tenet",
			"runner",
			"requests",
			"CP-1234",
			`${runId}-1.json`,
		);
		const persisted = JSON.parse(await readFile(recordedPath, "utf8")) as {
			recorded?: boolean;
		};
		assert.equal(persisted.recorded, true);
		const eventsDirectory = path.join(
			worktree,
			"tenet",
			"packets",
			"CP-1234-contract",
			"events",
		);
		const events = await Promise.all(
			(await readdir(eventsDirectory)).map(
				async (filename) =>
					JSON.parse(
						await readFile(path.join(eventsDirectory, filename), "utf8"),
					) as { data: Record<string, unknown> },
			),
		);
		const event = events.find((candidate) => candidate.data.run_id === runId);
		assert.ok(event, "the run.ended event was not recorded in the worktree");
		assert.deepEqual(event.data, {
			run_id: runId,
			seq: 1,
			state: "done",
			usage: {
				input_tokens: 5,
				output_tokens: 2,
				cost: {
					amount: 3,
					unit: "premium-request",
					status: "known",
					basis: "local-adapter-evidence",
				},
			},
			cost: {
				amount: 3,
				unit: "premium-request",
				status: "known",
				basis: "local-adapter-evidence",
			},
			subrun_summaries: [
				{ step: "build", attempt: 1, assignment_digest: assignmentDigest },
			],
		});
		await core.workRelease({
			...streams,
			work: "CP-1234",
			lease: lease.lease.id,
		});
	} finally {
		if (addedWorktree) repo.git(["worktree", "remove", "--force", worktree]);
		await rm(worktreeRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("command adapter substitutes literally and returns structured output only", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-command-"),
	);
	try {
		const script = path.join(here, "fixtures", "scripted-host", "host.mjs");
		const assignment = path.join(
			here,
			"fixtures",
			"scripted-host",
			"assignment.json",
		);
		const adapter = commandAdapter({
			argv: [process.execPath, script, "{card}", "{skill}", "{assignment}"],
		});
		const launch = await adapter.start({
			attempt: 1,
			workdir: temporary,
			card: "card path",
			skill: "skill path",
			assignment_path: assignment,
			timeout_minutes: 1,
			keep_transcript: false,
			log_path: path.join(temporary, "logs", "step.log"),
		});
		const final = await waitForTerminal(adapter, launch.run_id);
		assert.equal(final.state, "done");
		const result = await adapter.result(launch.run_id);
		assert.match(
			result.outputs[0] ?? "",
			/^candidate\.txt@sha256:[0-9a-f]{64}$/,
		);
		assert.deepEqual(result.summary, {
			card: "card path",
			skill: "skill path",
			assignment,
			assignment_bytes: (await readFile(assignment, "utf8")).length,
		});
		await assert.rejects(
			stat(path.join(temporary, "logs", "step.log")),
			/ENOENT/,
		);
	} finally {
		await rm(temporary, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 250,
		});
	}
});

test("managed transcript writes drain before terminal status and result", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-transcript-drain-"),
	);
	const log = path.join(temporary, "logs", "drained.log");
	let releaseWrite = () => {};
	const blocked = new Promise<void>((resolve) => {
		releaseWrite = resolve;
	});
	let writerStarted = () => {};
	const started = new Promise<void>((resolve) => {
		writerStarted = resolve;
	});
	let activeWrites = 0;
	let maxActiveWrites = 0;
	try {
		const launch = await startManaged(
			process.execPath,
			[
				"-e",
				"process.stdout.write('stdout settled\\n'); process.stderr.write('stderr settled\\n')",
			],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: "assignment",
				timeout_minutes: 1,
				keep_transcript: true,
				log_path: log,
			},
			(stdout, exitCode) => ({
				output: { outputs: [], summary: { stdout } },
				status: {
					state: exitCode === 0 ? "done" : "failed",
					exit_code: exitCode,
				},
			}),
			async (filename, content) => {
				activeWrites += 1;
				maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
				writerStarted();
				await blocked;
				await appendFile(filename, content, "utf8");
				activeWrites -= 1;
			},
		);
		await started;
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal((await managedStatus(launch.run_id)).state, "running");
		await assert.rejects(managedResult(launch.run_id), /not finished/);
		releaseWrite();
		const final = await waitForTerminal(
			{ status: managedStatus },
			launch.run_id,
		);
		assert.equal(final.state, "done");
		assert.ok((await managedResult(launch.run_id)).summary);
		assert.equal(maxActiveWrites, 1);
		const source = await readFile(log, "utf8");
		assert.match(source, /\[stdout\] stdout settled/);
		assert.match(source, /\[stderr\] stderr settled/);
	} finally {
		releaseWrite();
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed Windows launch kills descendants spawned after launch", {
	skip: process.platform !== "win32",
}, async () => {
	const script = path.join(here, "fixtures", "stop-tree", "survivor.mjs");
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-windows-job-"),
	);
	const stateFile = path.join(temporary, "processes.json");
	try {
		const launch = await startManaged(
			process.execPath,
			[script, stateFile, "leader-exit"],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: true,
				log_path: path.join(temporary, "step.log"),
			},
			(_stdout, exitCode) => ({
				output: { outputs: [], summary: null },
				status: {
					state: exitCode === 0 ? "done" : "failed",
					exit_code: exitCode,
				},
			}),
		);
		await waitForPath(stateFile);
		const state = JSON.parse(await readFile(stateFile, "utf8")) as {
			child: number;
		};
		const descendant = await captureProcessIdentity(
			state.child,
			process.execPath,
			temporary,
		);
		const final = await waitForTerminal(
			{ status: managedStatus },
			launch.run_id,
		);
		assert.equal(final.state, "done");
		assert.notEqual(await probeProcessIdentity(descendant, temporary), "live");
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed Windows launch runs batch-file executables", {
	skip: process.platform !== "win32",
}, async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-windows-cmd-"),
	);
	const commandDirectory = path.join(temporary, "directory with spaces");
	const command = path.join(commandDirectory, "host");
	const shim = `${command}.cmd`;
	const capture = path.join(commandDirectory, "capture.mjs");
	const expected = [
		"argument with spaces",
		"C:\\trailing\\",
		'quoted "value"',
		"a&b",
		"%PATH%",
		"100%",
	];
	await mkdir(commandDirectory, { recursive: true });
	await writeFile(command, "#!/bin/sh\nexit 99\n");
	await writeFile(
		capture,
		"process.stdout.write(JSON.stringify(process.argv.slice(2)))\n",
	);
	await writeFile(
		shim,
		`@echo off\r\n"${process.execPath}" "${capture}" %*\r\n`,
	);
	try {
		let captured: unknown;
		const launch = await startManaged(
			command,
			expected,
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: false,
				log_path: path.join(temporary, "step.log"),
			},
			(stdout, exitCode) => {
				captured = JSON.parse(stdout);
				return {
					output: { outputs: [], summary: captured },
					status: {
						state: exitCode === 0 ? "done" : "failed",
						exit_code: exitCode,
					},
				};
			},
		);
		const terminal = await waitForTerminal(
			{ status: managedStatus },
			launch.run_id,
		);
		assert.equal(terminal.state, "done");
		assert.deepEqual(captured, expected);
		assert.deepEqual((await managedResult(launch.run_id)).summary, expected);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed Windows launch preserves trailing backslashes in quoted arguments", {
	skip: process.platform !== "win32",
}, async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-windows-args-"),
	);
	const expected = ["C:\\directory with space\\", 'C:\\quoted "directory\\'];
	let captured: string[] = [];
	try {
		const launch = await startManaged(
			process.execPath,
			[
				"-e",
				"process.stdout.write(JSON.stringify(process.argv.slice(1)))",
				...expected,
			],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: false,
				log_path: path.join(temporary, "step.log"),
			},
			(stdout, exitCode) => {
				captured = JSON.parse(stdout) as string[];
				return {
					output: { outputs: [], summary: "arguments captured" },
					status: {
						state: exitCode === 0 ? "done" : "failed",
						exit_code: exitCode,
					},
				};
			},
		);
		await waitForTerminal({ status: managedStatus }, launch.run_id);
		assert.deepEqual(captured, expected);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed identity capture failure stops the launched process", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-identity-failure-"),
	);
	let captures = 0;
	let identity: Awaited<ReturnType<typeof captureProcessIdentity>> | undefined;
	const before = managedRunCounts();
	try {
		await assert.rejects(
			startManaged(
				process.execPath,
				["-e", "setInterval(() => {}, 1000)"],
				{
					attempt: 1,
					workdir: temporary,
					card: "card",
					skill: "skill",
					assignment_path: "assignment",
					timeout_minutes: 1,
					keep_transcript: false,
					log_path: path.join(temporary, "step.log"),
				},
				() => ({
					output: { outputs: [], summary: {} },
					status: { state: "done", exit_code: 0 },
				}),
				async () => {},
				async (pid, command, cwd, ownsGroup) => {
					identity = await captureProcessIdentity(pid, command, cwd, ownsGroup);
					captures += 1;
					if (captures === 1) throw new Error("identity capture failed");
					return identity;
				},
			),
			/identity capture failed/,
		);
		assert.ok(identity);
		assert.notEqual(await probeProcessIdentity(identity, temporary), "live");
		assert.deepEqual(managedRunCounts(), before);
	} finally {
		if (
			identity &&
			(await probeProcessIdentity(identity, temporary)) === "live"
		) {
			await stopProcessIdentity(identity, temporary);
		}
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed launch errors are consumed before missing pid rejection", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-spawn-error-"),
	);
	const before = managedRunCounts();
	try {
		await assert.rejects(
			startManaged(
				path.join(temporary, "missing-host"),
				[],
				{
					attempt: 1,
					workdir: temporary,
					card: "card",
					skill: "skill",
					assignment_path: path.join(temporary, "assignment.json"),
					timeout_minutes: 1,
					keep_transcript: false,
					log_path: path.join(temporary, "step.log"),
				},
				() => ({
					output: { outputs: [], summary: null },
					status: { state: "failed", exit_code: 1 },
				}),
			),
			(error: NodeJS.ErrnoException) => {
				assert.match(error.message, /ENOENT|not found|cannot find/i);
				return true;
			},
		);
		assert.deepEqual(managedRunCounts(), before);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed late identity failure cannot publish a terminal run", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-late-identity-failure-"),
	);
	const before = managedRunCounts();
	let captures = 0;
	let identity: Awaited<ReturnType<typeof captureProcessIdentity>> | undefined;
	try {
		await assert.rejects(
			startManaged(
				process.execPath,
				["-e", "process.stdout.write('quick')"],
				{
					attempt: 1,
					workdir: temporary,
					card: "card",
					skill: "skill",
					assignment_path: path.join(temporary, "assignment.json"),
					timeout_minutes: 1,
					keep_transcript: false,
					log_path: path.join(temporary, "step.log"),
				},
				() => ({
					output: { outputs: [], summary: null },
					status: { state: "done", exit_code: 0 },
				}),
				async () => {},
				async (pid, command, cwd, ownsGroup) => {
					captures += 1;
					identity ??= await captureProcessIdentity(
						pid,
						command,
						cwd,
						ownsGroup,
					);
					if (captures === 1) {
						await new Promise((resolve) => setTimeout(resolve, 100));
						throw new Error("late identity capture failed");
					}
					return identity;
				},
			),
			/late identity capture failed/,
		);
		assert.deepEqual(managedRunCounts(), before);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed terminal states retain snapshots without active runs", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-terminal-retention-"),
	);
	const before = managedRunCounts();
	const parse = (stdout: string, exitCode: number) => ({
		output: { outputs: [], summary: stdout || null },
		status: {
			state: exitCode === 0 ? ("done" as const) : ("failed" as const),
			exit_code: exitCode,
			usage: {
				cost: { amount: null, unit: null, status: "unknown" as const },
			},
		},
	});
	const launchInput = {
		attempt: 1,
		workdir: temporary,
		card: "card",
		skill: "skill",
		assignment_path: path.join(temporary, "assignment.json"),
		timeout_minutes: 1,
		keep_transcript: false,
		log_path: path.join(temporary, "step.log"),
	};
	try {
		const done = await startManaged(
			process.execPath,
			["-e", "process.stdout.write('done')"],
			launchInput,
			parse,
		);
		assert.equal(
			(await waitForTerminal({ status: managedStatus }, done.run_id)).state,
			"done",
		);
		assert.equal(managedRunCounts().active, before.active);
		assert.deepEqual(await managedResult(done.run_id), {
			outputs: [],
			summary: "done",
		});
		assert.equal((await managedStatus(done.run_id)).state, "done");

		const failed = await startManaged(
			process.execPath,
			["-e", "process.stdout.write('failed'); process.exitCode = 7"],
			launchInput,
			parse,
		);
		assert.equal(
			(await waitForTerminal({ status: managedStatus }, failed.run_id)).state,
			"failed",
		);
		assert.equal(managedRunCounts().active, before.active);
		assert.equal((await managedStatus(failed.run_id)).state, "failed");
		await assert.rejects(managedResult(failed.run_id), /exited with 7/);

		const cancelled = await startManaged(
			process.execPath,
			["-e", "process.stdout.write('cancelled'); setInterval(() => {}, 1000)"],
			launchInput,
			parse,
		);
		assert.equal(await cancelManaged(cancelled.run_id, temporary), true);
		assert.equal((await managedStatus(cancelled.run_id)).state, "cancelled");
		assert.equal(managedRunCounts().active, before.active);
		assert.equal((await managedStatus(cancelled.run_id)).state, "cancelled");
		const counts = managedRunCounts();
		assert.equal(counts.active, before.active);
		assert.equal(counts.pending, before.pending);
		assert.ok(counts.retained <= counts.terminalLimit);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed terminal history never evicts unconsumed runs", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-unconsumed-terminals-"),
	);
	const before = managedRunCounts();
	const launches: Array<{ run_id: string; summary: string }> = [];
	try {
		for (let index = 0; index < before.terminalLimit + 1; index += 1) {
			const summary = `terminal-${index}`;
			const launch = await startManaged(
				process.execPath,
				["-e", `process.stdout.write('${summary}')`],
				{
					attempt: 1,
					workdir: temporary,
					card: "card",
					skill: "skill",
					assignment_path: path.join(temporary, "assignment.json"),
					timeout_minutes: 1,
					keep_transcript: false,
					log_path: path.join(temporary, "step.log"),
				},
				(stdout, exitCode) => ({
					output: { outputs: [], summary: stdout },
					status: {
						state: exitCode === 0 ? "done" : "failed",
						exit_code: exitCode,
					},
				}),
			);
			launches.push({ run_id: launch.run_id, summary });
		}
		const deadline = Date.now() + 10_000;
		while (managedRunCounts().pending < before.pending + launches.length) {
			if (Date.now() >= deadline)
				throw new Error("terminal runs did not finish");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		for (const launch of launches) {
			assert.equal((await managedStatus(launch.run_id)).state, "done");
			assert.deepEqual(await managedResult(launch.run_id), {
				outputs: [],
				summary: launch.summary,
			});
		}
		const counts = managedRunCounts();
		assert.equal(counts.pending, before.pending);
		assert.ok(counts.retained <= counts.terminalLimit);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed unconfirmed cancellation retires its later terminal state", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-uncertain-terminal-"),
	);
	const release = path.join(temporary, "release");
	const before = managedRunCounts();
	try {
		const launch = await startManaged(
			process.execPath,
			[
				"-e",
				"const fs=require('node:fs');process.stdout.write('eventual');setInterval(()=>{if(fs.existsSync(process.argv[1]))process.exit(0)},10)",
				release,
			],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: false,
				log_path: path.join(temporary, "step.log"),
			},
			(stdout, exitCode) => ({
				output: { outputs: [], summary: stdout },
				status: {
					state: exitCode === 0 ? "done" : "failed",
					exit_code: exitCode,
				},
			}),
		);
		assert.equal(
			await cancelManaged(launch.run_id, temporary, async () => false),
			false,
		);
		await writeFile(release, "done\n", "utf8");
		const deadline = Date.now() + 10_000;
		while (managedRunCounts().active > before.active) {
			if (Date.now() >= deadline)
				throw new Error("uncertain terminal run did not retire");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.equal(managedRunCounts().pending, before.pending);
		assert.equal((await managedStatus(launch.run_id)).state, "done");
		assert.deepEqual(await managedResult(launch.run_id), {
			outputs: [],
			summary: "eventual",
		});
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed cancellation discards an already terminal run", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-terminal-cancel-"),
	);
	const before = managedRunCounts();
	try {
		const launch = await startManaged(
			process.execPath,
			["-e", "process.stdout.write('already done')"],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: false,
				log_path: path.join(temporary, "step.log"),
			},
			(stdout, exitCode) => ({
				output: { outputs: [], summary: stdout },
				status: {
					state: exitCode === 0 ? "done" : "failed",
					exit_code: exitCode,
				},
			}),
		);
		const deadline = Date.now() + 10_000;
		while (managedRunCounts().pending < before.pending + 1) {
			if (Date.now() >= deadline)
				throw new Error("terminal run was not published");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.equal(await cancelManaged(launch.run_id, temporary), false);
		assert.equal(managedRunCounts().pending, before.pending);
		assert.equal((await managedStatus(launch.run_id)).state, "done");
		assert.deepEqual(await managedResult(launch.run_id), {
			outputs: [],
			summary: "already done",
		});
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed status waits for cancellation terminal publication", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-cancel-publication-"),
	);
	let stoppedResolve = () => {};
	const stopped = new Promise<void>((resolve) => {
		stoppedResolve = resolve;
	});
	let publishResolve = () => {};
	const publish = new Promise<void>((resolve) => {
		publishResolve = resolve;
	});
	try {
		const launch = await startManaged(
			process.execPath,
			["-e", "process.stdout.write('usage'); setInterval(() => {}, 1000)"],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: false,
				log_path: path.join(temporary, "step.log"),
			},
			(stdout, exitCode) => ({
				output: { outputs: [], summary: stdout },
				status: {
					state: exitCode === 0 ? "done" : "failed",
					exit_code: exitCode,
					usage: {
						input_tokens: 4,
						cost: {
							amount: 1,
							unit: "premium-request",
							status: "known" as const,
						},
					},
				},
			}),
		);
		const terminalizingBaseline = managedRunCounts().terminalizing;
		const cancellation = cancelManaged(
			launch.run_id,
			temporary,
			async (identity, cwd) => {
				const confirmed = await stopProcessIdentity(identity, cwd);
				stoppedResolve();
				await publish;
				return confirmed;
			},
		);
		await stopped;
		const deadline = Date.now() + 10_000;
		while (managedRunCounts().terminalizing < terminalizingBaseline + 1) {
			if (Date.now() >= deadline)
				throw new Error("cancelled run did not reach terminalization");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		let statusSettled = false;
		const status = managedStatus(launch.run_id).then((value) => {
			statusSettled = true;
			return value;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(statusSettled, false);
		publishResolve();
		assert.equal(await cancellation, true);
		const terminal = await status;
		assert.equal(terminal.state, "cancelled");
		assert.equal(terminal.usage?.input_tokens, 4);
		assert.equal((await managedStatus(launch.run_id)).state, "cancelled");
	} finally {
		publishResolve();
		await rm(temporary, { recursive: true, force: true });
	}
});

test("runner cancels a launch when running-state persistence fails", async () => {
	const reservation = {
		work: "CP-RECOVERY",
		phase: "launching",
		stop_state: "uncertain",
		host_identity: null,
		recovery_action: "launching",
	};
	const identity = { pid: 42 };
	let writes = 0;
	let cancellations = 0;
	let consumed = 0;
	await assert.rejects(
		persistStartedRun({
			work: reservation.work,
			reservation: reservation as never,
			launch: {
				run_id: "launch-1",
				process_identity: identity as never,
			},
			async persist() {
				writes += 1;
				if (writes === 1) throw new Error("checkpoint failed");
			},
			async cancel() {
				cancellations += 1;
				return true;
			},
			async consumeCancelled() {
				consumed += 1;
			},
		}),
		/checkpoint failed/,
	);
	assert.equal(cancellations, 1);
	assert.equal(consumed, 1);
	assert.equal(writes, 2);
	assert.equal(reservation.phase, "launch-failed");
	assert.equal(reservation.stop_state, "stopped");
	assert.equal(reservation.host_identity, identity);
});

test("runner preserves uncertainty when post-launch cleanup fails", async () => {
	const reservation = {
		work: "CP-UNCERTAIN",
		phase: "launching",
		stop_state: "uncertain",
		host_identity: null,
		recovery_action: "launching",
	};
	let writes = 0;
	await assert.rejects(
		persistStartedRun({
			work: reservation.work,
			reservation: reservation as never,
			launch: {
				run_id: "launch-2",
				process_identity: { pid: 84 } as never,
			},
			async persist() {
				writes += 1;
				if (writes === 1) throw new Error("checkpoint failed");
			},
			async cancel() {
				return false;
			},
		}),
		/checkpoint failed/,
	);
	assert.equal(writes, 2);
	assert.equal(reservation.phase, "stopping-uncertain");
	assert.equal(reservation.stop_state, "uncertain");
});

test("managed identity cleanup failure is explicitly uncertain", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-uncertain-identity-"),
	);
	let identity: Awaited<ReturnType<typeof captureProcessIdentity>> | undefined;
	try {
		await assert.rejects(
			startManaged(
				process.execPath,
				["-e", "setInterval(() => {}, 1000)"],
				{
					attempt: 1,
					workdir: temporary,
					card: "card",
					skill: "skill",
					assignment_path: "assignment",
					timeout_minutes: 1,
					keep_transcript: false,
					log_path: path.join(temporary, "step.log"),
				},
				() => ({
					output: { outputs: [], summary: {} },
					status: { state: "done", exit_code: 0 },
				}),
				async () => {},
				async (pid, command, cwd, ownsGroup) => {
					identity = await captureProcessIdentity(pid, command, cwd, ownsGroup);
					throw new Error("identity unavailable");
				},
			),
			(error: Error) =>
				error.name === "UncertainHostStopError" &&
				/process cleanup could not be confirmed/.test(error.message),
		);
		assert.ok(identity);
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.notEqual(await probeProcessIdentity(identity, temporary), "live");
	} finally {
		if (
			identity &&
			(await probeProcessIdentity(identity, temporary)) === "live"
		) {
			await stopProcessIdentity(identity, temporary);
		}
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed cancellation waits for slow transcript drain", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-slow-transcript-cancel-"),
	);
	const log = path.join(temporary, "logs", "slow.log");
	let releaseWrite = () => {};
	const blocked = new Promise<void>((resolve) => {
		releaseWrite = resolve;
	});
	let writerStarted = () => {};
	const started = new Promise<void>((resolve) => {
		writerStarted = resolve;
	});
	try {
		const launch = await startManaged(
			process.execPath,
			[
				"-e",
				"process.stdout.write('usage settled\\n'); setInterval(() => {}, 1000)",
			],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: "assignment",
				timeout_minutes: 1,
				keep_transcript: true,
				log_path: log,
			},
			(stdout, exitCode) => ({
				output: { outputs: [], summary: { stdout } },
				status: {
					state: exitCode === 0 ? "done" : "failed",
					exit_code: exitCode,
				},
			}),
			async (filename, content) => {
				writerStarted();
				await blocked;
				await appendFile(filename, content, "utf8");
			},
		);
		await started;
		let cancelled = false;
		const cancellation = cancelManaged(launch.run_id, temporary).then(
			(confirmed) => {
				cancelled = true;
				return confirmed;
			},
		);
		await new Promise((resolve) => setTimeout(resolve, 5_200));
		assert.equal(cancelled, false);
		assert.equal((await managedStatus(launch.run_id)).state, "running");
		releaseWrite();
		assert.equal(await cancellation, true);
		assert.equal((await managedStatus(launch.run_id)).state, "cancelled");
		assert.match(await readFile(log, "utf8"), /usage settled/);
	} finally {
		releaseWrite();
		await rm(temporary, { recursive: true, force: true });
	}
});

test("managed status waits for asynchronous output parsing", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-async-parse-"),
	);
	try {
		const launch = await startManaged(
			process.execPath,
			["-e", "process.stdout.write('structured')"],
			{
				attempt: 1,
				workdir: temporary,
				card: "card",
				skill: "skill",
				assignment_path: path.join(temporary, "assignment.json"),
				timeout_minutes: 1,
				keep_transcript: false,
				log_path: path.join(temporary, "step.log"),
			},
			async (stdout, code) => {
				await new Promise((resolve) => setTimeout(resolve, 250));
				assert.equal(stdout, "structured");
				return {
					output: { outputs: [], summary: "parsed" },
					status: {
						state: code === 0 ? "done" : "failed",
						exit_code: code,
						usage: {
							cost: { amount: null, unit: null, status: "unknown" },
						},
					},
				};
			},
		);
		const status = await waitForTerminal(
			{
				status: (runId: string) => managedStatus(runId),
			},
			launch.run_id,
		);
		assert.equal(status.state, "done");
		assert.deepEqual(await managedResult(launch.run_id), {
			outputs: [],
			summary: "parsed",
		});
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("command adapter masks secret-valued environment input in opted-in logs", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-secret-"),
	);
	const script = path.join(here, "fixtures", "host-output", "secret-host.mjs");
	const log = path.join(temporary, "logs", "secret.log");
	try {
		const adapter = commandAdapter({ argv: [process.execPath, script] });
		const launch = await adapter.start({
			attempt: 1,
			workdir: temporary,
			card: "card",
			skill: "skill",
			assignment_path: "assignment",
			timeout_minutes: 1,
			keep_transcript: true,
			log_path: log,
			environment: { TENET_RUNNER_TOKEN: "not-for-records" },
		});
		await waitForTerminal(adapter, launch.run_id);
		await adapter.result(launch.run_id);
		const source = await readFile(log, "utf8");
		assert.doesNotMatch(source, /not-for-records/);
		assert.match(source, /\[redacted\]/);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("command adapter proves the local approval-to-ready-pull-request loop", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command");
	assert.equal(proof.adapter, "command");
	assert.equal(proof.records, 2);
});

test("runner starts quick pull-request work without forbidden core mutations", async () => {
	const repo = await tmpRepo("runner-quick-pr");
	const remoteRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-quick-origin-"),
	);
	const remote = path.join(remoteRoot, "origin.git");
	const branch = "tenet/pr-194-quick";
	const host = path.join(here, "fixtures", "e2e-host", "host.mjs");
	let records = 0;
	const runRecords: unknown[] = [];
	let ready = false;
	const nextAction = {
		who: "agent",
		action: "run-loop",
		command: "tenet assign --step work --work pr-194",
	};
	try {
		await repo.write("README.md", "quick work\n");
		await repo.write("kit/agents/builder.md", "Implement the pull request.\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial quick work"]);
		repo.git(["branch", "-m", "main"]);
		assert.equal(
			spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status,
			0,
		);
		assert.equal(
			spawnSync(
				"git",
				[`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"],
				{ encoding: "utf8" },
			).status,
			0,
		);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main"]);
		repo.git(["branch", branch]);
		repo.git(["push", "origin", branch]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: {
					command: {
						argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"],
					},
				},
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const forbidden = (name: string) => async () => {
			throw new Error(`${name} is forbidden for quick pull-request work`);
		};
		const core = {
			async workNext() {
				return {
					records_revision: null,
					work: {
						alias: "pr-194",
						id: "pr-194",
						station: "build",
						status: "active",
						lane: "quick",
						endpoint: null,
					},
					next_actions: [nextAction],
				};
			},
			async recordRun(input: { file: string }) {
				records += 1;
				runRecords.push(JSON.parse(await readFile(input.file, "utf8")));
				return {
					work: null,
					events: [],
					next: null,
				};
			},
			workAssign: forbidden("assign"),
			workResult: forbidden("result"),
			workLease: forbidden("lease"),
			workRelease: forbidden("release"),
			workNew: forbidden("new"),
			async workEscalate() {
				throw new Error("unexpected escalation");
			},
		};
		const result = await start({
			cwd: repo.path,
			works: ["pr-194"],
			adapter: "command",
			allowUntested: true,
			until: "pull-request",
			core,
			forge: {
				async headForPullRequest() {
					return branch;
				},
				async detailsForPullRequest() {
					return {
						title: "Quick pull-request proof",
						body: "Implement candidate.txt.",
						files: ["candidate.txt"],
					};
				},
				async findPullRequests() {
					return [{ number: 194, head: branch, base: "main" }];
				},
				async createDraft() {
					throw new Error("the pull request already exists");
				},
				async ready() {
					ready = true;
				},
			},
		});
		const quickReservation = JSON.parse(
			await readFile(
				path.join(repo.path, ".tenet", "runner", "works", "pr-194.json"),
				"utf8",
			),
		);
		assert.deepEqual(
			result.works,
			[{ work: "pr-194", state: "reached", attempt: 1 }],
			JSON.stringify({ quickReservation, runRecords }),
		);
		assert.equal(records, 2);
		assert.equal(ready, true);
	} finally {
		await rm(remoteRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner reports quick pull-request lookup failures as work refusals", async () => {
	const repo = await tmpRepo("runner-quick-pr-lookup");
	try {
		await repo.write("README.md", "quick lookup refusal\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial quick lookup refusal"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			works: ["pr-1"],
			adapter: "command",
			allowUntested: true,
			forge: {
				async headForPullRequest() {
					throw new Error("pull request not found");
				},
			},
		});
		assert.deepEqual(result.works, [
			{ work: "pr-1", state: "refused", attempt: 0, code: "TN-WORK-STALE" },
		]);
		assert.notEqual(result.works[0]?.code, "TN-INTERNAL");
	} finally {
		await repo.cleanup();
	}
});

test("runner reports quick pull-request detail failures as work refusals", async () => {
	const repo = await tmpRepo("runner-quick-pr-details");
	const remoteRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-detail-origin-"),
	);
	const remote = path.join(remoteRoot, "origin.git");
	const work = "pr-194";
	const branch = "tenet/pr-194-details";
	try {
		await repo.write("README.md", "quick details refusal\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial quick details refusal"]);
		repo.git(["branch", "-m", "main"]);
		spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" });
		spawnSync(
			"git",
			[`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"],
			{ encoding: "utf8" },
		);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main"]);
		repo.git(["branch", branch]);
		repo.git(["push", "origin", branch]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			works: [work],
			adapter: "command",
			allowUntested: true,
			core: {
				async workNext() {
					return {
						records_revision: null,
						work: {
							alias: work,
							id: work,
							station: "build",
							status: "active",
							lane: "quick",
							endpoint: null,
						},
						next_actions: [
							{
								who: "agent",
								action: "run-loop",
								command: `tenet assign --step work --work ${work}`,
							},
						],
					};
				},
			},
			forge: {
				async headForPullRequest() {
					return branch;
				},
				async detailsForPullRequest() {
					throw new Error("pull request details unavailable");
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work,
				state: "refused",
				attempt: 0,
				code: "TN-WORK-STALE",
			},
		]);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works", `${work}.json`)),
			/ENOENT/,
		);
	} finally {
		await rm(remoteRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner refuses new work without origin before creating state", async () => {
	const repo = await tmpRepo("runner-new-no-origin");
	let workNewCalls = 0;
	try {
		await repo.write("README.md", "no origin\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial no origin proof"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork: {
				title: "No origin",
				type: "feature",
				workType: "code",
				lane: "careful",
				base: "HEAD",
			},
			core: {
				async workNew() {
					workNewCalls += 1;
					throw new Error("new work should not run");
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work: "--new",
				state: "refused",
				attempt: 0,
				code: "TN-WORK-STALE",
			},
		]);
		assert.equal(workNewCalls, 0);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works")),
			/ENOENT/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner refuses an unknown new-work base before creating state", async () => {
	const repo = await tmpRepo("runner-new-unknown-base");
	let workNewCalls = 0;
	try {
		await repo.write("README.md", "unknown base\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial unknown base proof"]);
		repo.git(["remote", "add", "origin", repo.path]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork: {
				title: "Unknown base",
				type: "feature",
				workType: "code",
				lane: "careful",
				base: "missing-base",
			},
			core: {
				async workNew() {
					workNewCalls += 1;
					throw new Error("new work should not run");
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work: "--new",
				state: "refused",
				attempt: 0,
				code: "TN-USAGE-WORK",
			},
		]);
		assert.equal(workNewCalls, 0);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works")),
			/ENOENT/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner restores work state when validation refuses before a host", async () => {
	const repo = await tmpRepo("runner-restore-refusal");
	const remoteRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-restore-origin-"),
	);
	const remote = path.join(remoteRoot, "origin.git");
	const work = "pr-194";
	const branch = "tenet/pr-194-refusal";
	const worktree = path.join(repo.path, ".tenet", "runs", work, "worktree");
	try {
		await repo.write("README.md", "restore refusal\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial restore refusal"]);
		repo.git(["branch", "-m", "main"]);
		spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" });
		spawnSync(
			"git",
			[`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"],
			{ encoding: "utf8" },
		);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main"]);
		repo.git(["branch", branch]);
		repo.git(["push", "origin", branch]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const prior = (
			await reserve(
				repo.path,
				work,
				worktree,
				branch,
				new Date(Date.now() + 1_800_000),
			)
		).reservation;
		prior.phase = "stopped";
		prior.stop_state = "stopped";
		prior.recovery_action = "Original state";
		await saveReservation(repo.path, prior);
		const before = await readFile(
			path.join(repo.path, ".tenet", "runner", "works", `${work}.json`),
			"utf8",
		);
		const result = await start({
			cwd: repo.path,
			works: [work],
			adapter: "command",
			allowUntested: true,
			core: {
				async workNext() {
					throw {
						code: "TN-RUNNER-CONFIG",
						message: "simulated pre-host refusal",
						exitCode: 2,
					};
				},
			},
			forge: {
				async headForPullRequest() {
					return branch;
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work,
				state: "refused",
				attempt: 0,
				code: "TN-RUNNER-CONFIG",
			},
		]);
		const after = await readFile(
			path.join(repo.path, ".tenet", "runner", "works", `${work}.json`),
			"utf8",
		);
		assert.equal(after, before);
	} finally {
		await rm(remoteRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner dispatches tenet steps by script, not by host", () => {
	assert.equal(
		actionRunsHost({
			who: "agent",
			action: "run-loop",
			command: "tenet assign --step work --work pr-194",
		}),
		true,
	);
	assert.equal(
		actionRunsHost({
			who: "agent",
			action: "agent/verify",
			command: "tenet --version",
		}),
		false,
	);
	assert.equal(
		actionRunsHost({
			who: "agent",
			action: "verify",
			command: "tenet --version",
		}),
		false,
	);
});

test("runner CLI includes per-work failures in --json errors", async () => {
	const repo = await tmpRepo("runner-cli-errors");
	const stdout = capture();
	const stderr = capture();
	try {
		await repo.write("README.md", "CLI errors\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial CLI error proof"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const exitCode = await runCli({
			argv: [
				"start",
				"missing-work",
				"--adapter",
				"command",
				"--allow-untested",
				"--json",
				"--cwd",
				repo.path,
			],
			stdout: stdout.stream,
			stderr: stderr.stream,
		});
		assert.equal(exitCode, 2);
		const envelope = JSON.parse(stdout.text());
		assert.equal(envelope.ok, false);
		assert.equal(envelope.errors.length, 1);
		assert.equal(envelope.errors[0].code, "TN-USAGE-WORK");
		assert.match(envelope.errors[0].message, /No branch found/);
		assert.equal(stderr.text(), "");
	} finally {
		await repo.cleanup();
	}
});

test("runner CLI renders human text without --json", async () => {
	const repo = await tmpRepo("runner-cli-human");
	const stdout = capture();
	const stderr = capture();
	try {
		await repo.write("README.md", "CLI human output\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial CLI human proof"]);
		const exitCode = await runCli({
			argv: ["doctor", "--cwd", repo.path],
			stdout: stdout.stream,
			stderr: stderr.stream,
		});
		assert.equal(exitCode, 0);
		assert.equal(stdout.text(), "");
		assert.match(stderr.text(), /^adapters:\n/);
		assert.doesNotMatch(stderr.text(), /^\s*\{/);
		assert.match(stderr.text(), /bots_hint: /);
	} finally {
		await repo.cleanup();
	}
});

test("runner help documents every option and configuration key", async () => {
	const output = help();
	for (const value of [
		"--adapter claude-code|copilot-cli|command",
		"--until approval|pull-request|done",
		"--wait-minutes",
		"--parallel",
		"--allow-untested",
		"--keep-transcripts",
		"--title",
		"--type",
		"--work-type",
		"--lane quick|careful|deep",
		"--base",
		"--release-uncertain",
		"--qualify claude-code|copilot-cli",
		"--json",
		"--cwd",
		"schema_version: 1",
		"default_adapter:",
		"adapters.claude-code.executable",
		"adapters.copilot-cli.executable",
		"adapters.command.argv",
		"limits.timeout_minutes",
		"limits.ci_wait_minutes",
		"limits.usd_per_step",
		"allow_unenforced_usd",
		"transcripts:",
	]) {
		assert.ok(output.includes(value), value);
	}
	const reference = await readFile(
		path.join(root, "docs", "reference-runner.md"),
		"utf8",
	);
	for (const value of [
		"claude-code", "copilot-cli", "command",
		"approval", "pull-request", "done",
		"--wait-minutes",
		"--parallel",
		"--allow-untested",
		"--keep-transcripts",
		"--new",
		"--release-uncertain",
		"--qualify",
		"schema_version",
		"default_adapter",
		"adapters.command.argv",
		"limits.timeout_minutes",
		"limits.ci_wait_minutes",
		"limits.usd_per_step",
		"allow_unenforced_usd",
		"transcripts",
	]) {
		assert.ok(reference.includes(value), value);
	}
});

test("runner handles quick new work without runner state", async () => {
	const repo = await tmpRepo("runner-quick-new");
	try {
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const result = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork: {
				title: "Quick proof",
				type: "feature",
				workType: "code",
				lane: "quick",
				base: "main",
			},
			core: {
				async workNew() {
					return {
						work: null,
						events: [],
						next: {
							who: "person",
							action: "open-pull-request",
							command: null,
						},
						branch: "",
					};
				},
			},
		});
		assert.deepEqual(result.works, [
			{
				work: "quick",
				state: "waiting-human",
				attempt: 0,
				code: "TN-USAGE-WORK",
			},
		]);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runner", "works")),
			/ENOENT/,
		);
		await assert.rejects(
			stat(path.join(repo.path, ".tenet", "runs", "new")),
			/ENOENT/,
		);
	} finally {
		await repo.cleanup();
	}
});

test("new-work recovery repairs a partially registered directory", async () => {
	const repo = await tmpRepo("runner-new-worktree");
	const partial = path.join(
		repo.path,
		".tenet",
		"runs",
		"new",
		"partial",
		"worktree",
	);
	try {
		await repo.write("README.md", "new worktree proof\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial worktree proof"]);
		await mkdir(partial, { recursive: true });
		await writeFile(path.join(partial, "sentinel.txt"), "partial\n");
		const { newWorktree, registeredWorktree } = await import(
			"../../runner/dist/worktrees.js"
		);
		assert.equal(await registeredWorktree(partial), false);
		assert.equal(await newWorktree(repo.path, "HEAD", partial), partial);
		assert.equal(await registeredWorktree(partial), true);
		assert.equal(await registeredWorktree(partial, "not-the-branch"), false);
		await assert.rejects(stat(path.join(partial, "sentinel.txt")), /ENOENT/);
		assert.equal(
			path.resolve(
				spawnSync("git", ["rev-parse", "--show-toplevel"], {
					cwd: partial,
					encoding: "utf8",
				}).stdout.trim(),
			),
			path.resolve(partial),
		);
	} finally {
		await repo.cleanup();
	}
});

test("runner reuses the original worktree after interrupted new-work creation", async () => {
	const repo = await tmpRepo("runner-new-recovery");
	const remoteRoot = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-new-origin-"),
	);
	const remote = path.join(remoteRoot, "origin.git");
	const branch = "tenet/cp-new-recovery";
	let workNewCalls = 0;
	let originalWorktree = "";
	try {
		await repo.write("README.md", "new work recovery\n");
		repo.git(["add", "."]);
		repo.git(["commit", "-m", "Initial new work"]);
		repo.git(["branch", "-m", "main"]);
		assert.equal(
			spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status,
			0,
		);
		assert.equal(
			spawnSync(
				"git",
				[`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"],
				{ encoding: "utf8" },
			).status,
			0,
		);
		repo.git(["remote", "add", "origin", remote]);
		repo.git(["push", "-u", "origin", "main"]);
		repo.git(["remote", "set-head", "origin", "main"]);
		await repo.write(
			".tenet/runner.yaml",
			`${JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: { command: { argv: [process.execPath, "-e", "0"] } },
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "drop",
			})}\n`,
		);
		const work = {
			alias: "CP-NEW",
			id: "CP-NEW",
			station: "build",
			status: "done",
			lane: "careful",
			endpoint: "proof",
		};
		const core = {
			async workNew(input: { cwd: string }) {
				workNewCalls += 1;
				if (!originalWorktree) originalWorktree = input.cwd;
				assert.equal(input.cwd, originalWorktree);
				const packet = path.join(
					input.cwd,
					"tenet",
					"packets",
					"CP-NEW-recovery",
				);
				await mkdir(packet, { recursive: true });
				await writeFile(
					path.join(packet, "packet.yaml"),
					"id: CP-NEW\ntitle: Recovery proof\n",
				);
				if (workNewCalls === 1) {
					spawnSync("git", ["switch", "-c", branch], {
						cwd: input.cwd,
						encoding: "utf8",
					});
					throw new Error("simulated interruption after creation");
				}
				assert.equal(
					spawnSync("git", ["branch", "--show-current"], {
						cwd: input.cwd,
						encoding: "utf8",
					}).stdout.trim(),
					branch,
				);
				return {
					work,
					branch,
					events: [],
					next: null,
				};
			},
			async workNext() {
				return {
					records_revision: null,
					work,
					next_actions: [],
				};
			},
			async recordRun() {
				throw new Error("no host is launched for closed work");
			},
			async workAssign() {
				throw new Error("no host is launched for closed work");
			},
			async workResult() {
				throw new Error("no host is launched for closed work");
			},
			async workLease() {
				return {
					lease: {
						id: "lease-recovery",
						expires: new Date(Date.now() + 1_800_000).toISOString(),
					},
					work,
					events: [],
					next: null,
				};
			},
			async workRelease() {
				return { work, events: [], next: null };
			},
			async workEscalate() {
				throw new Error("unexpected escalation");
			},
		};
		const forge = {
			async headForPullRequest() {
				return branch;
			},
			async findPullRequests() {
				return [];
			},
			async createDraft() {
				return { number: 999, head: branch, base: "main" };
			},
			async ready() {},
		};
		const newWork = {
			title: "Recovery proof",
			type: "feature",
			workType: "code",
			lane: "careful" as const,
			base: "main",
		};
		const interrupted = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork,
			core,
			forge,
		});
		assert.deepEqual(interrupted.works, [
			{
				work: "--new",
				state: "refused",
				attempt: 0,
				code: "TN-INTERNAL",
			},
		]);
		const worksDirectory = path.join(repo.path, ".tenet", "runner", "works");
		const [filename] = await readdir(worksDirectory);
		assert.ok(filename);
		const reservationPath = path.join(worksDirectory, filename);
		const reservation = JSON.parse(await readFile(reservationPath, "utf8"));
		reservation.identity.pid = 99999991;
		reservation.identity.started_at = "0";
		reservation.identity.owned_processes = [];
		await writeFile(
			reservationPath,
			`${JSON.stringify(reservation, null, 2)}\n`,
		);
		reservation.host_identity = await captureProcessIdentity(
			process.pid,
			process.argv[1] ?? "node",
			repo.path,
		);
		await writeFile(
			reservationPath,
			`${JSON.stringify(reservation, null, 2)}\n`,
		);
		const blocked = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork,
			core,
			forge,
		});
		assert.deepEqual(blocked.works, [
			{
				work: "--new",
				state: "refused",
				attempt: 0,
				code: "TN-RUNNER-BUSY",
			},
		]);
		reservation.host_identity.pid = 99999990;
		reservation.host_identity.started_at = "0";
		reservation.host_identity.owned_processes = [];
		await writeFile(
			reservationPath,
			`${JSON.stringify(reservation, null, 2)}\n`,
		);

		const resumed = await start({
			cwd: repo.path,
			adapter: "command",
			allowUntested: true,
			newWork,
			core,
			forge,
		});
		assert.equal(workNewCalls, 2, JSON.stringify(resumed.works));
		assert.deepEqual(resumed.works, [
			{ work: "CP-NEW", state: "reached", attempt: 2 },
		]);
	} finally {
		await rm(remoteRoot, { recursive: true, force: true });
		await repo.cleanup();
	}
});

test("runner refuses host changes outside hash-accepted outputs", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "dirty-change");
	assert.equal(proof.refusal, "TN-RUNNER-CONFIG");
});

test("runner refuses ignored host changes outside accepted outputs", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "ignored-change");
	assert.equal(proof.refusal, "TN-RUNNER-CONFIG");
});

test("runner refuses an adapter commit outside hash-accepted outputs", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "committed-change");
	assert.equal(proof.refusal, "TN-RUNNER-CONFIG");
});

test("runner releases a lease when recording start fails", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "record-start-failure");
	assert.equal(proof.released, true);
	assert.equal(proof.restored, true);
});

test("runner preserves a durable fenced state while spawning the host", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "launch-intent");
	assert.equal(proof.records, 2);
	assert.equal(proof.hostIdentityPersisted, true);
});

test("runner replays an unrecorded start request after restart", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "record-start-recovery");
	assert.equal(proof.replayed, true);
});

test("runner keeps its original lease fence across renewal", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "renew-fence");
	assert.equal(proof.records, 2);
});

test("runner records failed adapters as terminal without reading a result", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "failed");
	assert.equal(proof.state, "failed");
	assert.equal(proof.records, 4);
	assert.deepEqual(proof.usage, {
		input_tokens: 5,
		output_tokens: 2,
		cost: {
			amount: 3,
			unit: "premium-request",
			status: "known",
			basis: "local-adapter-evidence",
		},
	});
});

test("runner records cancelled adapters as terminal without reading a result", async () => {
	const { runLocalLoop } = await import("./e2e-loop.ts");
	const proof = await runLocalLoop("command", "cancelled");
	assert.equal(proof.state, "stopped");
	assert.equal(proof.records, 2);
	assert.equal(proof.leaseSequence, 3);
	assert.deepEqual(proof.usage, {
		input_tokens: 5,
		output_tokens: 2,
		cost: { amount: null, unit: null, status: "unknown" },
	});
});

test("selection fails closed and never discovers command", async () => {
	const commandConfig = {
		...defaults(),
		adapters: {
			...defaults().adapters,
			"copilot-cli": { executable: process.execPath },
			command: { argv: [process.execPath, "-e", "0"] },
		},
	};
	await assert.rejects(selectAdapter(commandConfig, "copilot-cli", false), {
		code: "TN-ENV-ADAPTER-UNTESTED",
	});
	const chosen = await selectAdapter(commandConfig, "command", false);
	assert.equal(chosen.name, "command");
	assert.equal(chosen.tested, false);
	assert.equal(chosen.version, null);
	await assert.rejects(
		selectAdapter(commandConfig, undefined, false),
		/No installed and tested named adapter/,
	);
});

test("run records retry one request and refuse transcripts", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-record-"),
	);
	let calls = 0;
	const core = fakeCore({
		recordRun: async () => {
			calls += 1;
			return mutation();
		},
	});
	try {
		const record = startedRecord("CP-0055", "run-1", "command", {
			adapter: "command",
			tested: false,
		});
		const streams = testStreams(checkout);
		await recordOnce(core, streams, record);
		await recordOnce(core, streams, record);
		assert.equal(calls, 1);
		await assert.rejects(
			recordOnce(core, streams, {
				schema_version: 1,
				type: "run.ended",
				work: "CP-0055",
				by: "runner -> command",
				run_id: "run-2",
				seq: 1,
				data: {
					transcript: "secret.txt",
				},
			}),
			{ code: "TN-RUNNER-CONFIG" },
		);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("late result recovery retries an unrecorded request once", async () => {
	const checkout = await mkdtemp(path.join(os.tmpdir(), "tenet-runner-late-"));
	let calls = 0;
	const core = fakeCore({
		recordRun: async () => {
			calls += 1;
			if (calls === 1) throw new Error("simulated interruption");
			return mutation();
		},
	});
	const record = startedRecord("CP-0055", "late-run", "command", {});
	const streams = testStreams(checkout);
	try {
		await assert.rejects(recordOnce(core, streams, record), /interruption/);
		await assert.rejects(
			recordOnce(
				core,
				streams,
				startedRecord("CP-0055", "late-run", "command", {
					changed: true,
				}),
			),
			{ code: "TN-RUNNER-CONFIG" },
		);
		assert.equal(calls, 1);
		await recordOnce(core, streams, record);
		assert.equal(calls, 2);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("absent running host is not redispatched without explicit stop", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-reserve-"),
	);
	const old = {
		schema_version: 1,
		work: "CP-0055",
		host: os.hostname(),
		boot_id: "old-boot",
		identity: {
			host: os.hostname(),
			boot_id: "old-boot",
			pid: 99999999,
			started_at: "0",
			command: "gone",
		},
		attempt: 3,
		fence: "old-fence",
		launched_at: "2026-01-01T00:00:00Z",
		expires_at: "2026-01-01T00:00:00Z",
		branch: "tenet/CP-0055-runner",
		worktree: checkout,
		adapter: null,
		run_id: null,
		phase: "running",
		step: null,
		recovery_action: null,
		records_revision: null,
		stop_state: "none",
		lease_id: "old-fence",
		receipts: {},
	};
	try {
		await saveReservation(checkout, old);
		await assert.rejects(
			reserve(
				checkout,
				"CP-0055",
				checkout,
				old.branch,
				new Date(Date.now() + 1_800_000),
			),
			(error: { code?: string; message?: string }) => {
				assert.equal(error.code, "TN-RUNNER-BUSY");
				assert.match(error.message ?? "", /host reconciliation required/);
				return true;
			},
		);
		await saveReservation(checkout, {
			...old,
			phase: "stopped",
			stop_state: "stopped",
			lease_id: null,
		});
		const result = await reserve(
			checkout,
			"CP-0055",
			checkout,
			old.branch,
			new Date(Date.now() + 1_800_000),
		);
		assert.equal(result.reservation.attempt, 4);
		assert.equal(result.reservation.fence, null);
		assert.equal(result.previous?.phase, "stopped");
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("accepted reservation remains replaceable for publication recovery", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-accepted-reserve-"),
	);
	const accepted = {
		schema_version: 1 as const,
		work: "CP-0055",
		host: os.hostname(),
		boot_id: "old-boot",
		identity: {
			host: os.hostname(),
			boot_id: "old-boot",
			pid: 99999995,
			started_at: "0",
			command: "gone",
		},
		attempt: 2,
		fence: "accepted-fence",
		launched_at: "2026-01-01T00:00:00Z",
		expires_at: new Date(Date.now() + 1_800_000).toISOString(),
		branch: "tenet/CP-0055-runner",
		worktree: checkout,
		adapter: "command" as const,
		run_id: "accepted-run",
		phase: "accepted",
		step: "build",
		recovery_action: "accepted publication interrupted",
		records_revision: null,
		stop_state: "none" as const,
		lease_id: "accepted-fence",
		pending_acceptance: {
			actor: "command",
			result_file: ".tenet/runner/results/accepted.json",
			quick: false,
			output_paths: ["candidate.txt"],
			allowed_paths: ["candidate.txt"],
			core_paths: [],
			result_sha256: "0".repeat(64),
			before_core: {
				head: "0123456789012345678901234567890123456789",
				files: {},
				index: {},
			},
			before_result: {
				head: "0123456789012345678901234567890123456789",
				files: {},
				index: {},
			},
			terminal_state: { state: "done" as const, exit_code: 0 },
			subruns: [],
		},
		receipts: {
			commit: {
				commit: "0123456789012345678901234567890123456789",
				tree: "abcdef",
				paths: ["candidate.txt"],
			},
		},
	};
	try {
		await saveReservation(checkout, accepted);
		const result = await reserve(
			checkout,
			"CP-0055",
			checkout,
			accepted.branch,
			new Date(Date.now() + 1_800_000),
		);
		assert.equal(result.previous?.phase, "accepted");
		assert.equal(
			result.reservation.receipts.commit?.commit,
			accepted.receipts.commit.commit,
		);
		assert.equal(result.reservation.phase, "accepted");
		assert.equal(result.reservation.fence, "accepted-fence");
		assert.equal(
			result.reservation.pending_acceptance?.result_file,
			".tenet/runner/results/accepted.json",
		);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("reservation replacement permits only one simultaneous claimant", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-reserve-race-"),
	);
	try {
		await saveReservation(checkout, {
			schema_version: 1,
			work: "CP-0055",
			host: os.hostname(),
			boot_id: "old-boot",
			identity: {
				host: os.hostname(),
				boot_id: "old-boot",
				pid: 99999997,
				started_at: "0",
				command: "gone",
			},
			attempt: 3,
			fence: "old-fence",
			launched_at: "2026-01-01T00:00:00Z",
			expires_at: "2026-01-01T00:00:00Z",
			branch: "tenet/CP-0055-runner",
			worktree: checkout,
			adapter: null,
			run_id: null,
			phase: "stopped",
			step: null,
			recovery_action: null,
			records_revision: null,
			stop_state: "stopped",
			lease_id: null,
			receipts: {},
		});
		const claims = path.join(checkout, ".tenet", "runner", "state-claims");
		await mkdir(claims, { recursive: true });
		await writeFile(
			path.join(claims, "stale.json"),
			`${JSON.stringify({
				work: "CP-0055",
				identity: {
					host: os.hostname(),
					boot_id: "old-boot",
					pid: 99999994,
					started_at: "0",
					command: "gone",
				},
				claim_id: "stale",
				ticket: 1,
			})}\n`,
		);
		const results = await Promise.allSettled(
			[1, 2].map(() =>
				reserve(
					checkout,
					"CP-0055",
					checkout,
					"tenet/CP-0055-runner",
					new Date(Date.now() + 1_800_000),
				),
			),
		);
		const fulfilled = results.filter(
			(
				result,
			): result is PromiseFulfilledResult<
				Awaited<ReturnType<typeof reserve>>
			> => result.status === "fulfilled",
		);
		const rejected = results.filter(
			(result): result is PromiseRejectedResult => result.status === "rejected",
		);
		assert.equal(fulfilled.length, 1);
		assert.equal(rejected.length, 1);
		const rejection = rejected[0];
		assert.ok(rejection);
		assert.equal(
			(rejection.reason as { code?: string }).code,
			"TN-RUNNER-BUSY",
		);
		assert.equal(fulfilled[0]?.value.reservation.attempt, 4);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("log pruning preserves paths owned by active reservations", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-protected-logs-"),
	);
	const identity = await captureProcessIdentity(
		process.pid,
		process.argv[1] ?? "node",
		checkout,
	);
	const reservation = {
		schema_version: 1 as const,
		host: os.hostname(),
		boot_id: identity.boot_id,
		identity,
		attempt: 1,
		fence: null,
		launched_at: new Date().toISOString(),
		expires_at: new Date(Date.now() + 1_800_000).toISOString(),
		branch: null,
		worktree: checkout,
		adapter: null,
		run_id: null,
		phase: "reserved",
		step: null,
		recovery_action: null,
		records_revision: null,
		stop_state: "none" as const,
		lease_id: null,
		receipts: {},
	};
	const liveLog = path.join(checkout, ".tenet", "runs", "CP-LIVE", "logs");
	const staleLog = path.join(checkout, ".tenet", "runs", "CP-STALE", "logs");
	const unexpiredLog = path.join(
		checkout,
		".tenet",
		"runs",
		"CP-UNEXPIRED",
		"logs",
	);
	try {
		await saveReservation(checkout, { ...reservation, work: "CP-LIVE" });
		await saveReservation(checkout, {
			...reservation,
			work: "CP-STALE",
			boot_id: "old-boot",
			identity: {
				host: os.hostname(),
				boot_id: "old-boot",
				pid: 99999996,
				started_at: "0",
				command: "gone",
			},
			stop_state: "stopped",
		});
		await saveReservation(checkout, {
			...reservation,
			work: "CP-UNEXPIRED",
			boot_id: "old-boot",
			identity: {
				host: os.hostname(),
				boot_id: "old-boot",
				pid: 99999995,
				started_at: "0",
				command: "gone",
			},
		});
		await mkdir(liveLog, { recursive: true });
		await mkdir(staleLog, { recursive: true });
		await mkdir(unexpiredLog, { recursive: true });
		await writeFile(path.join(liveLog, "old.log"), "live\n");
		await writeFile(path.join(staleLog, "old.log"), "stale\n");
		await writeFile(path.join(unexpiredLog, "old.log"), "unexpired\n");
		const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
		await utimes(path.join(liveLog, "old.log"), old, old);
		await utimes(path.join(staleLog, "old.log"), old, old);
		await utimes(path.join(unexpiredLog, "old.log"), old, old);
		const active = await activeReservationLogPaths(checkout);
		assert.ok(active.has(path.resolve(liveLog)));
		assert.ok(active.has(path.resolve(unexpiredLog)));
		assert.equal(active.has(path.resolve(staleLog)), false);
		const { pruneLogs } = await import("../../runner/dist/worktrees.js");
		await withReservationStateLock(checkout, "CP-LIVE", async () => {
			await pruneLogs(checkout, active);
		});
		await stat(path.join(liveLog, "old.log"));
		await stat(path.join(unexpiredLog, "old.log"));
		await assert.rejects(stat(path.join(staleLog, "old.log")), /ENOENT/);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("surviving host and coordinator identities block takeover", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-host-reserve-"),
	);
	const hostIdentity = await captureProcessIdentity(
		process.pid,
		process.argv[1] ?? "node",
		checkout,
	);
	const old = {
		schema_version: 1,
		work: "CP-0055",
		host: os.hostname(),
		boot_id: "old-boot",
		identity: {
			host: os.hostname(),
			boot_id: "old-boot",
			pid: 99999998,
			started_at: "0",
			command: "gone",
		},
		host_identity: hostIdentity,
		attempt: 3,
		fence: "old-fence",
		launched_at: "2026-01-01T00:00:00Z",
		expires_at: "2026-01-01T00:00:00Z",
		branch: "tenet/CP-0055-runner",
		worktree: checkout,
		adapter: "command",
		run_id: "old-run",
		phase: "running",
		step: "build",
		recovery_action: null,
		records_revision: null,
		stop_state: "none",
		lease_id: "old-fence",
		receipts: {},
	};
	try {
		await saveReservation(checkout, old);
		await assert.rejects(
			reserve(
				checkout,
				"CP-0055",
				checkout,
				old.branch,
				new Date(Date.now() + 1_800_000),
			),
			(error: { code?: string; message?: string }) => {
				assert.equal(error.code, "TN-RUNNER-BUSY");
				assert.match(error.message ?? "", /host-live/);
				return true;
			},
		);
		await saveReservation(checkout, {
			...old,
			identity: hostIdentity,
			host_identity: null,
		});
		await assert.rejects(
			reserve(
				checkout,
				"CP-0055",
				checkout,
				old.branch,
				new Date(Date.now() + 1_800_000),
			),
			(error: { code?: string; message?: string }) => {
				assert.equal(error.code, "TN-RUNNER-BUSY");
				assert.match(error.message ?? "", /coordinator-live/);
				return true;
			},
		);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("ordinary stop does not release an uncertain launch without host identity", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-uncertain-launch-stop-"),
	);
	const reservation = {
		schema_version: 1 as const,
		work: "CP-0055",
		host: os.hostname(),
		boot_id: "old-boot",
		identity: {
			host: os.hostname(),
			boot_id: "old-boot",
			pid: 99999993,
			started_at: "0",
			command: "gone",
		},
		host_identity: null,
		attempt: 1,
		fence: null,
		launched_at: "2026-01-01T00:00:00Z",
		expires_at: "2026-01-01T00:00:00Z",
		branch: "tenet/CP-0055-runner",
		worktree: checkout,
		adapter: "command" as const,
		run_id: "uncertain-run",
		phase: "launching",
		step: "build",
		recovery_action: "host identity not captured",
		records_revision: null,
		stop_state: "uncertain" as const,
		lease_id: null,
		receipts: {},
	};
	try {
		await saveReservation(checkout, reservation);
		const stopped = await stopReservation(checkout, reservation.work);
		assert.equal(stopped.confirmed, false);
		assert.equal(stopped.stop_state, "uncertain");
		await assert.rejects(
			reserve(
				checkout,
				reservation.work,
				checkout,
				reservation.branch,
				new Date(Date.now() + 1_800_000),
			),
			{ code: "TN-RUNNER-BUSY" },
		);
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("stop cannot overwrite a launch transition behind the state lock", async () => {
	const checkout = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-locked-launch-stop-"),
	);
	const reservation = {
		schema_version: 1 as const,
		work: "CP-0055",
		host: os.hostname(),
		boot_id: "old-boot",
		identity: {
			host: os.hostname(),
			boot_id: "old-boot",
			pid: 99999992,
			started_at: "0",
			command: "gone",
		},
		host_identity: null,
		attempt: 1,
		fence: null,
		launched_at: "2026-01-01T00:00:00Z",
		expires_at: "2026-01-01T00:00:00Z",
		branch: "tenet/CP-0055-runner",
		worktree: checkout,
		adapter: "command" as const,
		run_id: "locked-run",
		phase: "launch-intent",
		step: "build",
		recovery_action: null,
		records_revision: null,
		stop_state: "none" as const,
		lease_id: null,
		receipts: {},
	};
	try {
		await saveReservation(checkout, reservation);
		await withReservationStateLock(checkout, reservation.work, async () => {
			await assert.rejects(stopReservation(checkout, reservation.work), {
				code: "TN-RUNNER-BUSY",
			});
			await saveReservation(checkout, {
				...reservation,
				phase: "launching",
				stop_state: "uncertain",
				recovery_action: "host identity not captured",
			});
		});
		const stopped = await stopReservation(checkout, reservation.work);
		assert.equal(stopped.confirmed, false);
		assert.equal(stopped.stop_state, "uncertain");
	} finally {
		await rm(checkout, { recursive: true, force: true });
	}
});

test("cancelled managed adapter retains terminal usage", async () => {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-cancelled-"),
	);
	const script = path.join(here, "fixtures", "cancellable-host", "host.mjs");
	const ready = path.join(temporary, "usage-ready");
	try {
		const adapter = commandAdapter({
			argv: [process.execPath, script, ready],
		});
		const launch = await adapter.start({
			attempt: 1,
			workdir: temporary,
			card: "card",
			skill: "skill",
			assignment_path: path.join(temporary, "assignment.json"),
			timeout_minutes: 1,
			keep_transcript: false,
			log_path: path.join(temporary, "logs", "step.log"),
		});
		await waitForPath(ready);
		await adapter.cancel(launch.run_id);
		const final = await waitForTerminal(adapter, launch.run_id);
		assert.equal(final.state, "cancelled");
		assert.equal(
			(final as { usage?: { cost?: { amount?: number } } }).usage?.cost?.amount,
			1,
		);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

test("process identity stops only the recorded live process", async () => {
	const script = path.join(here, "fixtures", "stop-tree", "survivor.mjs");
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-stop-tree-"),
	);
	const stateFile = path.join(temporary, "processes.json");
	const child = spawn(process.execPath, [script, stateFile], {
		detached: process.platform !== "win32",
		stdio: "ignore",
	});
	assert.ok(child.pid);
	const deadline = Date.now() + 5_000;
	let state: { root: number; child: number } | null = null;
	while (Date.now() < deadline) {
		try {
			state = JSON.parse(await readFile(stateFile, "utf8"));
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
	assert.ok(state);
	const identity = await captureProcessIdentity(
		state.root,
		process.execPath,
		root,
		process.platform !== "win32",
	);
	const descendant = await captureProcessIdentity(
		state.child,
		process.execPath,
		root,
	);
	assert.ok(
		identity.owned_processes?.some(
			(owned) =>
				owned.pid === state.child && owned.started_at === descendant.started_at,
		),
	);
	try {
		assert.equal(await probeProcessIdentity(identity, root), "live");
		assert.equal(await stopProcessIdentity(identity, root), true);
		assert.notEqual(await probeProcessIdentity(identity, root), "live");
		assert.notEqual(await probeProcessIdentity(descendant, root), "live");
	} finally {
		if (child.pid && (await probeProcessIdentity(identity, root)) === "live") {
			await stopProcessIdentity(identity, root);
		}
		await rm(temporary, { recursive: true, force: true });
	}
});

test("process identity keeps live descendants after its leader exits", async () => {
	const script = path.join(here, "fixtures", "stop-tree", "survivor.mjs");
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-stop-group-"),
	);
	const stateFile = path.join(temporary, "processes.json");
	const child = spawn(process.execPath, [script, stateFile, "leader-exit"], {
		detached: process.platform !== "win32",
		stdio: "ignore",
	});
	assert.ok(child.pid);
	const deadline = Date.now() + 5_000;
	let state: { root: number; child: number } | null = null;
	while (Date.now() < deadline) {
		try {
			state = JSON.parse(await readFile(stateFile, "utf8"));
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
	assert.ok(state);
	const identity = await captureProcessIdentity(
		state.root,
		process.execPath,
		root,
		true,
	);
	const descendant = await captureProcessIdentity(
		state.child,
		process.execPath,
		root,
	);
	try {
		while (Date.now() < deadline) {
			try {
				process.kill(state.root, 0);
				await new Promise((resolve) => setTimeout(resolve, 25));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ESRCH") break;
				throw error;
			}
		}
		assert.equal(await probeProcessIdentity(identity, root), "live");
		assert.equal(await stopProcessIdentity(identity, root), true);
		assert.notEqual(await probeProcessIdentity(descendant, root), "live");
	} finally {
		if ((await probeProcessIdentity(identity, root)) === "live") {
			await stopProcessIdentity(identity, root);
		}
		await rm(temporary, { recursive: true, force: true });
	}
});

test("aggregate exit follows the C section 8 precedence", () => {
	assert.equal(
		aggregateExit({
			works: [
				{ work: "a", state: "waiting-ci", attempt: 1 },
				{ work: "b", state: "refused", attempt: 1, code: "TN-USAGE-WORK" },
			],
		}),
		2,
	);
	assert.equal(
		aggregateExit({
			works: [
				{
					work: "a",
					state: "refused",
					attempt: 1,
					code: "TN-ENV-ADAPTER-MISSING",
				},
				{ work: "b", state: "refused", attempt: 1, code: "TN-RUNNER-BUSY" },
			],
		}),
		3,
	);
});

test("packed runner and core install together at the exact version", async () => {
	const temporary = await mkdtemp(path.join(os.tmpdir(), "tenet-runner-pack-"));
	try {
		const [corePack, runnerPack] = packPair(root, temporary);
		const coreFiles = corePack.files.map((item: { path: string }) => item.path);
		assert.ok(coreFiles.includes("package.json"));
		const runnerFiles = runnerPack.files.map(
			(item: { path: string }) => item.path,
		);
		assert.ok(runnerFiles.some((name: string) => name.startsWith("dist/")));
		assert.ok(runnerFiles.some((name: string) => name.startsWith("schema/")));
		assert.ok(runnerFiles.some((name: string) => name.startsWith("adapters/")));
		assert.equal(
			runnerFiles.some((name: string) => name.startsWith("src/")),
			false,
		);
		const project = path.join(temporary, "install");
		await mkdir(project);
		const coreDirectory = path.join(
			project,
			"node_modules",
			"@vedprakash-m",
			"tenet",
		);
		const runnerDirectory = path.join(
			project,
			"node_modules",
			"@vedprakash-m",
			"tenet-runner",
		);
		await mkdir(coreDirectory, { recursive: true });
		await mkdir(runnerDirectory, { recursive: true });
		extractTarball(path.join(temporary, corePack.filename), coreDirectory);
		extractTarball(path.join(temporary, runnerPack.filename), runnerDirectory);
		const installedCore = JSON.parse(
			await readFile(path.join(coreDirectory, "package.json"), "utf8"),
		);
		const installedRunner = JSON.parse(
			await readFile(path.join(runnerDirectory, "package.json"), "utf8"),
		);
		assert.equal(installedRunner.version, installedCore.version);
		assert.deepEqual(installedRunner.dependencies, {
			"@vedprakash-m/tenet": installedCore.version,
		});
		const version = spawnSync(
			process.execPath,
			[path.join(runnerDirectory, "dist", "cli.js"), "--version"],
			{ cwd: project, encoding: "utf8" },
		);
		assert.equal(version.status, 0, version.stdout + version.stderr);
		assert.equal(version.stdout.trim(), installedCore.version);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

async function waitForTerminal(
	adapter: { status: (runId: string) => Promise<{ state: string }> },
	runId: string,
) {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const status = await adapter.status(runId);
		if (status.state !== "running") return status;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("adapter did not finish");
}

async function waitForPath(filename: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		try {
			await stat(filename);
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
	throw new Error(`path did not appear: ${filename}`);
}

function packPair(cwd: string, destination: string) {
	const result = spawnSync(
		npm,
		[
			"pack",
			"--workspaces",
			"--include-workspace-root",
			"--json",
			"--ignore-scripts",
			"--pack-destination",
			destination,
		],
		{ cwd, encoding: "utf8", shell: process.platform === "win32" },
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	const rows = JSON.parse(result.stdout);
	assert.equal(rows.length, 2);
	return [
		rows.find((row: { name: string }) => row.name === "@vedprakash-m/tenet"),
		rows.find(
			(row: { name: string }) => row.name === "@vedprakash-m/tenet-runner",
		),
	];
}

function extractTarball(filename: string, destination: string): void {
	const result = spawnSync(
		"tar",
		["-xzf", filename, "--strip-components=1", "-C", destination],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
}

function fakeCore(overrides: Record<string, (...args: unknown[]) => unknown>) {
	const denied = async () => {
		throw new Error("unexpected fake call");
	};
	return {
		workNew: denied,
		workNext: denied,
		recordRun: denied,
		workAssign: denied,
		workResult: denied,
		workLease: denied,
		workRelease: denied,
		workEscalate: denied,
		...overrides,
	};
}

function mutation() {
	return {
		work: {
			alias: "CP-0055",
			id: "01",
			station: "build",
			status: "active",
			lane: "careful",
			endpoint: null,
		},
		events: [],
		next: null,
	};
}

function testStreams(cwd: string) {
	return {
		cwd,
		stdin: process.stdin,
		stdout: process.stdout,
		now: () => new Date("2026-12-11T23:00:00Z"),
	};
}
