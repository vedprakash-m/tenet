import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../..",
);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const build = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
	cwd: root,
	encoding: "utf8",
	shell: process.platform === "win32",
});
assert.equal(build.status, 0, build.stdout + build.stderr);

const { claudeCodeAdapter, parseClaudeOutput } = await import(
	"../../runner/dist/adapters/claude-code.js"
);
const { copilotCliAdapter, parseCopilotOutput } = await import(
	"../../runner/dist/adapters/copilot-cli.js"
);
const { commandAdapter } = await import(
	"../../runner/dist/adapters/command.js"
);

test("named adapter capability declarations do not overclaim isolation", () => {
	for (const adapter of [claudeCodeAdapter(), copilotCliAdapter()]) {
		assert.deepEqual(Object.keys(adapter.capabilities()).sort(), [
			"cancel",
			"cost",
			"headless",
			"network_restriction",
			"path_restriction",
			"structured_output",
			"tool_isolation",
			"usage",
		]);
		assert.equal(adapter.capabilities().headless, "enforced");
		assert.equal(adapter.capabilities().structured_output, "enforced");
		assert.equal(adapter.capabilities().network_restriction, "none");
		assert.equal(adapter.capabilities().path_restriction, "declared");
		assert.equal(adapter.capabilities().tool_isolation, "declared");
		assert.equal(adapter.capabilities().cancel, "declared");
		for (const method of [
			"installed",
			"version",
			"start",
			"status",
			"cancel",
			"result",
		]) {
			assert.equal(typeof Reflect.get(adapter, method), "function");
		}
	}
	assert.equal(
		commandAdapter({ argv: [] }).capabilities().headless,
		"declared",
	);
	assert.equal(
		commandAdapter({ argv: [] }).capabilities().network_restriction,
		"none",
	);
});

test("named adapters expose malformed and missing structured output as errors", async () => {
	const workdir = await mkdtemp(
		path.join(os.tmpdir(), "tenet-adapter-contract-"),
	);
	try {
		assert.throws(() => parseClaudeOutput("not-json", 0, []), SyntaxError);
		assert.throws(() => parseClaudeOutput("[]", 0, []), /must be an object/);
		assert.throws(
			() => parseCopilotOutput("not-json", 0, workdir),
			SyntaxError,
		);
		assert.throws(
			() => parseCopilotOutput('{"type":"assistant.message"}', 0, workdir),
			/no result event/,
		);
	} finally {
		await rm(workdir, { recursive: true, force: true });
	}
});

test("named adapters refuse malformed evidence rather than silently dropping it", async () => {
	const workdir = await mkdtemp(path.join(os.tmpdir(), "tenet-adapter-evidence-"));
	try {
		for (const evidence of ["prose", null, {}]) {
			assert.throws(() => parseClaudeOutput(JSON.stringify({ result: "done", evidence }), 0, []), /evidence must be an array/);
			const event = JSON.stringify({ type: "assistant.message", data: { phase: "final_answer", content: "done", evidence } });
			assert.throws(() => parseCopilotOutput(`${event}\n{"type":"result","exitCode":0}`, 0, workdir), /evidence must be an array/);
		}
		assert.deepEqual(parseClaudeOutput(JSON.stringify({ result: "done", evidence: ["case"] }), 0, []).output.evidence, ["case"]);
		const event = JSON.stringify({ type: "assistant.message", data: { phase: "final_answer", content: "done", evidence: ["case"] } });
		assert.deepEqual(parseCopilotOutput(`${event}\n{"type":"result","exitCode":0}`, 0, workdir).output.evidence, ["case"]);
	} finally {
		await rm(workdir, { recursive: true, force: true });
	}
});

test("named adapters preserve typed judge payloads", async () => {
	const workdir = await mkdtemp(path.join(os.tmpdir(), "tenet-adapter-judge-"));
	try {
		const judge = { judged_commit: "a".repeat(40), judged_tree: "b".repeat(40), verdict: "accept", findings: [] };
		assert.deepEqual(parseClaudeOutput(JSON.stringify({ result: "done", "x-judge": judge }), 0, []).output["x-judge"], judge);
		const event = JSON.stringify({ type: "assistant.message", data: { phase: "final_answer", content: "done", "x-judge": judge } });
		assert.deepEqual(parseCopilotOutput(`${event}\n{"type":"result","exitCode":0}`, 0, workdir).output["x-judge"], judge);
	} finally {
		await rm(workdir, { recursive: true, force: true });
	}
});

test("named adapters preserve known and explicitly unknown usage", async () => {
	const workdir = await mkdtemp(path.join(os.tmpdir(), "tenet-adapter-usage-"));
	try {
		const claude = parseClaudeOutput(
			JSON.stringify({
				result: "done",
				total_cost_usd: 2.5,
				usage: { input_tokens: 3, output_tokens: 4 },
			}),
			0,
			[],
		);
		assert.deepEqual(claude.status.usage, {
			input_tokens: 3,
			output_tokens: 4,
			cost: { amount: 2.5, unit: "USD", status: "known" },
		});
		assert.deepEqual(parseClaudeOutput("{}", 1, []).status, {
			state: "failed",
			exit_code: 1,
			usage: { cost: { amount: null, unit: null, status: "unknown" } },
		});
		const copilot = parseCopilotOutput(
			JSON.stringify({
				type: "result",
				exitCode: 0,
				usage: { premiumRequests: 2 },
			}),
			0,
			workdir,
		);
		assert.deepEqual(copilot.status.usage, {
			cost: { amount: 2, unit: "premium-request", status: "known" },
		});
		assert.deepEqual(
			parseCopilotOutput('{"type":"result"}', 1, workdir).status,
			{
				state: "failed",
				exit_code: 1,
				usage: { cost: { amount: null, unit: null, status: "unknown" } },
			},
		);
	} finally {
		await rm(workdir, { recursive: true, force: true });
	}
});

test("Copilot receipts are hashes and never escape the worktree", async () => {
	const workdir = await mkdtemp(path.join(os.tmpdir(), "tenet-adapter-paths-"));
	try {
		const file = path.join(workdir, "candidate.txt");
		await writeFile(file, "candidate");
		const digest = createHash("sha256").update("candidate").digest("hex");
		const output = (files: string[]) =>
			JSON.stringify({
				type: "result",
				exitCode: 0,
				usage: { codeChanges: { filesModified: files } },
			});
		assert.deepEqual(
			parseCopilotOutput(output(["candidate.txt"]), 0, workdir).output.outputs,
			[`candidate.txt@sha256:${digest}`],
		);
		assert.deepEqual(
			parseCopilotOutput(output(["missing.txt"]), 0, workdir).output.outputs,
			[],
		);
		assert.throws(
			() => parseCopilotOutput(output(["../outside.txt"]), 0, workdir),
			/outside its worktree/,
		);
		assert.throws(
			() =>
				parseCopilotOutput(
					output([path.resolve(workdir, "..", "outside.txt")]),
					0,
					workdir,
				),
			/outside its worktree/,
		);
	} finally {
		await rm(workdir, { recursive: true, force: true });
	}
});
