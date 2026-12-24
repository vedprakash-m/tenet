import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import picomatch from "picomatch";
import { buildClaudeCode } from "../../dist/bindings/claude-code.js";
import { globSource } from "../../dist/bindings/claude-guard.js";
import { run } from "../../dist/cli.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const kitPath = path.resolve("kit");
const settingsPath = ".claude/settings.json";
const guardPath = ".claude/hooks/tenet-protect.mjs";
const userSettings = `{
    "permissions": {"deny": ["Read(./.env)"]},
    "hooks": {
        "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "mine.sh"}]}]
    }
}
`;

async function project(t: { after(fn: () => unknown): void }) {
	const repo = await tmpRepo("claude-code-binding");
	t.after(() => rm(repo.path, { recursive: true, force: true }));
	await cp(kitPath, path.join(repo.path, "kit"), { recursive: true });
	await repo.write(
		"tenet.yaml",
		'standard: 0.2.0-alpha.0\nkit_path: kit\nlevel: observe\nprotect:\n  - "tenet.yaml"\n  - "secure/**"\n',
	);
	return repo;
}

function build(cwd: string, extra: { check?: boolean; remove?: boolean } = {}) {
	return buildClaudeCode({ cwd, kitPath: path.join(cwd, "kit"), ...extra });
}

const read = (cwd: string, file: string) =>
	readFile(path.join(cwd, file), "utf8");
const missing = (cwd: string, file: string) =>
	assert.rejects(read(cwd, file), { code: "ENOENT" });

/** Runs the installed hook program exactly as the host does: JSON on stdin. */
function hook(root: string, input: unknown) {
	const result = spawnSync(process.execPath, [path.join(root, guardPath)], {
		input: typeof input === "string" ? input : JSON.stringify(input),
		encoding: "utf8",
		cwd: root,
	});
	return { status: result.status, stderr: result.stderr, stdout: result.stdout };
}

function call(cwd: string, tool: string, toolInput: unknown) {
	return {
		session_id: "s",
		transcript_path: "t.jsonl",
		cwd,
		permission_mode: "default",
		hook_event_name: "PreToolUse",
		tool_name: tool,
		tool_input: toolInput,
		tool_use_id: "toolu_1",
	};
}

test("the installed hook refuses protected writes and stays silent otherwise", async (t) => {
	const repo = await project(t);
	await build(repo.path);
	const root = repo.path;
	await mkdir(path.join(root, "src"), { recursive: true });
	const write = (file: string, cwd = root) =>
		hook(root, call(cwd, "Write", { file_path: file, content: "x" }));

	for (const file of [
		path.join(root, "tenet.yaml"),
		"tenet.yaml",
		"TENET.yaml",
		"src/../tenet.lock",
		path.join(root, "secure", "a", "b.txt"),
		".github/workflows/tenet.yml",
		settingsPath,
		".claude/settings.local.json",
		guardPath,
		".claude/hooks/tenet-protected.json",
		".tenet/claude-code.json",
	]) {
		const refused = write(file);
		assert.equal(refused.status, 2, `${file}: ${refused.stderr}`);
		assert.match(refused.stderr, /protected/);
	}
	const notebook = hook(
		root,
		call(root, "NotebookEdit", { notebook_path: "secure/n.ipynb" }),
	);
	assert.equal(notebook.status, 2);
	assert.equal(
		hook(root, call(root, "Edit", { file_path: "tenet.yaml" })).status,
		2,
	);

	for (const file of ["src/a.ts", "docs/tenet.yaml.md", "../outside.txt"]) {
		assert.deepEqual(write(file), { status: 0, stderr: "", stdout: "" }, file);
	}
	assert.equal(write("../tenet.yaml", path.join(root, "src")).status, 2);
	assert.equal(hook(root, call(root, "Bash", { command: "ls" })).status, 0);
});

test("the hook refuses what it cannot judge", async (t) => {
	const repo = await project(t);
	await build(repo.path);
	assert.equal(hook(repo.path, "not json").status, 2);
	assert.equal(hook(repo.path, call(repo.path, "Write", {})).status, 2);
	await rm(path.join(repo.path, ".claude/hooks/tenet-protected.json"));
	const result = hook(
		repo.path,
		call(repo.path, "Write", { file_path: "src/a.ts" }),
	);
	assert.equal(result.status, 2);
});

