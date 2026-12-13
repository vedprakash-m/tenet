import { execFileSync } from "node:child_process";
import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	assertPair,
	extractPackage,
	fail,
	kitDigest,
	npmCli,
	readPair,
	readSchemas,
	run,
	schemaIdProblems,
	verifyTarballs,
} from "./pair.mjs";

function argumentsFrom(arguments_) {
	const options = {};
	for (let index = 0; index < arguments_.length; index += 1) {
		const argument = arguments_[index];
		if (argument === "--directory") options.directory = arguments_[++index];
		else if (argument === "--keep-temporary") options.keep = true;
		else if (argument === "--help") {
			console.log(
				"Usage: prove-pair --directory <pair-directory> [--keep-temporary]",
			);
			process.exit(0);
		} else fail(`Unknown argument: ${argument}`);
	}
	if (!options.directory) fail("Missing --directory <pair-directory>");
	return options;
}

async function proveInstalledCli(consumer, record, installedRoot) {
	const manifest = JSON.parse(
		await readFile(path.join(installedRoot, "package.json"), "utf8"),
	);
	if (manifest.version !== record.version) {
		fail(`${record.role}: installed version ${manifest.version} is unexpected`);
	}
	const entry = Object.values(manifest.bin ?? {})[0];
	if (!entry) fail(`${record.role}: package has no executable`);
	const output = execFileSync(
		process.execPath,
		[path.join(installedRoot, entry), "--version"],
		{
			cwd: consumer,
			encoding: "utf8",
			windowsHide: true,
			timeout: 30_000,
		},
	).trim();
	if (output !== record.version) {
		fail(`${record.role}: executable reported ${output}`);
	}
}

const options = argumentsFrom(process.argv.slice(2));
const directory = path.resolve(options.directory);
const pair = await readPair(directory);
assertPair(pair);
await verifyTarballs(directory, pair);
const scratch = await mkdtemp(path.join(os.tmpdir(), "tenet-release-pair-"));
let completed = false;
try {
	const coreRoot = await extractPackage(directory, pair.core);
	const runnerRoot = await extractPackage(directory, pair.runner);
	for (const [record, root] of [
		[pair.core, coreRoot],
		[pair.runner, runnerRoot],
	]) {
		const license = await readFile(path.join(root, "LICENSE"), "utf8");
		if (!license.includes("Apache License")) {
			fail(`${record.role}: packed LICENSE is not Apache-2.0`);
		}
	}
	const packedKitSha256 = await kitDigest(path.join(coreRoot, "kit"));
	if (packedKitSha256 !== pair.core.kit_sha256) {
		fail(
			`core: packed kit_sha256 ${packedKitSha256} differs from pair record ${pair.core.kit_sha256}`,
		);
	}
	const schemas = await readSchemas(coreRoot);
	const schemaProblems = schemaIdProblems(schemas);
	if (schemaProblems.length > 0) {
		fail(`Packed schema IDs are invalid:\n- ${schemaProblems.join("\n- ")}`);
	}

	const consumer = path.join(scratch, "consumer");
	await access(path.join(directory, pair.core.filename));
	await access(path.join(directory, pair.runner.filename));
	await mkdir(consumer);
	await writeFile(
		path.join(consumer, "package.json"),
		`${JSON.stringify({ name: "tenet-release-consumer", private: true }, null, 2)}\n`,
	);
	run(
		process.execPath,
		[
			npmCli(),
			"install",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
			"--prefer-offline",
			path.join(directory, pair.core.filename),
			path.join(directory, pair.runner.filename),
		],
		{ cwd: consumer },
	);
	await proveInstalledCli(
		consumer,
		pair.core,
		path.join(consumer, "node_modules", "@vedprakash-m", "tenet"),
	);
	await proveInstalledCli(
		consumer,
		pair.runner,
		path.join(consumer, "node_modules", "@vedprakash-m", "tenet-runner"),
	);
	completed = true;
	console.log(
		`Proved ${pair.core.filename} and ${pair.runner.filename} as an exact ${pair.core.version} pair with ${schemas.length} stable schema IDs.`,
	);
} finally {
	if (!completed || options.keep)
		console.log(`Release proof data retained at ${scratch}`);
	else {
		await rm(scratch, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 100,
		});
	}
}
