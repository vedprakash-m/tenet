import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	documentedNewProjectCommands,
	hasNoFindings,
	kitDigest,
} from "../../scripts/quick-start/prove.mjs";

test("the documented new-project journey initializes before its first commit", async () => {
	const commands = await documentedNewProjectCommands();
	const init = commands.indexOf("tenet init");
	const commit = commands.indexOf('git commit -m "Start project"');
	assert.ok(init >= 0, "the journey must initialize Tenet");
	assert.ok(commit > init, "Tenet must initialize before the first commit");
	assert.equal(commands.at(-1), "tenet check");
});

test("the documented new-project journey requires zero findings", () => {
	assert.equal(hasNoFindings("Check: 0 errors · 0 warnings · 0 advises\n"), true);
	assert.equal(hasNoFindings("Check: 0 errors · 1 warning · 0 advises\n"), false);
	assert.equal(hasNoFindings("Check: 0 errors · 0 warnings · 1 advise\n"), false);
});

test("quick-start kit digest converts line endings before hashing", async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "tenet-quick-kit-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const filename = path.join(root, "example.txt");
	await writeFile(filename, "first\r\nsecond\r");
	const crlf = await kitDigest(root);
	await writeFile(filename, "first\nsecond\n");
	assert.equal(await kitDigest(root), crlf);
});
