import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { boardCommand } from "../../../dist/commands/board.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

async function board(cwd: string) {
	return boardCommand.run({ args: [], options: { "--durability": true }, cwd, json: true, quiet: false, verbose: false,
		offline: false, stdin: process.stdin, stdout: { write: () => undefined }, stderr: { write: () => undefined },
		now: () => new Date("2026-12-08T12:00:00Z") });
}

test("CP0060-REBUILD: the board does not write an unused durability snapshot", async (t) => {
	const repo = await tmpRepo("durability-no-snapshot");
	t.after(repo.cleanup);
	await repo.write("src/a.ts", "one\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
	const result = await board(repo.path);
	assert.ok(result && typeof result === "object" && "result" in result);
	await assert.rejects(readFile(path.join(repo.path, ".tenet", "durability-state.json")), { code: "ENOENT" });
});

test("CP0060-REBUILD: a snapshot path conflict cannot suppress the board view", async (t) => {
	const repo = await tmpRepo("durability-snapshot-conflict");
	t.after(repo.cleanup);
	await repo.write("src/a.ts", "one\n"); repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
	const snapshot = path.join(repo.path, ".tenet", "durability-state.json");
	await mkdir(snapshot, { recursive: true });
	const result = await board(repo.path);
	assert.ok(result && typeof result === "object" && "result" in result);
	assert.equal("findings" in result, false);
});
