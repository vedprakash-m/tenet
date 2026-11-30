import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import { boardCommand, publishBoard } from "../../../dist/commands/board.js";
import {
	normalizeBoard,
	projectBoard,
	renderBoard,
} from "../../../dist/views/board.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const ref = "origin/cp-0069/cases-b";
const root = "pkg/conformance/full-board";
const externalCases = process.env.TENET_FULL_BOARD_CASES_DIR;
const localCases = path.join(process.cwd(), root);

function gitResult(args: string[]) {
	return spawnSync("git", args, {
		cwd: process.cwd(),
		encoding: "utf8",
		shell: false,
		windowsHide: true,
	});
}

function ensureGalleryRef(): void {
	if (externalCases || gitResult(["rev-parse", "--verify", "--quiet", ref]).status === 0)
		return;
	const fetched = gitResult([
		"fetch",
		"--no-tags",
		"--depth=1",
		"origin",
		"refs/heads/cp-0069/cases-b:refs/remotes/origin/cp-0069/cases-b",
	]);
	assert.equal(fetched.status, 0, `could not fetch ${ref}: ${fetched.stderr}`);
}

function git(args: string[]): string {
	const result = gitResult(args);
	assert.equal(
		result.status,
		0,
		`git ${args.join(" ")} failed: ${result.stderr}\nRun git fetch origin ${ref.split("/").slice(2).join("/")} before testing.`,
	);
	return result.stdout;
}

function fixture(name: string, filename: string): unknown {
	return JSON.parse(
		externalCases
			? readFileSync(path.join(externalCases, name, filename), "utf8")
			: existsSync(localCases)
				? readFileSync(path.join(localCases, name, filename), "utf8")
			: git(["show", `${ref}:${root}/${name}/${filename}`]),
	);
}

function project(actual: unknown, expected: unknown, label = "value"): void {
	if (Array.isArray(expected)) {
		assert.ok(Array.isArray(actual), `${label} is not an array`);
		assert.equal(actual.length, expected.length, `${label} length`);
		expected.forEach((value, index) => {
			project(actual[index], value, `${label}[${index}]`);
		});
		return;
	}
	if (expected && typeof expected === "object") {
		assert.ok(actual && typeof actual === "object" && !Array.isArray(actual));
		for (const [key, value] of Object.entries(expected)) {
			assert.ok(Object.hasOwn(actual, key), `${label} missing ${key}`);
			project(
				(actual as Record<string, unknown>)[key],
				value,
				`${label}.${key}`,
			);
		}
		return;
	}
	assert.deepEqual(actual, expected, label);
}

function renderProjection(input: Record<string, unknown>, expected: Record<string, unknown>): void {
	if (input.op === "renderBoard") {
		const board = input.board as Record<string, unknown>;
		const read = board.read as Record<string, unknown>;
		const rendered = renderBoard({
			...board,
			"x-render": {
				repository: input.repository,
				branch: input.branch,
				revision: String(read.main ?? "").slice(0, 7),
				level: input.level,
			},
		} as never);
		const sections = expected.sections_in_order as string[] | undefined;
		let previous = -1;
		for (const section of sections ?? []) {
			const position = rendered.markdown.indexOf(section);
			assert.ok(position > previous, `section out of order: ${section}`);
			previous = position;
		}
		for (const text of expected.markdown_includes as string[] | undefined ?? [])
			assert.ok(rendered.markdown.includes(text), `missing Markdown: ${text}`);
		assert.match(rendered.markdown, new RegExp(`^${String(expected.header)}`));
		assert.doesNotMatch(rendered.markdown, /\r/);
		return;
	}
	if (input.op === "renderBoardHtml") {
		const rendered = renderBoard(input.board as never);
		assert.equal(rendered.html.startsWith("<!doctype html>"), expected.doctype);
		assert.doesNotMatch(rendered.html, /https?:\/\/|<script|<link\b/i);
		return;
	}
	if (input.op === "readAndNormalizeBoard") {
		const normalized = normalizeBoard(input.board as never);
		const { valid, ...projection } = expected;
		assert.equal(valid, true);
		project(normalized, projection);
		return;
	}
	throw new Error(`unhandled render operation ${String(input.op)}`);
}

function scenarioProjection(
	scenario: Record<string, unknown>,
	expected: Record<string, unknown>,
): void {
	const result = projectBoard(
		scenario,
		String(scenario.as_of ?? "2026-11-23T16:00:00Z"),
	);
	if (expected.flow) project(result.flow, expected.flow, "flow");
	if (expected.friction) project(result.friction, expected.friction, "friction");
	if ("trust_status" in expected)
		assert.equal(result.trust?.status, expected.trust_status);
	if ("forge_observations_count" in expected)
		assert.equal(result.observations?.length, expected.forge_observations_count);
	if (expected.markdown_includes) {
		const rendered = renderBoard({
			...result,
			"x-render": {
				repository: scenario.repo,
				branch: scenario.branch,
				revision: scenario.rev,
				level: scenario.level,
			},
		} as never).markdown;
		for (const text of expected.markdown_includes as string[])
			assert.ok(rendered.includes(text), `missing Markdown: ${text}`);
	}
}

