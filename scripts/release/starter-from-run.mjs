import { spawnSync } from "node:child_process";
import { access, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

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
	return command("gh", ["api", `repos/${repository}/actions/runs/${runId}`, "--jq", ".head_sha"], process.cwd()).toString("utf8").trim();
}

export async function starterFromRun({ runId, repository, cwd = process.cwd(), destination }, { github: lookup = github } = {}) {
	if (!/^\d+$/.test(runId)) throw new Error("Release run ID must contain only digits");
	if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error("GitHub repository must be owner/repo");
	const commit = (await lookup(runId, repository)).trim();
	if (!/^[0-9a-f]{40}$/i.test(commit)) throw new Error("Release run did not provide a valid commit SHA");
	await mkdir(destination, { recursive: true });
	if ((await readdir(destination)).length) throw new Error("Starter destination must be empty");
	command("git", ["fetch", "--no-tags", "origin", commit], cwd);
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
			options: { "run-id": { type: "string" }, destination: { type: "string" }, help: { type: "boolean" } },
		});
		if (values.help) {
			console.log("Usage: node scripts/release/starter-from-run.mjs --run-id <release workflow run> --destination <empty directory>");
		} else {
			if (!values["run-id"] || !values.destination) throw new Error("Supply --run-id and --destination");
			const repository = process.env.GITHUB_REPOSITORY ?? "";
			const result = await starterFromRun({ runId: values["run-id"], repository, destination: path.resolve(values.destination) });
			console.log(JSON.stringify(result));
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
