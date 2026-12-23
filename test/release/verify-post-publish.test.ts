import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { expectedTarballIntegrity, kitDigest, writePair } from "../../scripts/release/pair.mjs";
import { verifyPostPublish } from "../../scripts/release/verify-post-publish.mjs";

const digest = (bytes: Buffer | string, kind = "sha256") => createHash(kind).update(bytes).digest("hex");

async function fixture(t: TestContext) {
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-post-publish-test-"));
	t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
	const directory = path.join(root, "artifact");
	const starter = path.join(root, "tenet.lock");
	const manifest = path.join(root, ".tenet", "manifest.json");
	const pair = JSON.parse(await readFile(new URL("./matching-pair/pair.json", import.meta.url), "utf8"));
	const pkg = path.join(root, "package");
	await mkdir(path.join(pkg, "kit"), { recursive: true });
	await mkdir(directory);
	await mkdir(path.dirname(manifest));
	await writeFile(path.join(pkg, "package.json"), "{}\n");
	await writeFile(path.join(pkg, "kit", "TENET.md"), "Test kit\n");
	pair.core.kit_sha256 = await kitDigest(path.join(pkg, "kit"));
	for (const rec of [pair.core, pair.runner]) {
		const archive = path.join(directory, rec.filename);
		execFileSync("tar", ["-czf", archive, "-C", root, "package"]);
		const bytes = await readFile(archive);
		rec.integrity = expectedTarballIntegrity(bytes);
		rec.sha256 = digest(bytes);
		rec.shasum = digest(bytes, "sha1");
	}
	await writePair(directory, pair.core, pair.runner);
	const lock = { package: pair.core.name, version: pair.core.version, integrity: pair.core.integrity, kit_sha256: pair.core.kit_sha256 };
	async function writeLock(value: object) {
		const bytes = JSON.stringify(value) + "\n";
		await writeFile(starter, bytes);
		await writeFile(manifest, JSON.stringify({ created: [{ path: "tenet.lock", sha256: digest(bytes) }] }));
	}
	await writeLock(lock);
	const state = Object.fromEntries([pair.core, pair.runner].map((rec) => [rec.name, {
		version: rec.version,
		dist: { integrity: rec.integrity, shasum: rec.shasum, attestations: {
			url: "https://registry.npmjs.org/-/npm/v1/attestations/package",
			provenance: { predicateType: "https://slsa.dev/provenance/v1" },
		} },
		tenet_provenance: { verified: true, problems: [] },
	}]));
	const tags = Object.fromEntries([pair.core, pair.runner].map((rec) => [rec.name, rec.version]));
	const verify = () => verifyPostPublish({ directory, starter }, {
		readRegistry: async () => state,
		fetcher: async (url: string) => Response.json({ latest: tags[decodeURIComponent(url.split("/").at(-2) ?? "")] }),
	});
	return { directory, pair, tags, state, verify, lock, writeLock, manifest };
}

test("post-publish check binds both tested archives, provenance, dist-tags, and starter", async (t) => {
	const f = await fixture(t);
	const result = await f.verify();
	assert.deepEqual(result.packages.map((rec) => [rec.name, rec.provenance, rec.latest]),
		[f.pair.core, f.pair.runner].map((rec) => [rec.name, "verified", rec.version]));
	assert.equal(result.kit_sha256, f.lock.kit_sha256);
});

test("post-publish check refuses an altered archive and mismatched SHA256SUMS", async (t) => {
	const f = await fixture(t);
	const sums = path.join(f.directory, "SHA256SUMS");
	const original = await readFile(sums);
	await writeFile(sums, "wrong\n");
	await assert.rejects(f.verify(), /SHA256SUMS/);
	await writeFile(sums, original);
	await writeFile(path.join(f.directory, f.pair.runner.filename), "wrong");
	await assert.rejects(f.verify(), /runner: tarball integrity/);
});

test("post-publish check requires independently verified provenance and latest for both packages", async (t) => {
	const f = await fixture(t);
	const runner = f.state[f.pair.runner.name];
	runner.tenet_provenance.verified = false;
	await assert.rejects(f.verify(), /Registry publication is blocked/);
	runner.tenet_provenance.verified = true;
	const original = runner.dist.shasum;
	runner.dist.shasum = "wrong";
	await assert.rejects(f.verify(), /npm shasum differs/);
	runner.dist.shasum = original;
	f.tags[f.pair.runner.name] = "0.0.1";
	await assert.rejects(f.verify(), /latest is 0.0.1/);
});

