import assert from "node:assert/strict";
import { cp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
	buildAgentsMd,
	renderAgentsMdBlock,
	skillList,
} from "../../dist/bindings/agents-md.js";
import { run } from "../../dist/cli.js";
import { sha256Text } from "../../dist/core/hash.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const kitPath = path.resolve("kit");
const skillPath = ".agents/skills/tenet-draft-specs/SKILL.md";
const installed = {
	command: "npx",
	args: ["-y", "@vedprakash-m/tenet@0.2.0", "mcp"],
};

async function bindingRepository() {
	const repo = await tmpRepo("agents-md-binding");
	await cp(kitPath, path.join(repo.path, "kit"), { recursive: true });
	const agentsBlock = await renderAgentsMdBlock(kitPath, "0.2.0", {
		kind: "node:test",
	});
	const skill = `${(
		await readFile(
			path.join(kitPath, "skills", "draft-specs", "SKILL.md"),
			"utf8",
		)
	).replace(/\n+$/, "")}\n`;
	await repo.write("AGENTS.md", `# Project\n\n${agentsBlock}`);
	await repo.write(skillPath, skill);
	await repo.write(
		".mcp.json",
		JSON.stringify(
			{
				mcpServers: { tenet: installed, other: { command: "other" } },
			},
			null,
			2,
		) + "\n",
	);
	await repo.write(
		".tenet/manifest.json",
		JSON.stringify(
			{
				schema_version: 1,
				version: "0.2.0",
				created: [
					{
						path: skillPath,
						sha256: sha256Text(Buffer.from(skill, "utf8")),
					},
				],
				blocks: [
					{
						path: "AGENTS.md",
						kind: "markdown",
						marker: "<!-- tenet:begin v0.2.0 -->",
					},
				],
				keys: [
					{
						path: ".mcp.json",
						pointer: "/mcpServers/tenet",
						previous: null,
						installed,
					},
				],
			},
			null,
			2,
		) + "\n",
	);
	await repo.write(
		"package.json",
		JSON.stringify(
			{
				scripts: { test: "node --test" },
			},
			null,
			2,
		) + "\n",
	);
	await repo.write(
		"tenet.yaml",
		"standard: 0.2.0-alpha.0\nkit_path: kit\nlevel: observe\n",
	);
	return repo;
}

test("agents-md build is idempotent and preserves unrelated MCP settings", async () => {
	const repo = await bindingRepository();
	try {
		const first = await buildAgentsMd({ cwd: repo.path, kitPath });
		assert.deepEqual(first.wrote, []);
		assert.ok(first.unchanged.includes("AGENTS.md"));
		assert.ok(
			first.capabilities.some(
				(row) =>
					row.host === "agents" &&
					row.capability === "instructions" &&
					row.level === "declared",
			),
		);
		assert.ok(
			first.capabilities.some(
				(row) =>
					row.capability === "protected-write-refusal" && row.level === "none",
			),
		);

		const mcpFile = path.join(repo.path, ".mcp.json");
		const mcp = JSON.parse(await readFile(mcpFile, "utf8")) as {
			mcpServers: Record<string, unknown>;
		};
		mcp.mcpServers.tenet = { command: "wrong" };
		await repo.write(".mcp.json", JSON.stringify(mcp, null, 4) + "\n");
		const repaired = await buildAgentsMd({ cwd: repo.path, kitPath });
		assert.deepEqual(repaired.wrote, [".mcp.json"]);
		const restored = JSON.parse(await readFile(mcpFile, "utf8")) as {
			mcpServers: Record<string, unknown>;
		};
		assert.deepEqual(restored.mcpServers.tenet, installed);
		assert.deepEqual(restored.mcpServers.other, { command: "other" });
		assert.deepEqual(
			(await buildAgentsMd({ cwd: repo.path, kitPath })).wrote,
			[],
		);
	} finally {
		await repo.cleanup();
	}
});

test("check reports drift without writing", async () => {
	const repo = await bindingRepository();
	try {
		const before = await readFile(path.join(repo.path, ".mcp.json"), "utf8");
		const mcp = JSON.parse(before) as { mcpServers: Record<string, unknown> };
		mcp.mcpServers.tenet = { command: "wrong" };
		await repo.write(".mcp.json", JSON.stringify(mcp, null, 2) + "\n");
		const drifted = await readFile(path.join(repo.path, ".mcp.json"), "utf8");
		const result = await buildAgentsMd({
			cwd: repo.path,
			kitPath,
			check: true,
		});
		assert.deepEqual(result.wrote, [".mcp.json"]);
		assert.equal(
			await readFile(path.join(repo.path, ".mcp.json"), "utf8"),
			drifted,
		);
	} finally {
		await repo.cleanup();
	}
});