test("the hook follows links into protected folders and into linked worktrees", async (t) => {
	const repo = await project(t);
	await build(repo.path);
	await mkdir(path.join(repo.path, "secure"), { recursive: true });
	await symlink(
		path.join(repo.path, "secure"),
		path.join(repo.path, "alias"),
		"junction",
	);
	const write = (file: string) =>
		hook(repo.path, call(repo.path, "Write", { file_path: file })).status;
	assert.equal(write("alias/new.txt"), 2);
	await repo.write(
		"trees/one/.git",
		`gitdir: ${path.join(repo.path, ".git", "worktrees", "one")}\n`,
	);
	assert.equal(write("trees/one/tenet.yaml"), 2);
	assert.equal(write("trees/two/tenet.yaml"), 0);
});

test("the hook's own glob matching agrees with the verifier's", () => {
	const patterns = [
		"tenet.yaml",
		"secure/**",
		"**/*.pem",
		"a/*/c",
		"a/**/c",
		"**/id_?",
		"{docs,.github}/CODEOWNERS",
		"*.lock",
		"x.[ab]",
	];
	const files = [
		"tenet.yaml",
		"a/tenet.yaml",
		"tenetxyaml",
		"secure",
		"secure/a",
		"secure/.hidden/b",
		"secured/a",
		"k.pem",
		"a/b/k.pem",
		"a/b/c",
		"a/c",
		"a/b/d/c",
		"id_a",
		"x/id_b",
		"docs/CODEOWNERS",
		".github/CODEOWNERS",
		"tenet.lock",
		"a/tenet.lock",
		"x.a",
		"x.c",
	];
	for (const pattern of patterns) {
		const expected = picomatch(pattern, { dot: true });
		const actual = new RegExp(globSource(pattern));
		for (const file of files)
			assert.equal(actual.test(file), expected(file), `${pattern} ${file}`);
	}
});

test("install merges into existing settings and remove restores their bytes", async (t) => {
	const repo = await project(t);
	await repo.write(settingsPath, userSettings);
	await repo.write(".claude/agents/mine.md", "mine\n");
	const first = await build(repo.path);
	assert.deepEqual(first.collisions, []);
	const merged = JSON.parse(await read(repo.path, settingsPath));
	assert.deepEqual(merged.permissions, { deny: ["Read(./.env)"] });
	assert.equal(merged.hooks.PreToolUse.length, 2);
	assert.equal(merged.hooks.PreToolUse[0].hooks[0].command, "mine.sh");
	assert.equal(merged.hooks.PreToolUse[1].matcher, "Edit|MultiEdit|NotebookEdit|Write");
	assert.equal(merged.hooks.PreToolUse[1].hooks[0].onFailure, "block");
	assert.match(
		await read(repo.path, ".claude/agents/tenet-judge.md"),
		/^---\nname: tenet-judge\ndescription: .+\ntools: Read, Grep, Glob\n---\n/,
	);
	await read(repo.path, ".claude/skills/tenet-work-a-change/SKILL.md");

	const second = await build(repo.path);
	assert.deepEqual(second.wrote, []);
	assert.deepEqual((await build(repo.path, { check: true })).wrote, []);

	await build(repo.path, { remove: true });
	assert.equal(await read(repo.path, settingsPath), userSettings);
	assert.equal(await read(repo.path, ".claude/agents/mine.md"), "mine\n");
	await missing(repo.path, guardPath);
	await missing(repo.path, ".claude/agents/tenet-judge.md");
	await missing(repo.path, ".tenet/claude-code.json");
});

test("a fresh install is removed without leaving settings behind", async (t) => {
	const repo = await project(t);
	await build(repo.path);
	await build(repo.path, { remove: true });
	await missing(repo.path, settingsPath);
	await missing(repo.path, ".claude/skills/tenet-draft-specs/SKILL.md");
});