test("post-publish check rejects a provisional starter and a stale lock hash", async (t) => {
	const f = await fixture(t);
	await f.writeLock({ ...f.lock, "x-integrity-source": "local" });
	await assert.rejects(f.verify(), /integrity is provisional/);
	await f.writeLock(f.lock);
	await writeFile(f.manifest, JSON.stringify({ created: [{ path: "tenet.lock", sha256: "wrong" }] }));
	await assert.rejects(f.verify(), /Starter manifest/);
});

test("[AB-1] manual workflow validates the release run ID before downloading and verifying the artifact", async () => {
	const workflow = parse(await readFile(new URL("../../.github/workflows/verify-published.yml", import.meta.url), "utf8"));
	assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
	assert.deepEqual(workflow.permissions, { contents: "read", actions: "read" });
	const { env, steps } = workflow.jobs.verify;
	assert.equal(env.RELEASE_RUN_ID, "${{ inputs.release_run_id }}");
	assert.ok(steps[0].run.includes('[[ ! "$RELEASE_RUN_ID" =~ ^[0-9]+$ ]]'));
	assert.ok(steps[0].run.includes("exit 1"));
	for (const step of steps) {
		if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/);
		if (step.run) assert.ok(!step.run.includes("${{"));
	}
	const artifact = steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/download-artifact@"));
	assert.equal(artifact.with["run-id"], "${{ env.RELEASE_RUN_ID }}");
	assert.equal(artifact.with.name, "tenet-release-package");
	assert.match(steps.at(-1).run, /starter-from-run\.mjs --run-id "\$RELEASE_RUN_ID" --directory "\$RUNNER_TEMP\/tenet-package" --destination "\$RUNNER_TEMP\/tenet-starter"/);
	assert.match(steps.at(-1).run, /verify-post-publish\.mjs --directory "\$RUNNER_TEMP\/tenet-package" --starter "\$RUNNER_TEMP\/tenet-starter\/tenet\.lock"/);
	assert.match(steps.at(-1).run, /verify-publication\.mjs --directory .* --schemas/);
	assert.doesNotMatch(steps.at(-1).run, /--starter examples\/starter/);
	assert.equal(steps.at(-1).env.GH_TOKEN, "${{ github.token }}");
});

async function historicalStarter(t: TestContext, unmerged = false, annotated = false) {
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-release-starter-"));
	t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
	const origin = path.join(root, "origin.git");
	const writer = path.join(root, "writer");
	const checkout = path.join(root, "checkout");
	const destination = path.join(root, "starter");
	const artifact = path.join(root, "artifact");
	const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	await mkdir(writer);
	await mkdir(artifact);
	await writeFile(path.join(artifact, "pair.json"), await readFile(new URL("./matching-pair/pair.json", import.meta.url)));
	git(root, ["init", "--bare", origin]);
	git(root, [`--git-dir=${origin}`, "symbolic-ref", "HEAD", "refs/heads/main"]);
	git(writer, ["init", "--initial-branch=main"]);
	git(writer, ["config", "user.name", "Tenet Test"]);
	git(writer, ["config", "user.email", "tenet@example.invalid"]);
	git(writer, ["config", "core.autocrlf", "false"]);
	await mkdir(path.join(writer, "examples/starter/.tenet"), { recursive: true });
	await writeFile(path.join(writer, "examples/starter/tenet.lock"), "historical lock\n");
	await writeFile(path.join(writer, "examples/starter/.tenet/manifest.json"), "historical manifest\n");
	git(writer, ["add", "."]);
	git(writer, ["commit", "-qm", "release"]);
	let release = git(writer, ["rev-parse", "HEAD"]);
	if (unmerged) {
		git(writer, ["switch", "-c", "unmerged"]);
		await writeFile(path.join(writer, "unmerged.md"), "unmerged\n");
		git(writer, ["add", "."]);
		git(writer, ["commit", "-qm", "unmerged"]);
		release = git(writer, ["rev-parse", "HEAD"]);
		git(writer, ["switch", "main"]);
	}
	await writeFile(path.join(writer, "examples/starter/tenet.lock"), "main lock\n");
	await writeFile(path.join(writer, "examples/starter/.tenet/manifest.json"), "main manifest\n");
	git(writer, ["add", "."]);
	git(writer, ["commit", "-qm", "later starter"]);
	git(writer, annotated ? ["tag", "-a", "v0.2.0", release, "-m", "release"] : ["tag", "v0.2.0", release]);
	git(writer, ["remote", "add", "origin", origin]);
	git(writer, ["push", "origin", "main"]);
	git(writer, ["push", "origin", "refs/tags/v0.2.0"]);
	if (unmerged) git(writer, ["push", "origin", "unmerged"]);
	git(root, ["clone", "--depth", "1", pathToFileURL(origin).href, checkout]);
	const run = (overrides = {}) => ({
		path: ".github/workflows/release.yml", event: "push", conclusion: "success", status: "completed",
		head_branch: "v0.2.0", head_sha: release, repository: { full_name: "owner/repo" },
		...overrides,
		trim() { return this.head_sha; },
	});
	return { root, checkout, destination, artifact, release, run };
}

