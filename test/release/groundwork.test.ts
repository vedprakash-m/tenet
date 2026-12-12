import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	assertPair,
	packWorkspace,
	pairProblems,
	publicationPlan,
	readSchemas,
	schemaIdProblems,
	verifyPublishedSchemas,
	verifyStarter,
} from "../../scripts/release/pair.mjs";

const fixtures = path.resolve("test/release");

async function fixture(directory: string, file = "pair.json") {
	return JSON.parse(
		await readFile(path.join(fixtures, directory, file), "utf8"),
	);
}

test("matching core and fake runner package pair is valid", async () => {
	const pair = await fixture("matching-pair");
	assert.deepEqual(pairProblems(pair), []);
	assert.doesNotThrow(() => assertPair(pair));
});

test("version mismatch is refused", async () => {
	const pair = await fixture("version-mismatch");
	assert.ok(
		pairProblems(pair).some((problem) => /versions differ/.test(problem)),
	);
});

test("partial publication reuses the matching digest and publishes only the missing package", async () => {
	const pair = await fixture("partial-publication");
	const registry = await fixture("partial-publication", "registry.json");
	const plan = publicationPlan(pair, registry);
	assert.equal(plan.status, "partial");
	assert.deepEqual(plan.actions, [
		{ role: "core", action: "reuse", name: "@vedprakash-m/tenet" },
		{ role: "runner", action: "publish", name: "@vedprakash-m/tenet-runner" },
	]);
	assert.deepEqual(plan.errors, []);
});

test("unexpected registry digest blocks promotion", async () => {
	const pair = await fixture("wrong-digest");
	const registry = await fixture("wrong-digest", "registry.json");
	const plan = publicationPlan(pair, registry);
	assert.equal(plan.status, "blocked");
	assert.match(plan.errors.join("\n"), /registry version or integrity differs/);
});

test("starter pin must match the tested core tarball", async () => {
	const pair = await fixture("starter-candidate");
	const matching = await fixture("starter-candidate", "matching-lock.json");
	const stale = await fixture("starter-candidate", "stale-lock.json");
	assert.deepEqual(verifyStarter(pair, matching), []);
	assert.equal(verifyStarter(pair, stale).length, 2);
});

test("fake runner fixture packs with the contracted exact dependency and licence", async (t) => {
	const destination = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-pack-"),
	);
	t.after(() => rm(destination, { recursive: true, force: true }));
	const record = await packWorkspace(
		"runner",
		path.join(fixtures, "matching-pair", "runner-package"),
		destination,
	);
	assert.equal(record.name, "@vedprakash-m/tenet-runner");
	assert.equal(record.version, "0.2.0");
	assert.deepEqual(record.dependencies, { "@vedprakash-m/tenet": "0.2.0" });
	assert.ok(record.files.includes("LICENSE"));
	assert.ok(record.files.includes("dist/cli.js"));
});

test("all stable schema IDs point to the matching published path", async () => {
	const schemas = await readSchemas(process.cwd());
	assert.deepEqual(schemaIdProblems(schemas), []);
	const names = await readdir(path.join(process.cwd(), "kit/schemas"));
	assert.ok(names.length > 0);
	const problems = await verifyPublishedSchemas(schemas, async (url) => {
		const schema = schemas.find(({ id }) => id === url);
		assert.ok(schema, `Unexpected schema URL ${url}`);
		return {
			ok: true,
			json: async () => ({ $id: schema.id }),
		};
	});
	assert.deepEqual(problems, []);
});
