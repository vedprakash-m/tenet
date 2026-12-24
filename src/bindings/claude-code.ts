/**
 * The optional Claude Code binding (CP-0026). Host formats: code.claude.com/docs/en/hooks and
 * /sub-agents. It only adds files it can take out again, and never replaces a file it did not write.
 */
import { mkdir, readdir, readFile, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { confine, writeAtomic } from "../core/fs.js";
import { sha256Text } from "../core/hash.js";
import { policyError } from "../policy/errors.js";
import { verifyLock } from "../policy/kit.js";
import { loadPolicy } from "../policy/load.js";
import { defaultProtected } from "../policy/protected.js";
import {
	guardedTools,
	guardPatternsPath,
	guardProgram,
	guardProgramPath,
} from "./claude-guard.js";
import { cutJson } from "./json-cut.js";

const settingsPath = ".claude/settings.json";
const localSettingsPath = ".claude/settings.local.json";
const recordPath = ".tenet/claude-code.json";
const scriptArgument = `\${CLAUDE_PROJECT_DIR}/${guardProgramPath}`;

/** The one hook entry we add. `onFailure` needs host version 2.1.295 or later. */
const hookEntry = {
	matcher: guardedTools.join("|"),
	hooks: [
		{
			type: "command",
			command: "node",
			args: [scriptArgument],
			timeout: 30,
			onFailure: "block",
		},
	],
};

export type ClaudeCapability = {
	host: "claude-code";
	capability: string;
	level: "enforced" | "declared" | "none";
	note: string;
};

export type ClaudeBuildResult = {
	wrote: string[];
	unchanged: string[];
	removed: string[];
	kept: string[];
	collisions: string[];
	/** One line each, for the person running the command. */
	notices: string[];
	capabilities: ClaudeCapability[];
};

export type ClaudeBuildOptions = {
	cwd?: string;
	kitPath?: string;
	check?: boolean;
	remove?: boolean;
};

type Owned = { path: string; sha256: string };
type Record_ = {
	schema_version: 1;
	files: Owned[];
	directories: string[];
	settings: { previous: string | null; sha256: string } | null;
};
type Json = { [key: string]: unknown };

const lines = (text: string): string => text.replaceAll("\r\n", "\n");
const digest = (text: string): string => sha256Text(Buffer.from(lines(text)));
const json = (value: unknown, indent: string | number = 2): string =>
	`${JSON.stringify(value, null, indent)}\n`;
const isObject = (value: unknown): value is Json =>
	value !== null && typeof value === "object" && !Array.isArray(value);

async function optionalText(filename: string): Promise<string | null> {
	try {
		return await readFile(filename, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

const read = async (cwd: string, item: string): Promise<string | null> =>
	optionalText(await confine(item, cwd));

async function write(cwd: string, item: string, content: string): Promise<void> {
	const filename = await confine(item, cwd);
	await mkdir(path.dirname(filename), { recursive: true });
	await writeAtomic(filename, content);
}

function refusal(file: string, problem: string) {
	return policyError(
		"TN-KIT-EDITED",
		{
			message: `${file} ${problem}, so nothing was changed.`,
			fix: "Correct or move the file, then run `tenet build --target claude-code` again.",
		},
		{ file },
	);
}

async function readRecord(cwd: string): Promise<Record_ | null> {
	const text = await read(cwd, recordPath);
	return text === null ? null : (JSON.parse(text) as Record_);
}

type Settings = { value: Json; groups: unknown[] };

function parseSettings(text: string): Settings {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw refusal(settingsPath, "is not valid JSON");
	}
	if (!isObject(value)) throw refusal(settingsPath, "is not a JSON object");
	const hooks = value.hooks ?? {};
	if (!isObject(hooks)) throw refusal(settingsPath, "has an unexpected `hooks`");
	const groups = hooks.PreToolUse ?? [];
	if (!Array.isArray(groups))
		throw refusal(settingsPath, "has an unexpected `hooks.PreToolUse`");
	return { value, groups };
}

const isOurs = (hook: unknown): boolean =>
	isObject(hook) &&
	Array.isArray(hook.args) &&
	hook.args.includes(scriptArgument);
const mentionsUs = (group: unknown): boolean =>
	isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs);

/** The settings text with our entry added, or why it cannot be added. */
function mergeSettings(current: string | null): {
	next: string | null;
	state: "add" | "present" | "altered";
} {
	const { value, groups } = parseSettings(current ?? "{}");
	if (groups.some((group) => isDeepStrictEqual(group, hookEntry)))
		return { next: current, state: "present" };
	if (groups.some(mentionsUs)) return { next: current, state: "altered" };
	const hooks = (value.hooks ?? {}) as Json;
	value.hooks = { ...hooks, PreToolUse: [...groups, hookEntry] };
	const indent = current?.match(/^[ \t]+/m)?.[0] ?? 2;
	const text = json(value, indent);
	return {
		next: current?.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text,
		state: "add",
	};
}

/** Which wrappers were there before Tenet wrote; unknown counts as there, so they stay. */
type Had = { file: boolean; hooks: boolean; list: boolean };

function hadBefore(settings: Record_["settings"]): Had {
	if (!settings) return { file: true, hooks: true, list: true };
	const value = settings.previous === null ? {} : parseSettings(settings.previous).value;
	const hooks = (value.hooks ?? {}) as Json;
	return {
		file: settings.previous !== null,
		hooks: "hooks" in value,
		list: "PreToolUse" in hooks,
	};
}

/** The values with our hook gone; `null` when a file Tenet created has nothing left. */
function without(current: string, had: Had): Json | null {
	const { value, groups } = parseSettings(current);
	const hooks = value.hooks as Json;
	hooks.PreToolUse = groups.flatMap((group) => {
		if (!mentionsUs(group)) return [group];
		const rest = ((group as Json).hooks as unknown[]).filter((hook) => !isOurs(hook));
		return rest.length ? [{ ...(group as Json), hooks: rest }] : [];
	});
	if (!had.list && !(hooks.PreToolUse as unknown[]).length) delete hooks.PreToolUse;
	if (!had.hooks && !Object.keys(hooks).length) delete value.hooks;
	return !had.file && !Object.keys(value).length ? null : value;
}

/** The same removal made on the text, so that everything else stays as it was written. */
function cutOurs(current: string, had: Had): string {
	let text = current;
	for (;;) {
		const { groups } = parseSettings(text);
		const index = groups.findIndex(mentionsUs);
		if (index < 0) break;
		const hooks = (groups[index] as Json).hooks as unknown[];
		const group = ["hooks", "PreToolUse", index];
		const next = cutJson(text, hooks.every(isOurs) ? group : [...group, "hooks", hooks.findIndex(isOurs)]);
		if (next === text) break;
		text = next;
	}
	const list = (parseSettings(text).value.hooks as Json | undefined)?.PreToolUse;
	if (!had.list && Array.isArray(list) && !list.length) text = cutJson(text, ["hooks", "PreToolUse"]);
	const hooks = parseSettings(text).value.hooks;
	if (!had.hooks && isObject(hooks) && !Object.keys(hooks).length) text = cutJson(text, ["hooks"]);
	return text;
}

/** The settings without our hook, and whether the file had to be written out again to get there. */
function stripSettings(current: string, had: Had): { next: string | null; rewritten: boolean } {
	if (!parseSettings(current).groups.some(mentionsUs)) return { next: current, rewritten: false };
	const expected = without(current, had);
	if (expected === null) return { next: null, rewritten: false };
	try {
		const next = cutOurs(current, had);
		if (isDeepStrictEqual(JSON.parse(next), expected)) return { next, rewritten: false };
	} catch {
		// Fall through to writing the values out again.
	}
	return { next: json(expected, current.match(/^[ \t]+/m)?.[0] ?? 2), rewritten: true };
}

const toolNames: Record<string, string[]> = {
	read: ["Read"],
	search: ["Grep", "Glob"],
	edit_assigned_outputs: ["Edit", "Write"],
	tenet_cli: ["Bash"],
};

function agentFile(card: string, source: string): string {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
	if (!match) throw refusal(card, "has no front matter");
	const front = parse(match[1] as string) as Json;
	const paths = (front.paths ?? {}) as Json;
	const tools = ((front.tools ?? []) as string[]).flatMap(
		(tool) => toolNames[tool] ?? [],
	);
	const list = (value: unknown): string =>
		Array.isArray(value) && value.length ? value.join(", ") : "none listed";
	return `---
name: tenet-${String(front.name)}
description: ${JSON.stringify(front.purpose)}
tools: ${tools.join(", ")}
---
${lines(match[2] as string).trim()}

Path limits from the agent card. The host does not enforce them; follow them yourself.

- Write only: ${list(paths.write)}
- Never write: ${list(paths.deny_write)}
- Never read: ${list(paths.deny_read)}
`;
}

/** Every file the binding wants, apart from the settings entry. */
async function plannedFiles(
	cwd: string,
	kitPath: string,
): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	const cards = (await readdir(path.join(kitPath, "agents"))).sort();
	for (const card of cards.filter((name) => name.endsWith(".md"))) {
		const source = await readFile(path.join(kitPath, "agents", card), "utf8");
		files.set(`.claude/agents/tenet-${card}`, agentFile(card, source));
	}
	for (const skill of (await readdir(path.join(kitPath, "skills"))).sort()) {
		const source = await readFile(
			path.join(kitPath, "skills", skill, "SKILL.md"),
			"utf8",
		);
		files.set(
			`.claude/skills/tenet-${skill}/SKILL.md`,
			`${lines(source).replace(/\n+$/, "")}\n`,
		);
	}
	const policy = await loadPolicy({ cwd });
	const patterns = [
		...new Set([
			...defaultProtected,
			...(policy.protect ?? []),
			// The guard must not be switched off by the writes it guards.
			guardProgramPath,
			guardPatternsPath,
			recordPath,
			settingsPath,
			localSettingsPath,
		]),
	];
	const unsupported = patterns.find((item) => /^!|[!@+*?]\(/.test(item));
	if (unsupported)
		throw refusal(
			"tenet.yaml",
			`protects \`${unsupported}\`, a pattern form the hook cannot check`,
		);
	files.set(guardProgramPath, guardProgram());
	files.set(guardPatternsPath, json({ patterns }));
	return files;
}

async function hooksDisabled(cwd: string): Promise<boolean> {
	for (const item of [settingsPath, localSettingsPath]) {
		const text = await read(cwd, item);
		if (text && /"disableAllHooks"\s*:\s*true/.test(text)) return true;
	}
	return false;
}

async function capabilities(
	cwd: string,
	state: { hook: boolean; agents: boolean; skills: boolean },
): Promise<ClaudeCapability[]> {
	const row = (
		capability: string,
		level: ClaudeCapability["level"],
		note: string,
	): ClaudeCapability => ({ host: "claude-code", capability, level, note });
	const instructions = (await read(cwd, "CLAUDE.md"))?.includes(
		"<!-- tenet:begin",
	);
	const disabled = await hooksDisabled(cwd);
	const enforced = state.hook && !disabled;
	return [
		row(
			"instructions",
			instructions ? "declared" : "none",
			"CLAUDE.md is advice to the agent. `tenet init` writes it.",
		),
		row(
			"agent-tool-lists",
			state.agents ? "enforced" : "none",
			"The host limits each tenet agent to its listed tools. A shell tool can still write files.",
		),
		row(
			"agent-path-limits",
			state.agents ? "declared" : "none",
			"Which files an agent may read or write is advice only.",
		),
		row(
			"skills",
			state.skills ? "declared" : "none",
			"Skills are advice to the agent.",
		),
		row(
			"protected-write-refusal:file-tools",
			enforced ? "enforced" : "none",
			disabled
				? "`disableAllHooks` is set, so the host runs no hook."
				: `${guardedTools.join(", ")}. Needs \`node\` on PATH; refusing when the hook cannot start needs Claude Code 2.1.295 or later. Not yet proven in a real session.`,
		),
		row(
			"protected-write-refusal:shell",
			"none",
			"Shell commands are not checked. The pull request check is the backstop.",
		),
		row("protected-write-refusal:mcp-tools", "none", "MCP tools are not checked."),
	];
}

async function install(
	cwd: string,
	kitPath: string,
	check: boolean,
): Promise<ClaudeBuildResult> {
	const before = await readRecord(cwd);
	const settingsBefore = await read(cwd, settingsPath);
	// Parse first: unusable settings stop the whole install.
	const merge = mergeSettings(settingsBefore);
	const owned = new Map(before?.files.map((item) => [item.path, item.sha256]));
	const wrote: string[] = [];
	const unchanged: string[] = [];
	const collisions: string[] = [];
	const writes: [string, string][] = [];
	for (const [item, content] of await plannedFiles(cwd, kitPath)) {
		const current = await read(cwd, item);
		if (current !== null && lines(current) === content) unchanged.push(item);
		else if (current === null || digest(current) === owned.get(item)) {
			writes.push([item, content]);
			wrote.push(item);
			owned.set(item, digest(content));
		} else if (item === guardProgramPath || item === guardPatternsPath) {
			throw refusal(item, "is not the file Tenet wrote");
		} else collisions.push(item);
	}
	if (merge.state === "add") wrote.push(settingsPath);
	else if (merge.state === "present") unchanged.push(settingsPath);
	else collisions.push(settingsPath);

	if (!check) {
		const directories = new Set(before?.directories);
		for (const [item] of [...writes, [settingsPath]]) {
			for (
				let at = path.posix.dirname(item as string);
				at !== ".";
				at = path.posix.dirname(at)
			)
				if (!(await exists(await confine(at, cwd)))) directories.add(at);
		}
		const record: Record_ = {
			schema_version: 1,
			files: [...owned].map(([item, sha256]) => ({ path: item, sha256 })),
			directories: [...directories],
			settings:
				merge.state === "add"
					? {
							previous: settingsBefore,
							sha256: sha256Text(Buffer.from(merge.next as string)),
						}
					: (before?.settings ?? null),
		};
		// The record first, so that an interrupted install can still be removed.
		await write(cwd, recordPath, json(record));
		for (const [item, content] of writes) await write(cwd, item, content);
		if (merge.state === "add")
			await write(cwd, settingsPath, merge.next as string);
	}

	const clean = (prefix: string): boolean =>
		!collisions.some((item) => item.startsWith(prefix)) &&
		!(check && wrote.some((item) => item.startsWith(prefix)));
	return {
		wrote,
		unchanged,
		removed: [],
		kept: [],
		collisions,
		notices: [],
		capabilities: await capabilities(cwd, {
			hook: clean(".claude/hooks/") && clean(settingsPath),
			agents: clean(".claude/agents/"),
			skills: clean(".claude/skills/"),
		}),
	};
}

async function exists(filename: string): Promise<boolean> {
	try {
		await readdir(filename);
		return true;
	} catch {
		return false;
	}
}

async function uninstall(
	cwd: string,
	check: boolean,
): Promise<ClaudeBuildResult> {
	const record = await readRecord(cwd);
	const removed: string[] = [];
	const kept: string[] = [];
	const wrote: string[] = [];
	const notices: string[] = [];
	const done = async (): Promise<ClaudeBuildResult> => ({
		wrote,
		unchanged: [],
		removed,
		kept,
		collisions: [],
		notices,
		capabilities: await capabilities(cwd, {
			hook: false,
			agents: false,
			skills: false,
		}),
	});
	if (!record) return done();

	// Settings first. If they cannot be cleaned this throws, and the hook program stays:
	// an entry that points at a missing program would refuse every write.
	const current = await read(cwd, settingsPath);
	if (current !== null) {
		// Line endings are not compared: Git changes them on Windows, and that is nobody's edit.
		const untouched =
			record.settings &&
			sha256Text(Buffer.from(current)) === record.settings.sha256;
		const stripped = untouched
			? { next: record.settings?.previous ?? null, rewritten: false }
			: stripSettings(current, hadBefore(record.settings));
		const { next } = stripped;
		if (stripped.rewritten)
			notices.push(
				`${settingsPath} could not be edited in place, so it was written out again; its layout changed.`,
			);
		if (next === null) {
			removed.push(settingsPath);
			if (!check) await rm(await confine(settingsPath, cwd));
		} else if (next !== current) {
			wrote.push(settingsPath);
			if (!check) await write(cwd, settingsPath, next);
		}
	}
	// Whatever the record says, only files under .claude/ are ever deleted.
	for (const item of record.files.filter((file) =>
		path.posix.normalize(file.path).startsWith(".claude/"),
	)) {
		const text = await read(cwd, item.path);
		if (text === null) continue;
		if (digest(text) !== item.sha256) kept.push(item.path);
		else {
			removed.push(item.path);
			if (!check) await rm(await confine(item.path, cwd));
		}
	}
	if (!check) {
		await rm(await confine(recordPath, cwd));
		const deepest = [...record.directories].sort((a, b) => b.length - a.length);
		for (const directory of deepest) {
			try {
				await rmdir(await confine(directory, cwd));
			} catch {
				// Not empty, or already gone: someone else's files stay.
			}
		}
	}
	return done();
}

export async function buildClaudeCode(
	options: ClaudeBuildOptions = {},
): Promise<ClaudeBuildResult> {
	const cwd = path.resolve(options.cwd ?? process.cwd());
	const check = options.check === true;
	if (options.remove) return uninstall(cwd, check);
	const kitPath = options.kitPath
		? path.resolve(options.kitPath)
		: (await verifyLock({ cwd })).path;
	return install(cwd, kitPath, check);
}