test("[AB-1] post-publish starter comes from the release run commit, not the current main checkout", async (t) => {
	const { starterFromRun } = await import("../../scripts/release/starter-from-run.mjs");
	const { checkout, destination, artifact, run } = await historicalStarter(t);
	const calls: string[][] = [];
	await starterFromRun({ runId: "123", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
		github: async (runId: string, repository: string) => {
			calls.push([runId, repository]);
			return run();
		},
	});
	assert.deepEqual(calls, [["123", "owner/repo"]]);
	assert.equal(await readFile(path.join(destination, "tenet.lock"), "utf8"), "historical lock\n");
	assert.equal(await readFile(path.join(destination, ".tenet/manifest.json"), "utf8"), "historical manifest\n");
	await assert.rejects(starterFromRun({ runId: "bad", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
		github: async () => run(),
	}), /run ID/);
	await assert.rejects(starterFromRun({ runId: "123", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
		github: async () => run({ head_sha: "main" }),
	}), /commit SHA/);
});

test("[AB-2] post-publish starter refuses each invalid release run attribute", async (t) => {
	const { starterFromRun } = await import("../../scripts/release/starter-from-run.mjs");
	const { root, checkout, artifact, run } = await historicalStarter(t);
	const cases = [
		["workflow", { path: ".github/workflows/other.yml" }, /workflow.*release\.yml/i],
		["repository", { repository: { full_name: "another/repo" } }, /repository.*owner\/repo/i],
		["event", { event: "workflow_dispatch" }, /event.*push/i],
		["conclusion", { conclusion: "failure" }, /conclusion.*success/i],
		["ref", { head_branch: "v0.2.1" }, /ref.*v0\.2\.0/i],
		["branch-ref", { ref: "refs/heads/v0.2.0" }, /ref.*v0\.2\.0/i],
	] as const;
	for (const [name, overrides, expected] of cases) {
		await t.test(name, async () => {
			const destination = path.join(root, name);
			await assert.rejects(starterFromRun({ runId: "123", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
				github: async () => run(overrides),
			}), expected);
		});
	}
});

test("[AB-3] post-publish starter refuses a moved release tag", async (t) => {
	const { starterFromRun } = await import("../../scripts/release/starter-from-run.mjs");
	const { root, checkout, artifact, run } = await historicalStarter(t);
	const current = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim();
	const destination = path.join(root, "moved-tag");
	await assert.rejects(starterFromRun({ runId: "123", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
		github: async () => run({ head_sha: current }),
	}), /tag.*v0\.2\.0.*commit/i);
});

test("[AB-3] post-publish starter accepts an annotated tag that points to the release commit", async (t) => {
	const { starterFromRun } = await import("../../scripts/release/starter-from-run.mjs");
	const { checkout, destination, artifact, run, release } = await historicalStarter(t, false, true);
	const result = await starterFromRun({ runId: "123", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
		github: async () => run({ ref: "refs/tags/v0.2.0" }),
	});
	assert.equal(result.commit, release);
});

test("[AB-4] post-publish starter refuses a release commit outside origin main history", async (t) => {
	const { starterFromRun } = await import("../../scripts/release/starter-from-run.mjs");
	const { root, checkout, artifact, run } = await historicalStarter(t, true);
	const destination = path.join(root, "unmerged");
	await assert.rejects(starterFromRun({ runId: "123", repository: "owner/repo", cwd: checkout, destination, directory: artifact }, {
		github: async () => run(),
	}), /commit.*origin\/main/i);
});