test("later user edits survive remove", async (t) => {
	const repo = await project(t);
	await build(repo.path);
	const settings = JSON.parse(await read(repo.path, settingsPath));
	settings.model = "mine";
	const own = { matcher: "Bash", hooks: [{ type: "command", command: "later.sh" }] };
	settings.hooks.PreToolUse.push(own);
	await repo.write(settingsPath, JSON.stringify(settings));
	await repo.write(".claude/agents/tenet-builder.md", "edited\n");
	const removed = await build(repo.path, { remove: true });
	assert.deepEqual(JSON.parse(await read(repo.path, settingsPath)), {
		model: "mine",
		hooks: { PreToolUse: [own] },
	});
	assert.deepEqual(removed.kept, [".claude/agents/tenet-builder.md"]);
});

test("a user's own file of the same name is never overwritten or removed", async (t) => {
	const repo = await project(t);
	await repo.write(".claude/agents/tenet-builder.md", "mine\n");
	const result = await build(repo.path);
	assert.deepEqual(result.collisions, [".claude/agents/tenet-builder.md"]);
	await build(repo.path, { remove: true });
	assert.equal(await read(repo.path, ".claude/agents/tenet-builder.md"), "mine\n");
});

test("unusable settings stop the whole install", async (t) => {
	const repo = await project(t);
	for (const content of [
		"{ // comment\n}\n",
		'{"hooks": []}',
		'{"hooks": {"PreToolUse": {}}}',
	]) {
		await repo.write(settingsPath, content);
		await assert.rejects(build(repo.path), { code: "TN-KIT-EDITED" });
		assert.equal(await read(repo.path, settingsPath), content);
		await missing(repo.path, guardPath);
	}
});

test("the capability table claims enforcement only for file tools", async (t) => {
	const repo = await project(t);
	const levels = (rows: { capability: string; level: string }[]) =>
		Object.fromEntries(rows.map((row) => [row.capability, row.level]));
	const on = levels((await build(repo.path)).capabilities);
	assert.equal(on["protected-write-refusal:file-tools"], "enforced");
	assert.equal(on["protected-write-refusal:shell"], "none");
	assert.equal(on["protected-write-refusal:mcp-tools"], "none");
	assert.equal(on.skills, "declared");
	await repo.write(".claude/settings.local.json", '{"disableAllHooks": true}');
	const off = levels((await build(repo.path, { check: true })).capabilities);
	assert.equal(off["protected-write-refusal:file-tools"], "none");
});

test("the command line reaches the target", async (t) => {
	const repo = await project(t);
	const quiet = { write: () => true } as unknown as NodeJS.WritableStream;
	const code = await run(
		["--cwd", repo.path, "--json", "build", "--target", "claude-code"],
		{ stdout: quiet, stderr: quiet },
	);
	assert.equal(code, 0);
	await read(repo.path, guardPath);
});

/** A main checkout and two linked worktrees, each with the installed hook committed. */
async function threeCheckouts(t: { after(fn: () => unknown): void }) {
	const repo = await project(t);
	await build(repo.path);
	repo.git(["add", "-A", "-f"]);
	repo.git(["commit", "-qm", "install"]);
	const linked = [`${repo.path}-one`, `${repo.path}-two`] as const;
	t.after(() => Promise.all(linked.map((tree) => rm(tree, { recursive: true, force: true }))));
	linked.forEach((tree, index) => {
		repo.git(["worktree", "add", "-q", "-b", `side-${index}`, tree]);
	});
	return { repo, checkouts: [repo.path, ...linked] };
}

const writeFrom = (root: string, file: string) =>
	hook(root, call(root, "Write", { file_path: file, content: "x" })).status;

test("every checkout guards every other checkout of the repository", async (t) => {
	const { checkouts } = await threeCheckouts(t);
	for (const root of checkouts) {
		for (const tree of checkouts) {
			const where = `${path.basename(root)} -> ${path.basename(tree)}`;
			assert.equal(writeFrom(root, path.join(tree, "tenet.yaml")), 2, where);
			assert.equal(writeFrom(root, path.join(tree, "secure", "new.txt")), 2, where);
			assert.equal(writeFrom(root, path.join(tree, "src", "a.ts")), 0, where);
		}
	}
});

test("another repository is left alone", async (t) => {
	const { checkouts } = await threeCheckouts(t);
	const other = await tmpRepo("claude-code-other");
	t.after(() => rm(other.path, { recursive: true, force: true }));
	for (const root of checkouts) {
		assert.equal(writeFrom(root, path.join(other.path, "tenet.yaml")), 0, root);
	}
});

