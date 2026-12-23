import { spawnSync } from "node:child_process";
import { access, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readPair } from "./pair.mjs";

function command(program, args, cwd, input) {
	const result = spawnSync(program, args, {
		cwd,
		...(input === undefined ? {} : { input }),
		windowsHide: true,
		timeout: 120_000,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`${program} ${args.join(" ")} failed: ${result.stderr?.toString("utf8").trim() ?? ""}`);
	}
	return result.stdout;
}

async function github(runId, repository) {
	return JSON.parse(command("gh", ["api", `repos/${repository}/actions/runs/${runId}`], process.cwd()).toString("utf8"));
}

function validateRun(run, repository, version) {
	if (!run || typeof run !== "object") throw new Error("Release run did not provide workflow metadata");
	if (run.path !== ".github/workflows/release.yml") throw new Error(`Release run workflow is ${run.path ?? "missing"}, expected .github/workflows/release.yml`);
	if (run.repository?.full_name?.toLowerCase() !== repository.toLowerCase()) {
		throw new Error(`Release run repository is ${run.repository?.full_name ?? "missing"}, expected ${repository}`);
	}
	if (run.event !== "push") throw new Error(`Release run event is ${run.event ?? "missing"}, expected push`);
	if (run.conclusion !== "success") throw new Error(`Release run conclusion is ${run.conclusion ?? "missing"}, expected success`);
	const ref = typeof run.ref === "string" && run.ref ? run.ref : run.head_branch;
	const expected = `v${version}`;
	if (typeof ref !== "string" || ref.startsWith("refs/") && !ref.startsWith("refs/tags/") ||
		(ref.startsWith("refs/tags/") ? ref.slice("refs/tags/".length) : ref) !== expected) {
		throw new Error(`Release run ref is ${ref ?? "missing"}, expected tag ${expected}`);
	}
	const commit = typeof run.head_sha === "string" ? run.head_sha.toLowerCase() : "";
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Release run did not provide a valid commit SHA");
	return { commit, tag: expected };
}

function tagCommit(cwd, tag) {
	const ref = `refs/tags/${tag}`;
	const output = command("git", ["ls-remote", "origin", ref, `${ref}^{}`], cwd).toString("utf8");
	const rows = output.split(/\r?\n/).map((line) => line.split("\t")).filter((row) => row.length === 2);
	const peeled = rows.find((row) => row[1] === `${ref}^{}`);
	const exact = rows.find((row) => row[1] === ref);
	return peeled?.[0] ?? exact?.[0] ?? null;
}

function inMain(cwd, commit) {
	const shallow = command("git", ["rev-parse", "--is-shallow-repository"], cwd).toString("utf8").trim() === "true";
	command("git", ["fetch", ...(shallow ? ["--unshallow"] : []), "--no-tags", "origin", "main"], cwd);
	command("git", ["fetch", "--no-tags", "origin", commit], cwd);
	const result = spawnSync("git", ["merge-base", "--is-ancestor", commit, "refs/remotes/origin/main"], {
		cwd, windowsHide: true, timeout: 120_000,
	});
	if (result.error) throw result.error;
	if (result.status !== 0 && result.status !== 1) {
		throw new Error(`git merge-base failed: ${result.stderr?.toString("utf8").trim() ?? ""}`);
	}
	return result.status === 0;
}

export async function starterFromRun({ runId, repository, cwd = process.cwd(), destination, directory }, { github: lookup = github } = {}) {
	if (!/^\d+$/.test(runId)) throw new Error("Release run ID must contain only digits");
	if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error("GitHub repository must be owner/repo");
	const run = await lookup(runId, repository);
	const pair = await readPair(directory);
	const { commit, tag } = validateRun(run, repository, pair.core.version);
	if (tagCommit(cwd, tag)?.toLowerCase() !== commit) {
		throw new Error(`Release tag ${tag} does not point to run commit ${commit}`);
	}
	if (!inMain(cwd, commit)) throw new Error(`Release commit ${commit} is not in origin/main history`);
	await mkdir(destination, { recursive: true });
	if ((await readdir(destination)).length) throw new Error("Starter destination must be empty");
	const archive = command("git", ["-c", "core.autocrlf=false", "archive", "--format=tar", commit, "examples/starter"], cwd);
	command("tar", ["-x", "-C", destination, "--strip-components=2"], cwd, archive);
	const starter = path.join(destination, "tenet.lock");
	const manifest = path.join(destination, ".tenet", "manifest.json");
	for (const filename of [starter, manifest]) {
		await access(filename).catch((error) => {
			throw new Error(`Release commit ${commit} does not contain ${path.relative(destination, filename)}: ${error.message}`);
		});
	}
	return { commit, starter };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const { values } = parseArgs({
			options: { "run-id": { type: "string" }, directory: { type: "string" }, destination: { type: "string" }, help: { type: "boolean" } },
		});
		if (values.help) {
			console.log("Usage: node scripts/release/starter-from-run.mjs --run-id <release workflow run> --directory <tested artifact> --destination <empty directory>");
		} else {
			if (!values["run-id"] || !values.directory || !values.destination) throw new Error("Supply --run-id, --directory and --destination");
			const repository = process.env.GITHUB_REPOSITORY ?? "";
			const result = await starterFromRun({
				runId: values["run-id"], repository, directory: path.resolve(values.directory), destination: path.resolve(values.destination),
			});
			console.log(JSON.stringify(result));
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
