import { mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	assertPair,
	assertStarter,
	fail,
	packWorkspace,
	writePair,
} from "./pair.mjs";

const projectRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../..",
);

function argumentsFrom(arguments_) {
	const options = {
		core: projectRoot,
		runner: path.join(projectRoot, "runner"),
	};
	for (let index = 0; index < arguments_.length; index += 1) {
		const argument = arguments_[index];
		const value = arguments_[++index];
		if (argument === "--core") options.core = value;
		else if (argument === "--runner") options.runner = value;
		else if (argument === "--destination") options.destination = value;
		else if (argument === "--starter") options.starter = value;
		else if (argument === "--help") {
			console.log(
				"Usage: pack-pair --destination <directory> [--core <directory>] [--runner <directory>] [--starter <lock>]",
			);
			process.exit(0);
		} else fail(`Unknown argument: ${argument}`);
	}
	if (!options.destination) fail("Missing --destination <directory>");
	return options;
}

const options = argumentsFrom(process.argv.slice(2));
const destinationPath = path.resolve(options.destination);
await mkdir(destinationPath, { recursive: true });
const destination = await realpath(destinationPath);
const core = await packWorkspace("core", options.core, destination);
const runner = await packWorkspace("runner", options.runner, destination);
const pair = await writePair(destination, core, runner);
assertPair(pair);
if (options.starter) {
	const lock = JSON.parse(
		await readFile(path.resolve(options.starter), "utf8"),
	);
	assertStarter(pair, lock);
}
console.log(
	`Packed ${pair.core.name}@${pair.core.version} and ${pair.runner.name}@${pair.runner.version} once into ${destination}`,
);
