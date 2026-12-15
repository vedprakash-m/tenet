import assert from "node:assert/strict";
import test from "node:test";
import {
	documentedNewProjectCommands,
	hasNoFindings,
} from "../../scripts/quick-start/prove.mjs";

test("the documented new-project journey initializes before its first commit", async () => {
	const commands = await documentedNewProjectCommands();
	const init = commands.indexOf("tenet init --yes --offline");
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
