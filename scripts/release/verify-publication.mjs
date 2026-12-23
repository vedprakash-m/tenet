import { readFile } from "node:fs/promises";
import path from "node:path";
import {
	assertStarter,
	extractPackage,
	fail,
	kitDigest,
	publicationPlan,
	publicationWait,
	readPair,
	readSchemas,
	registryState,
	verifyPublishedSchemas,
} from "./pair.mjs";

function argumentsFrom(arguments_) {
	const options = {};
	for (let index = 0; index < arguments_.length; index += 1) {
		const argument = arguments_[index];
		if (argument === "--directory") options.directory = arguments_[++index];
		else if (argument === "--starter") options.starter = arguments_[++index];
		else if (argument === "--schemas") options.schemas = true;
		else fail(`Unknown argument: ${argument}`);
	}
	if (!options.directory) fail("Missing --directory <pair-directory>");
	return options;
}

const options = argumentsFrom(process.argv.slice(2));
const directory = path.resolve(options.directory);
const pair = await readPair(directory);
const state = await registryState(pair, fetch, {
	...publicationWait,
	log: ({ attempt, elapsed, status }) => console.error(`Registry publication try ${attempt} (${Math.floor(elapsed / 1_000)}s): ${status}.`),
});
const plan = publicationPlan(pair, state);
if (plan.status !== "ready") {
	fail(
		`Registry publication is ${plan.status}: ${JSON.stringify({ actions: plan.actions, errors: plan.errors })}`,
	);
}
if (options.starter) {
	const lock = JSON.parse(
		await readFile(path.resolve(options.starter), "utf8"),
	);
	const coreRoot = await extractPackage(directory, pair.core);
	const packedKitSha256 = await kitDigest(path.join(coreRoot, "kit"));
	if (packedKitSha256 !== pair.core.kit_sha256) {
		fail(
			`core: packed kit_sha256 ${packedKitSha256} differs from pair record ${pair.core.kit_sha256}`,
		);
	}
	assertStarter(pair, lock);
}
if (options.schemas) {
	const coreRoot = await extractPackage(directory, pair.core);
	const schemas = await readSchemas(coreRoot);
	const problems = await verifyPublishedSchemas(schemas);
	if (problems.length > 0) {
		fail(`Published schemas do not resolve:\n- ${problems.join("\n- ")}`);
	}
}
console.log(
	`Verified registry digests for ${pair.core.name} and ${pair.runner.name} at ${pair.core.version}.`,
);
