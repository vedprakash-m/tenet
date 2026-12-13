import { lstat, mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { confine, writeAtomic } from "../core/fs.js";
import { sha256Text } from "../core/hash.js";
import { policyError } from "../policy/errors.js";
import { verifyLock } from "../policy/kit.js";
import type { Finding } from "../types/generated.js";

export type BindingRunner = {
	kind: "vitest" | "jest" | "node:test" | "pytest" | "go" | "ctrf" | "other";
};

export type BindingCapabilityLevel = "enforced" | "declared" | "none";
export type BindingCapability = {
	host: string;
	capability: "instructions" | "skills" | "mcp" | "protected-write-refusal";
	level: BindingCapabilityLevel;
};

export type AgentsMdBuildResult = {
	wrote: string[];
	unchanged: string[];
	collisions: string[];
	capabilities: BindingCapability[];
};

export type SkillListItem = {
	name: string;
	source: "kit" | "project";
	path: string;
	digest: string;
	overrides: string | null;
};

export type SkillListResult = {
	skills: SkillListItem[];
};

type BindingOptions = {
	cwd?: string;
	kitPath?: string;
	runner?: BindingRunner | null;
	check?: boolean;
	stdin?: NodeJS.ReadableStream;
	stdout?: NodeJS.WritableStream;
	now?: () => Date;
	environment?: {
		kitPath?: string;
	};
};

type ManifestCreated = { path: string; sha256: string };
type ManifestBlock = {
	path: string;
	kind: "markdown" | "yaml";
	marker: string;
	previous_existed?: boolean;
	previous_block?: string | null;
	prefix_sep?: "" | "\n" | "\r\n";
};
type ManifestKey = {
	path: string;
	pointer: string;
	previous: unknown;
	installed: unknown;
	previous_raw?: string;
};
type InstallManifest = {
	schema_version: 1;
	version: string;
	created: ManifestCreated[];
	blocks: ManifestBlock[];
	keys: ManifestKey[];
	"x-created-directories"?: string[];
};
type LocalManifest = {
	schema_version: 1;
	profile_roots: Record<string, string>;
	keys: Array<ManifestKey & { host: string }>;
};

const skillNames = [
	"draft-specs",
	"review-with-findings",
	"work-a-change",
] as const;
const capabilityNames = [
	"instructions",
	"skills",
	"mcp",
	"protected-write-refusal",
] as const;

function compareText(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function jsonFile(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`;
}

function decodeJson(source: string): Record<string, unknown> {
	const value: unknown = JSON.parse(source);
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new SyntaxError("Expected a JSON object.");
	}
	return value as Record<string, unknown>;
}

function pointerParts(pointer: string): string[] {
	if (!pointer.startsWith("/"))
		throw new SyntaxError(`Invalid JSON pointer: ${pointer}`);
	return pointer
		.slice(1)
		.split("/")
		.map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function pointerValue(root: Record<string, unknown>, pointer: string): unknown {
	let current: unknown = root;
	for (const part of pointerParts(pointer)) {
		if (!current || typeof current !== "object" || Array.isArray(current))
			return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function setPointer(
	root: Record<string, unknown>,
	pointer: string,
	value: unknown,
): void {
	const parts = pointerParts(pointer);
	if (parts.length === 0)
		throw new SyntaxError("A JSON pointer must name a key.");
	let current = root;
	for (const part of parts.slice(0, -1)) {
		const next = current[part];
		if (!next || typeof next !== "object" || Array.isArray(next))
			current[part] = {};
		current = current[part] as Record<string, unknown>;
	}
	current[parts.at(-1) ?? ""] = value;
}

type JsonSpan = {
	start: number;
	end: number;
	members?: Map<string, { start: number; end: number; value: JsonSpan }>;
};

function jsonSpans(source: string): JsonSpan {
	let offset = 0;
	const skip = (): void => {
		while (/\s/.test(source[offset] ?? "")) offset += 1;
	};
	const string = (): number => {
		const start = offset;
		if (source[offset] !== '"')
			throw new SyntaxError("Expected a JSON string.");
		offset += 1;
		while (offset < source.length) {
			const character = source[offset];
			offset += 1;
			if (character === "\\") offset += 1;
			else if (character === '"') return start;
		}
		throw new SyntaxError("Unterminated JSON string.");
	};
	const value = (): JsonSpan => {
		skip();
		const start = offset;
		if (source[offset] === "{") {
			const members = new Map<
				string,
				{ start: number; end: number; value: JsonSpan }
			>();
			offset += 1;
			skip();
			if (source[offset] !== "}") {
				for (;;) {
					skip();
					const keyStart = string();
					const key = JSON.parse(source.slice(keyStart, offset)) as string;
					skip();
					if (source[offset] !== ":")
						throw new SyntaxError("Expected a JSON colon.");
					offset += 1;
					const member = value();
					members.set(key, { start: keyStart, end: member.end, value: member });
					skip();
					if (source[offset] !== ",") break;
					offset += 1;
				}
			}
			if (source[offset] !== "}")
				throw new SyntaxError("Expected a JSON object end.");
			offset += 1;
			return { start, end: offset, members };
		}
		if (source[offset] === "[") {
			offset += 1;
			skip();
			if (source[offset] !== "]") {
				for (;;) {
					value();
					skip();
					if (source[offset] !== ",") break;
					offset += 1;
				}
			}
			if (source[offset] !== "]")
				throw new SyntaxError("Expected a JSON array end.");
			offset += 1;
			return { start, end: offset };
		}
		if (source[offset] === '"') {
			string();
			return { start, end: offset };
		}
		while (offset < source.length && !/[\s,\]}]/.test(source[offset] ?? ""))
			offset += 1;
		if (offset === start) throw new SyntaxError("Expected a JSON value.");
		return { start, end: offset };
	};
	const root = value();
	skip();
	if (offset !== source.length)
		throw new SyntaxError("Unexpected bytes after JSON value.");
	return root;
}

function updateJsonSpan(
	source: string,
	span: JsonSpan,
	parts: string[],
	value: unknown,
): string {
	if (!span.members)
		throw new SyntaxError("A JSON pointer parent is not an object.");
	const key = parts[0] ?? "";
	const member = span.members.get(key);
	if (member) {
		if (parts.length === 1) {
			return `${source.slice(0, member.value.start)}${JSON.stringify(value)}${source.slice(member.value.end)}`;
		}
		return updateJsonSpan(source, member.value, parts.slice(1), value);
	}
	let nested = value;
	for (const part of parts.slice(1).reverse()) nested = { [part]: nested };
	const close = span.end - 1;
	const interior = source.slice(span.start + 1, close);
	const trailingLength = interior.match(/\s*$/)?.[0].length ?? 0;
	const insertion = close - trailingLength;
	const newline = source.includes("\r\n") ? "\r\n" : "\n";
	const closeLine = source.lastIndexOf("\n", close) + 1;
	const closeIndent = source.slice(closeLine, close).match(/^\s*/)?.[0] ?? "";
	const indent = `${closeIndent}  `;
	const separator = span.members.size > 0 ? "," : "";
	const addition = `${separator}${newline}${indent}${JSON.stringify(key)}: ${JSON.stringify(nested)}`;
	return `${source.slice(0, insertion)}${addition}${source.slice(insertion)}`;
}

function setJsonPointerBytes(
	source: string,
	pointer: string,
	value: unknown,
): string {
	return updateJsonSpan(
		source,
		jsonSpans(source),
		pointerParts(pointer),
		value,
	);
}

function blockRange(
	source: string,
	kind: "markdown" | "yaml",
): { start: number; end: number; block: string } | null {
	const expression =
		kind === "markdown"
			? /<!-- tenet:begin v[^\r\n]* -->[\s\S]*?<!-- tenet:end -->/g
			: /# tenet:begin v[^\r\n]*[\s\S]*?# tenet:end/g;
	const match = expression.exec(source);
	return match
		? {
				start: match.index,
				end: match.index + match[0].length,
				block: match[0],
			}
		: null;
}

function replaceBlock(source: string, replacement: string): string {
	const managed = replacement.replace(/\n+$/, "");
	const range = blockRange(source, "markdown");
	return range
		? `${source.slice(0, range.start)}${managed}${source.slice(range.end) || "\n"}`
		: `${source}${source.length > 0 && !source.endsWith("\n") ? "\n" : ""}${managed}\n`;
}

function taggingLine(runner: BindingRunner | null): string {
	switch (runner?.kind) {
		case "pytest":
			return '`def test_retries_once_tenet_AB_1():` or `record_property("tenet.case", "AB-1")`';
		case "go":
			return '`t.Run("[AB-1] retries once", ...)`';
		case "vitest":
		case "jest":
		case "node:test":
			return '`it("[AB-1] retries once after a timeout", ...)`';
		default:
			return "`tenet_<ID with underscores>` in the test name, or the `tenet.case` property";
	}
}

function documentsLine(): string {
	return [
		"tenet/intent.md (L1) for one-file projects",
		"tenet/vision.md (L0)",
		"tenet/specs/prd.md (L1)",
		"tenet/specs/tech-spec.md (L2)",
		"tenet/specs/ux-spec.md (L2)",
		"tenet/specs/plan.md (L2)",
	].join(", ");
}

function templateBody(
	source: string,
	bindings: Record<string, string>,
): string {
	let output = source;
	for (const [name, value] of Object.entries(bindings))
		output = output.replaceAll(`{${name}}`, value);
	const marker = "<!-- tenet:end -->";
	const end = output.indexOf(marker);
	return `${end >= 0 ? output.slice(0, end + marker.length) : output.trimEnd()}\n`;
}

export async function renderAgentsMdBlock(
	kitPath: string,
	version: string,
	runner: BindingRunner | null,
): Promise<string> {
	const template = await readFile(
		path.join(kitPath, "templates", "agents-block.md"),
		"utf8",
	);
	const workingRules = (
		await readFile(path.join(kitPath, "practices", "default.md"), "utf8")
	).trimEnd();
	return templateBody(template, {
		version,
		"documents with their levels": documentsLine(),
		prefix: "R",
		"tagging line for the detected runner": taggingLine(runner),
		"L0–L2 documents": "the L0–L2 documents listed above",
		records: "tenet",
		"working rules": workingRules,
	});
}

export function renderHostPointerBlock(version: string): string {
	return `<!-- tenet:begin v${version} -->
Read and follow [AGENTS.md](AGENTS.md).
<!-- tenet:end -->
`;
}

export function renderMcpValue(
	version: string,
	packageName: string,
	local: boolean,
): Record<string, unknown> {
	const executable = ["-y", `${packageName}@${version}`, "mcp"];
	return local
		? { command: "cmd", args: ["/c", "npx", ...executable] }
		: { command: "npx", args: executable };
}

async function optionalText(filename: string): Promise<string | null> {
	try {
		return await readFile(filename, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

async function directoryNames(filename: string): Promise<string[]> {
	try {
		return (await readdir(filename, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort(compareText);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

async function skillDigest(directory: string): Promise<string> {
	const rows: string[] = [];
	const visit = async (relative: string): Promise<void> => {
		const entries = (
			await readdir(
				path.join(directory, ...relative.split("/").filter(Boolean)),
				{
					withFileTypes: true,
				},
			)
		).sort((left, right) => compareText(left.name, right.name));
		for (const entry of entries) {
			const name = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) await visit(name);
			else if (entry.isFile()) {
				const bytes = await readFile(path.join(directory, ...name.split("/")));
				rows.push(`${name.replaceAll("\\", "/")}\0${sha256Text(bytes)}`);
			}
		}
	};
	await visit("");
	return sha256Text(Buffer.from(rows.join("\n"), "utf8"));
}

async function resolveKit(cwd: string, supplied?: string): Promise<string> {
	if (supplied) return path.resolve(supplied);
	const verified = await verifyLock({ cwd });
	return verified.path;
}

async function detectRunner(cwd: string): Promise<BindingRunner | null> {
	const packageText = await optionalText(path.join(cwd, "package.json"));
	if (packageText) {
		try {
			const pkg = JSON.parse(packageText) as {
				scripts?: Record<string, unknown>;
				dependencies?: Record<string, unknown>;
				devDependencies?: Record<string, unknown>;
			};
			const combined = JSON.stringify(pkg);
			const script =
				typeof pkg.scripts?.test === "string" ? pkg.scripts.test : "";
			if (combined.includes('"vitest"') || /\bvitest\b/.test(script))
				return { kind: "vitest" };
			if (combined.includes('"jest"') || /\bjest\b/.test(script))
				return { kind: "jest" };
			if (/\bnode\b[^\r\n]*--test\b/.test(script)) return { kind: "node:test" };
			if (/\bctrf\b/.test(combined)) return { kind: "ctrf" };
		} catch {
			// A binding must preserve an existing project file; invalid package JSON is not ours to change.
		}
	}
	for (const [filename, kind] of [
		["pyproject.toml", "pytest"],
		["requirements.txt", "pytest"],
		["pytest.ini", "pytest"],
		["go.mod", "go"],
	] as const) {
		if ((await optionalText(path.join(cwd, filename))) !== null)
			return { kind };
	}
	return packageText === null ? null : { kind: "other" };
}

function hostForPath(itemPath: string): string | null {
	const portable = itemPath.replaceAll("\\", "/");
	if (portable === "AGENTS.md" || portable.startsWith(".agents/"))
		return "agents";
	if (
		portable === "CLAUDE.md" ||
		portable === ".mcp.json" ||
		portable.startsWith(".claude/")
	)
		return "claude";
	if (portable === ".github/copilot-instructions.md") return "copilot";
	if (portable === ".cursor/mcp.json" || portable.startsWith(".cursor/"))
		return "cursor";
	if (portable === ".vscode/mcp.json" || portable.startsWith(".vscode/"))
		return "vscode";
	return null;
}

function bindingCapabilities(manifest: InstallManifest): BindingCapability[] {
	const hosts = [
		...new Set(
			[
				...manifest.created.map(({ path: itemPath }) => hostForPath(itemPath)),
				...manifest.blocks.map(({ path: itemPath }) => hostForPath(itemPath)),
				...manifest.keys.map(({ path: itemPath }) => hostForPath(itemPath)),
			].filter((host): host is string => host !== null),
		),
	].sort(compareText);
	const rows: BindingCapability[] = [];
	for (const host of hosts) {
		for (const capability of capabilityNames) {
			const hasInstruction = manifest.blocks.some(
				(item) =>
					hostForPath(item.path) === host &&
					[
						"AGENTS.md",
						"CLAUDE.md",
						".github/copilot-instructions.md",
					].includes(item.path),
			);
			const hasSkills = manifest.created.some(
				(item) =>
					hostForPath(item.path) === host &&
					/\/skills\/.+\/SKILL\.md$/.test(item.path),
			);
			const hasMcp = manifest.keys.some(
				(item) => hostForPath(item.path) === host,
			);
			const level: BindingCapabilityLevel =
				capability === "protected-write-refusal"
					? "none"
					: capability === "instructions"
						? hasInstruction
							? "declared"
							: "none"
						: capability === "skills"
							? hasSkills
								? "declared"
								: "none"
							: hasMcp
								? "declared"
								: "none";
			rows.push({ host, capability, level });
		}
	}
	return rows;
}

function expectedDestinations(hosts: Set<string>): string[] {
	const output: string[] = ["AGENTS.md"];
	for (const host of hosts) {
		if (host === "agents" || host === "claude") {
			const prefix = host === "agents" ? ".agents/skills" : ".claude/skills";
			output.push(
				...skillNames.map((name) => `${prefix}/tenet-${name}/SKILL.md`),
			);
		}
		if (host === "claude") output.push("CLAUDE.md", ".mcp.json");
		if (host === "copilot") output.push(".github/copilot-instructions.md");
		if (host === "cursor") output.push(".cursor/mcp.json");
		if (host === "vscode") output.push(".vscode/mcp.json");
	}
	return [...new Set(output)].sort(compareText);
}

async function readManifest(cwd: string): Promise<InstallManifest> {
	const filename = await confine(".tenet/manifest.json", cwd);
	return JSON.parse(await readFile(filename, "utf8")) as InstallManifest;
}

async function readLocalManifest(cwd: string): Promise<LocalManifest | null> {
	const filename = await confine(".tenet/manifest.local.json", cwd);
	const text = await optionalText(filename);
	return text === null ? null : (JSON.parse(text) as LocalManifest);
}

function editedBinding(pathname: string): Error & { finding: Finding } {
	return policyError(
		"TN-KIT-EDITED",
		{
			message: `${pathname} has been edited outside its managed Tenet block.`,
			fix: "Restore the managed block, or run `tenet upgrade --force`.",
		},
		{ file: pathname },
	);
}

async function updateFile(
	target: string,
	content: string,
	wrote: string[],
	unchanged: string[],
	check: boolean,
): Promise<void> {
	const current = await optionalText(target);
	if (current === content) {
		unchanged.push(target);
		return;
	}
	wrote.push(target);
	if (!check) {
		await mkdir(path.dirname(target), { recursive: true });
		await writeAtomic(target, content);
	}
}

function displayPath(cwd: string, absolute: string): string {
	const relative = path.relative(cwd, absolute).replaceAll("\\", "/");
	return relative && !relative.startsWith("../")
		? relative
		: absolute.replaceAll("\\", "/");
}

function mcpInstalled(entry: ManifestKey): Record<string, unknown> {
	if (
		!entry.installed ||
		typeof entry.installed !== "object" ||
		Array.isArray(entry.installed)
	) {
		throw policyError(
			"TN-KIT-EDITED",
			{
				message: `The manifest entry for ${entry.path} has no managed MCP value.`,
				fix: "Run `tenet upgrade --force`.",
			},
			{ file: ".tenet/manifest.json" },
		);
	}
	return entry.installed as Record<string, unknown>;
}

export async function buildAgentsMd(
	options: BindingOptions = {},
): Promise<AgentsMdBuildResult> {
	const cwd = path.resolve(options.cwd ?? process.cwd());
	const manifest = await readManifest(cwd);
	const kitPath = await resolveKit(
		cwd,
		options.kitPath ?? options.environment?.kitPath,
	);
	const runner =
		options.runner === undefined ? await detectRunner(cwd) : options.runner;
	const expectedAgentsBlock = await renderAgentsMdBlock(
		kitPath,
		manifest.version,
		runner,
	);
	const expectedPointerBlock = renderHostPointerBlock(manifest.version);
	const wrote: string[] = [];
	const unchanged: string[] = [];
	const collisions: string[] = [];

	const managedPaths = new Set([
		...manifest.created.map((item) => item.path),
		...manifest.blocks.map((item) => item.path),
		...manifest.keys.map((item) => item.path),
	]);
	const hosts = new Set(
		[...managedPaths]
			.map(hostForPath)
			.filter((host): host is string => host !== null),
	);
	for (const destination of expectedDestinations(hosts)) {
		if (!managedPaths.has(destination)) {
			const filename = await confine(destination, cwd);
			if ((await optionalText(filename)) !== null) collisions.push(destination);
		}
	}

	for (const block of manifest.blocks) {
		const expected =
			block.path === "AGENTS.md" ? expectedAgentsBlock : expectedPointerBlock;
		if (
			block.path !== "AGENTS.md" &&
			block.path !== "CLAUDE.md" &&
			block.path !== ".github/copilot-instructions.md"
		)
			continue;
		const filename = await confine(block.path, cwd);
		const source = await optionalText(filename);
		const range = source === null ? null : blockRange(source, "markdown");
		if (source !== null && range === null) {
			if (options.check) {
				collisions.push(block.path);
				continue;
			}
			throw editedBinding(block.path);
		}
		const target =
			source === null
				? `${expected.trimEnd()}\n`
				: replaceBlock(source, expected);
		if (source === null || range?.block !== expected.trimEnd()) {
			if (range && !options.check) throw editedBinding(block.path);
			if (range && options.check) {
				collisions.push(block.path);
				continue;
			}
		}
		const display = block.path;
		if (source === target) unchanged.push(display);
		else {
			wrote.push(display);
			if (!options.check) await writeAtomic(filename, target);
		}
	}

	for (const created of manifest.created) {
		const skill =
			/^(\.agents|\.claude)\/skills\/tenet-([^/]+)\/SKILL\.md$/.exec(
				created.path,
			);
		if (!skill) continue;
		const skillName = skill[2] ?? "";
		const filename = await confine(created.path, cwd);
		const projectDirectory = path.join(cwd, ".tenet", "skills", skillName);
		const hasProjectOverride = (await directoryNames(path.dirname(projectDirectory))).includes(skillName);
		let content: string;
		if (hasProjectOverride) {
			try {
				const source = await lstat(path.join(projectDirectory, "SKILL.md"));
				if (!source.isFile()) {
					const invalid = new Error("Project skill must be a regular file.") as NodeJS.ErrnoException;
					invalid.code = "ENOENT";
					throw invalid;
				}
				await skillDigest(projectDirectory);
				content = `${(await readFile(path.join(projectDirectory, "SKILL.md"), "utf8"))
					.replace(/\r\n/g, "\n")
					.replace(/\n+$/, "")}\n`;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				collisions.push(`.tenet/skills/${skillName}/SKILL.md`);
				content = `${(await readFile(path.join(kitPath, "skills", skillName, "SKILL.md"), "utf8"))
					.replace(/\r\n/g, "\n")
					.replace(/\n+$/, "")}\n`;
			}
		} else {
			content = `${(await readFile(path.join(kitPath, "skills", skillName, "SKILL.md"), "utf8"))
				.replace(/\r\n/g, "\n")
				.replace(/\n+$/, "")}\n`;
		}
		await updateFile(
			filename,
			content,
			wrote,
			unchanged,
			options.check === true,
		);
		const digest = sha256Text(Buffer.from(content, "utf8"));
		if (digest !== created.sha256) {
			created.sha256 = digest;
		}
	}

	for (const key of manifest.keys) {
		if (hostForPath(key.path) === null || key.path === "AGENTS.md") continue;
		const filename = await confine(key.path, cwd);
		const source = await optionalText(filename);
		const installed = mcpInstalled(key);
		let target: string;
		if (source === null) {
			const root: Record<string, unknown> = {};
			setPointer(root, key.pointer, installed);
			target = jsonFile(root);
		} else {
			const root = decodeJson(source);
			if (
				JSON.stringify(pointerValue(root, key.pointer)) ===
				JSON.stringify(installed)
			)
				target = source;
			else target = setJsonPointerBytes(source, key.pointer, installed);
		}
		await updateFile(
			filename,
			target,
			wrote,
			unchanged,
			options.check === true,
		);
	}

	const localManifest = await readLocalManifest(cwd);
	if (localManifest) {
		const roots = Object.values(localManifest.profile_roots).map((root) =>
			path.resolve(root),
		);
		for (const key of localManifest.keys) {
			const filename = path.resolve(key.path);
			if (
				!roots.some((root) => {
					const relative = path.relative(root, filename);
					return (
						relative === "" ||
						(!relative.startsWith(`..${path.sep}`) &&
							relative !== ".." &&
							!path.isAbsolute(relative))
					);
				})
			) {
				throw editedBinding(key.path);
			}
			const source = await optionalText(filename);
			const installed = mcpInstalled(key);
			let target: string;
			if (source === null) {
				const root: Record<string, unknown> = {};
				setPointer(root, key.pointer, installed);
				target = jsonFile(root);
			} else {
				const root = decodeJson(source);
				target =
					JSON.stringify(pointerValue(root, key.pointer)) ===
					JSON.stringify(installed)
						? source
						: setJsonPointerBytes(source, key.pointer, installed);
			}
			await updateFile(
				filename,
				target,
				wrote,
				unchanged,
				options.check === true,
			);
		}
	}

	const normalizedWrote = [
		...new Set(wrote.map((item) => displayPath(cwd, path.resolve(cwd, item)))),
	].sort(compareText);
	const manifestPath = await confine(".tenet/manifest.json", cwd);
	const currentManifest = await readFile(manifestPath, "utf8");
	const targetManifest = jsonFile(manifest);
	if (currentManifest !== targetManifest) {
		normalizedWrote.push(".tenet/manifest.json");
		if (!options.check) await writeAtomic(manifestPath, targetManifest);
	} else if (normalizedWrote.length === 0) {
		unchanged.push(".tenet/manifest.json");
	}

	return {
		wrote: [...new Set(normalizedWrote)].sort(compareText),
		unchanged: [
			...new Set(
				unchanged.map((item) => displayPath(cwd, path.resolve(cwd, item))),
			),
		].sort(compareText),
		collisions: [...new Set(collisions)].sort(compareText),
		capabilities: bindingCapabilities(manifest),
	};
}

export async function skillList(
	options: {
		cwd?: string;
		kitPath?: string;
		host?: string;
		stdin?: NodeJS.ReadableStream;
		stdout?: NodeJS.WritableStream;
		now?: () => Date;
	} = {},
): Promise<SkillListResult> {
	const cwd = path.resolve(options.cwd ?? process.cwd());
	if (options.host && !["agents", "claude"].includes(options.host))
		return { skills: [] };
	const kitPath = await resolveKit(cwd, options.kitPath);
	const kitSkillsPath = path.join(kitPath, "skills");
	const projectSkillsPath = path.join(cwd, ".tenet", "skills");
	const limit = options.host ? new Set<string>(skillNames) : null;
	const kitNames = (await directoryNames(kitSkillsPath)).filter(
		(name) => limit === null || limit.has(name),
	);
	const projectNames = (await directoryNames(projectSkillsPath)).filter(
		(name) => limit === null || limit.has(name),
	);
	const kitDigests = new Map<string, string>();
	const skills: SkillListItem[] = [];
	for (const name of kitNames) {
		const directory = path.join(kitSkillsPath, name);
		const digest = await skillDigest(directory);
		kitDigests.set(name, digest);
		skills.push({
			name,
			source: "kit",
			path: path
				.relative(cwd, path.join(directory, "SKILL.md"))
				.replaceAll("\\", "/"),
			digest,
			overrides: null,
		});
	}
	for (const name of projectNames) {
		const directory = path.join(projectSkillsPath, name);
		skills.push({
			name,
			source: "project",
			path: `.tenet/skills/${name}/SKILL.md`,
			digest: await skillDigest(directory),
			overrides: kitDigests.get(name) ?? null,
		});
	}
	return {
		skills: skills.sort(
			(left, right) =>
				compareText(left.name, right.name) ||
				compareText(left.source, right.source),
		),
	};
}
