import path from "node:path";
import {
	fail,
	npmCli,
	publicationPlan,
	readPair,
	registryState,
	run,
} from "./pair.mjs";

function argumentsFrom(arguments_) {
	const options = { tag: "next" };
	for (let index = 0; index < arguments_.length; index += 1) {
		const argument = arguments_[index];
		const value = arguments_[++index];
		if (argument === "--directory") options.directory = value;
		else if (argument === "--role") options.role = value;
		else if (argument === "--tag") options.tag = value;
		else fail(`Unknown argument: ${argument}`);
	}
	if (!options.directory || !["core", "runner"].includes(options.role)) {
		fail("Usage: publish-if-needed --directory <pair> --role <core|runner>");
	}
	return options;
}

const options = argumentsFrom(process.argv.slice(2));
const directory = path.resolve(options.directory);
const pair = await readPair(directory);
const plan = publicationPlan(pair, await registryState(pair));
if (plan.errors.length > 0) {
	fail(`Cannot reconcile publication: ${plan.errors.join("; ")}`);
}
const action = plan.actions.find(({ role }) => role === options.role);
if (action.action === "reuse") {
	console.log(
		`Reuse published ${pair[options.role].name}@${pair[options.role].version}`,
	);
	process.exit(0);
}
run(
	process.execPath,
	[
		npmCli(),
		"publish",
		path.join(directory, pair[options.role].filename),
		"--provenance",
		"--access",
		"public",
		"--tag",
		options.tag,
	],
	{ cwd: directory },
);
console.log(
	`Published missing ${pair[options.role].name}@${pair[options.role].version}`,
);
