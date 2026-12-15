import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parse } from "yaml";

test("package metadata keeps the CP-0005 public surface exact", async () => {
	const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
		bin: unknown;
		dependencies: Record<string, string>;
		exports: unknown;
		files: string[];
		license: string;
	};
	assert.equal(manifest.license, "Apache-2.0");
	assert.deepEqual(manifest.bin, { tenet: "dist/cli.js" });
	assert.deepEqual(manifest.exports, {
		".": "./dist/sdk.js",
		"./migrations": "./pkg/migrations/index.js",
	});
	assert.deepEqual(manifest.files, [
		"dist",
		"kit",
		"pkg/migrations",
		"pkg/conformance/alg-02",
		"pkg/conformance/alg-03",
		"pkg/conformance/alg-04",
		"pkg/conformance/alg-08",
		"pkg/conformance/alg-09",
		"pkg/conformance/alg-10",
		"pkg/conformance/alg-11",
		"pkg/conformance/alg-14",
		"pkg/conformance/board",
		"pkg/conformance/card",
		"pkg/conformance/check",
		"pkg/conformance/install",
		"pkg/conformance/scenarios",
	]);
	assert.deepEqual(Object.keys(manifest.dependencies).sort(), [
		"ajv",
		"ajv-formats",
		"commander",
		"fast-xml-parser",
		"picomatch",
		"yaml",
	]);
});

test("release workflow runs the packed package checks against the same artifact on all platforms", async () => {
	const workflow = parse(await readFile(".github/workflows/release.yml", "utf8"));
	const build = workflow.jobs.package;
	const journey = workflow.jobs["packed-journey"];
	assert.equal(journey.needs, "package");
	assert.deepEqual(journey.strategy.matrix.os, [
		"ubuntu-latest",
		"windows-latest",
		"macos-latest",
	]);
	assert.equal(journey["runs-on"], `\${{ matrix.os }}`);

	const buildTest = build.steps.find(
		(step: { run?: string }) => step.run === "npm test",
	);
	const pack = build.steps.find(({ run }: { run?: string }) =>
		run?.startsWith("npm run pack:release --"),
	);
	const upload = build.steps.find((step: { uses?: string }) =>
		step.uses?.startsWith("actions/upload-artifact@"),
	);
	const download = journey.steps.find((step: { uses?: string }) =>
		step.uses?.startsWith("actions/download-artifact@"),
	);
	const journeyTest = journey.steps.find((step: { run?: string }) =>
		step.run?.endsWith("--test test/release/packed.test.ts"),
	);
	assert.ok(buildTest && pack && upload && download && journeyTest);
	assert.equal(upload.with.name, "tenet-release-package");
	assert.equal(download.with.name, upload.with.name);
	assert.equal(upload.with.path, "${{" + " runner.temp }}/tenet-package/");
	assert.equal(download.with.path, upload.with.path.replace(/\/$/, ""));
	assert.match(pack.run, /--destination "\$RUNNER_TEMP\/tenet-package"$/);
	assert.doesNotMatch(pack.run, /--runner\b/);
	assert.equal(journeyTest.env.TENET_RELEASE_PACKED_DIR, download.with.path);
	assert.ok(journey.steps.some(({ run }: { run?: string }) => run?.startsWith("npm run prove:release --")));
	assert.ok(journey.steps.some(({ run }: { run?: string }) => run?.includes("npm run prove:quick-start --")));
	assert.equal(workflow.jobs.publish.needs, "packed-journey");
});

test("release groundwork packs and proves one core and runner pair on all platforms", async () => {
	const workflow = parse(
		await readFile(".github/workflows/release-groundwork.yml", "utf8"),
	);
	assert.deepEqual(workflow.on.push.branches, ["main"]);
	assert.ok(Object.hasOwn(workflow.on, "pull_request"));
	assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
	const build = workflow.jobs.pack;
	const journey = workflow.jobs.prove;
	assert.equal(journey.needs, "pack");
	assert.deepEqual(journey.strategy.matrix.os, [
		"ubuntu-latest",
		"windows-latest",
		"macos-latest",
	]);
	assert.equal(journey["runs-on"], `\${{ matrix.os }}`);

	const pack = build.steps.find((step: { run?: string }) =>
		step.run?.startsWith("npm run pack:release --"),
	);
	const upload = build.steps.find((step: { uses?: string }) =>
		step.uses?.startsWith("actions/upload-artifact@"),
	);
	const download = journey.steps.find((step: { uses?: string }) =>
		step.uses?.startsWith("actions/download-artifact@"),
	);
	const journeyTest = journey.steps.find((step: { run?: string }) =>
		step.run?.startsWith("npm run prove:release --"),
	);
	assert.ok(pack && upload && download && journeyTest);
	assert.equal(upload.with.name, "tenet-release-groundwork-pair");
	assert.equal(download.with.name, upload.with.name);
	assert.equal(upload.with.path, "${{" + " runner.temp }}/tenet-release-pair/");
	assert.equal(download.with.path, upload.with.path.replace(/\/$/, ""));
	assert.ok(build.steps.some(({ run }: { run?: string }) => run === "npm run build --workspace runner"));
	assert.match(pack.run ?? "", /--destination "\$RUNNER_TEMP\/tenet-release-pair"$/);
	assert.doesNotMatch(pack.run ?? "", /--runner\b/);
	assert.match(journeyTest.run ?? "", /\$RUNNER_TEMP\/tenet-release-pair/);
});