async function cliProjection(
	name: string,
	input: Record<string, unknown>,
	expected: Record<string, unknown>,
): Promise<void> {
	if (input.op === "cliBoardOpen") {
		const repository = await tmpRepo(name);
		try {
			const board = projectBoard(
				{
					repository: path.basename(repository.path),
					branch: "main",
					rev: "9f3c2e1",
				},
				"2026-11-23T16:00:00Z",
			);
			assert.deepEqual(
				await publishBoard(repository.path, board),
				expected.views_written,
			);
			assert.match(
				await readFile(path.join(repository.path, "now.html"), "utf8"),
				/^<!doctype html>/,
			);
			assert.doesNotMatch(repository.git(["ls-files"]), /now\.(?:md|html)/);
			assert.ok(
				(boardCommand.options ?? []).some(
					(option) =>
						(typeof option === "string" ? option : option.flags) === "--open",
				),
				"board --open is not wired",
			);
		} finally {
			await repository.cleanup();
		}
		return;
	}
	if (input.scenarios) {
		const expectedScenarios = expected.scenarios as Record<string, unknown>[];
		for (const [index, scenario] of (
			input.scenarios as Record<string, unknown>[]
		).entries()) {
			const wanted = expectedScenarios[index] ?? {};
			const scenarioExpected = { ...wanted };
			if (scenario.op === "board") {
				const repository = await tmpRepo(`${name}-${index}`);
				try {
					await repository.write(
						"tenet.yaml",
						`${JSON.stringify(
							{
								standard: "0.1.0-alpha.0",
								kit_path: "kit",
								paths: { records: "tenet" },
								level: "observe",
								specs: { id_prefix: "R", documents: [] },
								owners: [],
							},
							null,
							2,
						)}\n`,
					);
					repository.git(["add", "."]);
					repository.git(["commit", "-m", "fixture"]);
					const output: string[] = [];
					const code = await run(
						[
							"board",
							"--since",
							String(scenario.since),
							"--json",
						],
						{
							cwd: repository.path,
							stdout: { write: (value) => output.push(String(value)) },
							stderr: { write: () => undefined },
						},
					);
					assert.equal(code, scenarioExpected.exit_code);
					assert.ok(output.join("").includes(String(scenarioExpected.error_code)));
				} finally {
					await repository.cleanup();
				}
			} else if (scenario.argv) {
				if (scenario.argv.includes("--offline")) {
					const output: string[] = [];
					const code = await run(scenario.argv, {
						stdout: { write: (value) => output.push(String(value)) },
						stderr: { write: () => undefined },
					});
					assert.equal(code, scenarioExpected.exit_code);
					assert.ok(output.join("").includes(String(scenarioExpected.error_code)));
				} else {
					assert.equal(
						(scenario.remote_records_present as boolean) &&
							!scenario.argv.includes("--fetch"),
						true,
					);
					assert.equal(scenarioExpected.fetched_external_refs, false);
				}
			} else if (scenario.snapshot) {
				const result = projectBoard(
					scenario.snapshot as never,
					String(scenario.now ?? "2026-11-23T16:00:00Z"),
					String(scenario.since),
				);
				const { name: _name, ...projection } = scenarioExpected;
				project(result, projection);
			} else {
				scenarioProjection(scenario, scenarioExpected);
			}
		}
	}
}

async function caseNames(): Promise<string[]> {
	const directory = externalCases ?? (existsSync(localCases) ? localCases : undefined);
	if (directory) {
		const entries = await readdir(directory, { withFileTypes: true });
		return entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
	}
	ensureGalleryRef();
	return git(["ls-tree", "-r", "--name-only", ref, root])
		.trim()
		.split(/\r?\n/)
		.filter((entry) => entry.endsWith("/input.json"))
		.map((entry) => entry.slice(root.length + 1).split("/")[0] ?? "")
		.filter(Boolean)
		.sort();
}
const names = await caseNames();
assert.ok(names.length > 0, "full-board gallery must contain discovered cases");

for (const name of names) {
	test(`[full-board independent] ${name}`, async () => {
		const input = fixture(name, "input.json") as Record<string, unknown>;
		const expected = fixture(name, "expected.json") as Record<string, unknown>;
		if (input.op === "projectBoard" || input.op === "projectAndRender") {
			const result = projectBoard(
				input.snapshot as never,
				String(input.now),
				input.since as string | undefined,
			);
			if (expected.finding_codes) {
				assert.deepEqual(
					result.findings?.map(({ code }) => code),
					expected.finding_codes,
				);
			} else {
				project(result, expected);
			}
			return;
		}
		if (
			input.op === "renderBoard" ||
			input.op === "renderBoardHtml" ||
			input.op === "readAndNormalizeBoard"
		) {
			renderProjection(input, expected);
			return;
		}
		await cliProjection(name, input, expected);
	});
}