test("a Git directory that cannot be resolved refuses protected-looking paths", async (t) => {
	const { repo, checkouts } = await threeCheckouts(t);
	const [main, one, two] = checkouts as [string, string, string];
	const broken = [
		"not a pointer\n",
		`gitdir: ${path.join(repo.path, "nowhere")}\n`,
		`gitdir: ${"x".repeat(5000)}\n`,
	];
	for (const content of broken) {
		await rm(path.join(one, ".git"), { force: true });
		await writeFile(path.join(one, ".git"), content);
		const label = content.slice(0, 40);
		for (const tree of [main, two]) {
			assert.equal(writeFrom(one, path.join(tree, "tenet.yaml")), 2, label);
			assert.equal(writeFrom(one, path.join(tree, "src", "a.ts")), 0, label);
		}
		// Seen from a good checkout, the damaged one is still guarded.
		assert.equal(writeFrom(main, path.join(one, "tenet.yaml")), 2, label);
	}
});

test("remove after an edit keeps values and order, and says so", async (t) => {
	const repo = await project(t);
	await repo.write(settingsPath, userSettings);
	await build(repo.path);
	const installed = await read(repo.path, settingsPath);
	const added = `"env" :   {"z": "1", "10": "2", "2": "3"},\n    "permissions"`;
	const later = `\n            { "matcher":"Read",  "hooks":[{"type":"command","command":"later.sh"}] },`;
	const edited = installed
		.replace('"permissions"', added)
		.replace('"PreToolUse": [', `"PreToolUse": [${later}`);
	assert.notEqual(edited, installed);
	await repo.write(settingsPath, edited);
	const result = await build(repo.path, { remove: true });
	assert.equal(result.notices.length, 1);
	assert.match(result.notices[0] ?? "", /^\.claude\/settings\.json was edited after installation[^\n]*$/);
	const after = await read(repo.path, settingsPath);
	// The person's text survives, so key order does too, numeric keys included.
	assert.ok(after.includes(added), after);
	assert.ok(after.includes(later), after);
	assert.ok(!after.includes("tenet-protect"), after);
	assert.deepEqual(
		JSON.parse(after).hooks.PreToolUse.map((group: { matcher: string }) => group.matcher),
		["Read", "Bash"],
	);
});

test("remove takes out only our hook from a group a person added to", async (t) => {
	const repo = await project(t);
	await build(repo.path);
	const installed = await read(repo.path, settingsPath);
	const mine = `{"type": "command",    "command": "mine.sh"}`;
	await repo.write(settingsPath, installed.replace(/"hooks": \[\r?\n(\s*)\{/, `"hooks": [\n$1${mine},\n$1{`));
	await build(repo.path, { remove: true });
	const after = await read(repo.path, settingsPath);
	assert.ok(after.includes(mine), after);
	assert.ok(!after.includes("tenet-protect"), after);
	assert.equal(JSON.parse(after).hooks.PreToolUse[0].hooks.length, 1);
});

test("the command line prints the notice only after an edit", async (t) => {
	const repo = await project(t);
	const remove = async (edit: boolean, json: boolean) => {
		await repo.write(settingsPath, userSettings);
		await build(repo.path);
		if (edit) await repo.write(settingsPath, (await read(repo.path, settingsPath)).replace('"permissions"', '"model": "m",\n    "permissions"'));
		let out = "";
		const stream = { write: (chunk: string) => { out += chunk; return true; } } as unknown as NodeJS.WritableStream;
		const code = await run(
			["--cwd", repo.path, ...(json ? ["--json"] : []), "build", "--target", "claude-code", "--remove"],
			{ stdout: stream, stderr: stream },
		);
		assert.equal(code, 0, out);
		return out;
	};
	assert.match(await remove(true, false), /^\.claude\/settings\.json was edited after installation[^\n]*$/m);
	const parsed = JSON.parse(await remove(true, true));
	assert.match(parsed.result.notices[0], /settings\.json was edited after installation/);
	assert.doesNotMatch(await remove(false, false), /edited after installation/);
	assert.equal(await read(repo.path, settingsPath), userSettings);
});
