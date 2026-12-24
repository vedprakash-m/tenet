/**
 * The protected-write hook that `tenet build --target claude-code` installs. It is one
 * self-contained Node program: no package, no network, started by the host on each file write.
 */

export const guardProgramPath = ".claude/hooks/tenet-protect.mjs";
export const guardPatternsPath = ".claude/hooks/tenet-protected.json";
export const guardedTools = ["Edit", "MultiEdit", "NotebookEdit", "Write"] as const;

/**
 * The regular expression for one protected pattern. Its source text is copied into the hook, so
 * it must not use anything outside itself.
 */
export function globSource(pattern: string): string {
	let out = "";
	let braces = 0;
	for (let index = 0; index < pattern.length; index += 1) {
		const character = pattern[index] as string;
		const wholeSegment =
			character === "*" &&
			pattern[index + 1] === "*" &&
			(index === 0 || pattern[index - 1] === "/") &&
			(index + 2 === pattern.length || pattern[index + 2] === "/");
		if (wholeSegment) {
			if (index + 2 < pattern.length) {
				out += "(?:[^/]*/)*";
				index += 2;
			} else {
				out = out.endsWith("/") ? `${out.slice(0, -1)}(?:/.*)?` : `${out}.*`;
				index += 1;
			}
		} else if (character === "*") out += "[^/]*";
		else if (character === "?") out += "[^/]";
		else if (character === "[" && pattern.indexOf("]", index + 2) > 0) {
			const end = pattern.indexOf("]", index + 2);
			out += `[${pattern.slice(index + 1, end).replace(/^!/, "^")}]`;
			index = end;
		} else if (character === "{") {
			braces += 1;
			out += "(?:";
		} else if (character === "}" && braces > 0) {
			braces -= 1;
			out += ")";
		} else if (character === "," && braces > 0) out += "|";
		else out += character.replace(/[.+^$()|[\]{}\\]/, "\\$&");
	}
	return `^${out}$`;
}

export function guardProgram(): string {
	return `#!/usr/bin/env node
// Written by \`tenet build --target claude-code\`. Refuses file-tool writes to protected paths.
// It sees the host's file tools only: not shell commands, and not MCP tools.
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

${globSource.toString()}

function refuse(reason) {
	process.stderr.write("Tenet: " + reason + "\\n");
	process.exit(2);
}

// The real location of a path that may not exist yet.
function real(target) {
	try {
		return realpathSync.native(target);
	} catch (error) {
		const parent = path.dirname(target);
		if (parent === target) return target;
		if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		return path.join(real(parent), path.basename(target));
	}
}

// A Git pointer file is one short line; anything else is not one.
function pointer(file) {
	const stats = statSync(file);
	if (!stats.isFile() || stats.size > 4096) throw new Error(file + " is not a Git pointer");
	return readFileSync(file, "utf8").trim();
}

// Where a .git marker leads: its own Git directory, and the one shared by every checkout of the
// repository. "common" is null when that cannot be told.
function repository(marker, stats) {
	if (stats.isDirectory()) return { directory: real(marker), common: real(marker) };
	let directory = null;
	try {
		const found = /^gitdir: (.+)$/m.exec(pointer(marker));
		if (!found) return { directory, common: null };
		directory = real(path.resolve(path.dirname(marker), found[1].trim()));
		let common = directory;
		try {
			common = real(path.resolve(directory, pointer(path.join(directory, "commondir"))));
		} catch (error) {
			// A worktree names its common directory; a submodule or separate Git directory is its own.
			if (error.code !== "ENOENT" || path.basename(path.dirname(directory)) === "worktrees") throw error;
		}
		statSync(path.join(common, "HEAD"));
		return { directory, common };
	} catch {
		return { directory, common: null };
	}
}

function marked(folder) {
	try {
		return statSync(path.join(folder, ".git"));
	} catch (error) {
		if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		return null;
	}
}

// The checkout of this project that holds the path, if any. "unknown" when Git cannot say.
function worktree(target) {
	const stats = marked(root);
	if (!stats) return {};
	const mine = repository(path.join(real(root), ".git"), stats).common;
	for (let at = path.dirname(target); at !== path.dirname(at); at = path.dirname(at)) {
		const found = marked(at);
		if (!found) continue;
		const theirs = repository(path.join(at, ".git"), found);
		if (mine && (theirs.common === mine || theirs.directory?.startsWith(mine + path.sep))) return { tree: at };
		return { unknown: !mine || !theirs.common };
	}
	// A broken root must not let a sibling through just because no marker was found above it.
	return { unknown: !mine };
}

// Every name the path could have, one for each folder above it.
function everyName(target) {
	const names = [];
	for (let at = path.dirname(target); at !== path.dirname(at); at = path.dirname(at))
		names.push(inside(at, target));
	return names;
}

function inside(base, target) {
	let relative = path.relative(base, target).split(path.sep).join("/");
	if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative))
		return null;
	// Windows opens "name." , "name " and "name::$DATA" as "name".
	if (process.platform === "win32")
		relative = relative.split("/").map((part) => part.replace(/:.*$/, "").replace(/[. ]+$/, "")).join("/");
	return relative;
}

try {
	const input = JSON.parse(readFileSync(0, "utf8"));
	if (!${JSON.stringify(guardedTools)}.includes(input.tool_name)) {
		if (typeof input.tool_name !== "string") refuse("the tool call could not be read.");
		process.exit(0);
	}
	const file = input.tool_input?.[input.tool_name === "NotebookEdit" ? "notebook_path" : "file_path"];
	if (typeof file !== "string" || !file) refuse("the write names no file.");
	const { patterns } = JSON.parse(readFileSync(path.join(root, ${JSON.stringify(guardPatternsPath)}), "utf8"));
	if (!Array.isArray(patterns) || !patterns.length) refuse("the protected path list is empty.");
	const target = path.resolve(typeof input.cwd === "string" ? input.cwd : root, file);
	const resolved = real(target);
	const { tree, unknown } = worktree(resolved);
	const names = [inside(root, target), inside(real(root), resolved), tree && inside(tree, resolved)];
	// Which checkout this is cannot be told, so a path that looks protected anywhere is refused.
	if (unknown) names.push(...everyName(resolved));
	for (const pattern of patterns) {
		const expression = new RegExp(globSource(pattern), "i");
		const name = names.find((candidate) => candidate && expression.test(candidate));
		if (name)
			refuse(name + " is a protected path (" + pattern + "). Ask a person to make this change.");
	}
} catch (error) {
	refuse("the write could not be checked, so it is refused: " + error.message);
}
`;
}
