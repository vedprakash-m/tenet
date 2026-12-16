import assert from "node:assert/strict";
import test from "node:test";
import {
	documentedExistingRepositoryCommands,
	documentedNewProjectCommands,
	firstUsefulFinding,
	hasNoFindings,
	timingSummary,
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

test("both journeys document plain init and the existing journey reaches onboarding", async () => {
	assert.ok((await documentedNewProjectCommands()).includes("tenet init"));
	assert.deepEqual(await documentedExistingRepositoryCommands(), [
		"npm install --global ./vedprakash-m-tenet-<version>.tgz",
		"tenet --version",
		"tenet init",
		"git add -A",
		'git commit -m "Set up Tenet"',
		"tenet onboard --inventory-only",
	]);
});

test("timing records the first useful finding and fails above ten minutes", () => {
	assert.equal(firstUsefulFinding("First findings: none\nFirst findings: 2 total (missing)\n"), "2 total (missing)");
	assert.equal(firstUsefulFinding("First findings: 0 total (missing)\n"), null);
	assert.equal(firstUsefulFinding("First findings: none\nWorking tree has uncommitted changes.\n"), null);
	assert.deepEqual(timingSummary("existing", 599, 600), {
		journey: "existing",
		first_useful_finding_seconds: 599,
		journey_seconds: 600,
	});

	assert.throws(() => timingSummary("existing", 601, 602), /limit 600s/);
	assert.throws(() => timingSummary("existing", 590, 601), /limit 600s/);
	assert.throws(() => timingSummary("existing", null, 5), /useful finding/);
});