test("an unmanaged destination is a collision and an edited managed block is refused", async () => {
	const repo = await bindingRepository();
	try {
		await repo.write("CLAUDE.md", "# User instructions\n");
		const collision = await buildAgentsMd({
			cwd: repo.path,
			kitPath,
			check: true,
		});
		assert.ok(collision.collisions.includes("CLAUDE.md"));

		const agents = await readFile(path.join(repo.path, "AGENTS.md"), "utf8");
		await repo.write(
			"AGENTS.md",
			agents.replace("<!-- tenet:end -->", "Hand edit\n<!-- tenet:end -->"),
		);
		await assert.rejects(
			buildAgentsMd({ cwd: repo.path, kitPath }),
			(error: unknown) => (error as { code?: string }).code === "TN-KIT-EDITED",
		);
	} finally {
		await repo.cleanup();
	}
});

test("skill list shows a project override and honors host filtering", async () => {
	const repo = await bindingRepository();
	try {
		await repo.write(
			".tenet/skills/draft-specs/SKILL.md",
			"# Project draft specs\n",
		);
		const listed = await skillList({ cwd: repo.path, kitPath });
		const project = listed.skills.find(
			(skill) => skill.name === "draft-specs" && skill.source === "project",
		);
		const kit = listed.skills.find(
			(skill) => skill.name === "draft-specs" && skill.source === "kit",
		);
		assert.equal(project?.overrides, kit?.digest);
		assert.deepEqual(
			(await skillList({ cwd: repo.path, kitPath, host: "copilot" })).skills,
			[],
		);
		assert.ok(
			(
				await skillList({ cwd: repo.path, kitPath, host: "claude" })
			).skills.every((skill) =>
				["draft-specs", "review-with-findings", "work-a-change"].includes(
					skill.name,
				),
			),
		);
	} finally {
		await repo.cleanup();
	}
});

test("agents-md always uses the kit skill and reports an unused project override", async () => {
	const repo = await bindingRepository();
	try {
		const override = "# Project draft specs\n\nUse the project definition.\n";
		await repo.write(".tenet/skills/draft-specs/SKILL.md", override);
		const manifestPath = path.join(repo.path, ".tenet/manifest.json");
		const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
			created: Array<{ path: string; sha256: string }>;
		};
		const skill = manifest.created.find((entry) => entry.path === skillPath);
		assert.ok(skill);
		skill.sha256 = sha256Text(Buffer.from(override, "utf8"));
		await repo.write(
			".tenet/manifest.json",
			`${JSON.stringify(manifest, null, 2)}\n`,
		);
		const built = await buildAgentsMd({ cwd: repo.path, kitPath });
		const kitContent = `${(
			await readFile(path.join(kitPath, "skills/draft-specs/SKILL.md"), "utf8")
		)
			.replace(/\r\n/g, "\n")
			.replace(/\n+$/, "")}\n`;
		assert.equal(
			await readFile(path.join(repo.path, skillPath), "utf8"),
			kitContent,
		);
		assert.ok(built.collisions.includes(".tenet/skills/draft-specs/SKILL.md"));
		let stdout = "";
		let stderr = "";
		const exit = await run(
			["--json", "build", "--target", "agents-md"],
			{
				cwd: repo.path,
				stdout: { write: (text) => { stdout += String(text); } },
				stderr: { write: (text) => { stderr += String(text); } },
			},
		);
		assert.equal(exit, 0, `${stderr}${stdout}`);
		const envelope = JSON.parse(stdout) as {
			errors: Array<{ rule: string | null; file: string | null; message: string }>;
		};
		assert.ok(
			envelope.errors.some(
				(finding) =>
					finding.rule === "R2-D11.6" &&
					finding.file === ".tenet/skills/draft-specs/SKILL.md" &&
					/was not used/.test(finding.message),
			),
			stdout,
		);

		const missing = await buildAgentsMd({
			cwd: repo.path,
			kitPath,
			check: true,
		});
		assert.ok(
			missing.collisions.includes(".tenet/skills/draft-specs/SKILL.md"),
		);
		assert.equal(
			await readFile(path.join(repo.path, skillPath), "utf8"),
			kitContent,
		);

		const projectSkill = path.join(
			repo.path,
			".tenet/skills/draft-specs/SKILL.md",
		);
		await rm(path.dirname(projectSkill), { recursive: true });
		const noOverride = await buildAgentsMd({
			cwd: repo.path,
			kitPath,
			check: true,
		});
		assert.deepEqual(noOverride.collisions, []);
	} finally {
		await repo.cleanup();
	}
});
