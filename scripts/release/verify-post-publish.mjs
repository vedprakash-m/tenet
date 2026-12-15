import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
	assertStarter,
	extractPackage,
	kitDigest,
	publicationPlan,
	readPair,
	registryState,
	verifyTarballs,
} from "./pair.mjs";

function hash(bytes, algorithm) {
	return createHash(algorithm).update(bytes).digest("hex");
}

async function localPair(directory) {
	const pair = await readPair(directory);
	for (const record of [pair.core, pair.runner]) {
		const expected = `${record.name.slice(1).replace("/", "-")}-${record.version}.tgz`;
		if (record.filename !== expected || path.basename(expected) !== expected) {
			throw new Error(`Unexpected archive name for ${record.name}`);
		}
	}
	await verifyTarballs(directory, pair);
	const sha1 = {};
	const expectedSums = new Set();
	for (const record of [pair.core, pair.runner]) {
		const archive = await readFile(path.join(directory, record.filename));
		const sha256 = hash(archive, "sha256");
		if (sha256 !== record.sha256) throw new Error(`SHA-256 differs for ${record.filename}`);
		expectedSums.add(`${sha256}  ./${record.filename}`);
		sha1[record.name] = hash(archive, "sha1");
	}
	const sums = (await readFile(path.join(directory, "SHA256SUMS"), "utf8")).trimEnd().split(/\r?\n/);
	if (sums.length !== expectedSums.size || !sums.every((line) => expectedSums.delete(line))) {
		throw new Error("SHA256SUMS does not identify exactly the two tested archives");
	}
	return { pair, sha1 };
}

async function verifyStarterFiles(directory, pair, starter) {
	const lockBytes = await readFile(starter);
	const lock = JSON.parse(lockBytes.toString("utf8"));
	assertStarter(pair, lock);
	if (lock["x-integrity-source"] === "local") throw new Error("Starter integrity is provisional");
	const manifestPath = path.join(path.dirname(starter), ".tenet", "manifest.json");
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	const entries = manifest.created?.filter((item) => item.path === path.basename(starter));
	if (entries?.length !== 1 || entries[0].sha256 !== hash(lockBytes, "sha256")) {
		throw new Error("Starter manifest does not record the SHA-256 of the pinned lock");
	}
	const scratch = await mkdtemp(path.join(os.tmpdir(), "tenet-post-publish-"));
	try {
		await copyFile(path.join(directory, pair.core.filename), path.join(scratch, pair.core.filename));
		const root = await extractPackage(scratch, pair.core);
		if (await kitDigest(path.join(root, "kit")) !== lock.kit_sha256) {
			throw new Error("Starter kit digest does not match the kit extracted from the tested core archive");
		}
	} finally {
		await rm(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
	}
}

export async function verifyPostPublish({ directory, starter }, { fetcher = fetch, readRegistry = registryState } = {}) {
	const { pair, sha1 } = await localPair(directory);
	await verifyStarterFiles(directory, pair, starter);
	const registry = await readRegistry(pair, fetcher);
	const plan = publicationPlan(pair, registry);
	if (plan.status !== "ready") {
		throw new Error(`Registry publication is ${plan.status}: ${JSON.stringify(plan)}`);
	}
	const packages = [];
	for (const { name, version, integrity, sha256 } of [pair.core, pair.runner]) {
		if (registry[name].tenet_provenance?.verified !== true) {
			throw new Error("Registry publication is blocked by unverified provenance");
		}
		if (registry[name].dist.shasum !== sha1[name]) {
			throw new Error(`${name}@${version}: npm shasum differs from the tested archive`);
		}
		const url = `https://registry.npmjs.org/-/package/${encodeURIComponent(name)}/dist-tags`;
		const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
		if (!response.ok) throw new Error(`${name}: npm dist-tags returned HTTP ${response.status}`);
		const tags = await response.json();
		if (tags.latest !== version) throw new Error(`${name}: latest is ${tags.latest}, expected ${version}`);
		packages.push({ name, version, integrity, sha256, shasum: sha1[name], provenance: "verified", latest: tags.latest });
	}
	return { packages, starter, kit_sha256: pair.core.kit_sha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const { values } = parseArgs({
			options: { directory: { type: "string" }, starter: { type: "string" }, help: { type: "boolean" } },
		});
		if (values.help) {
			console.log("Usage: node scripts/release/verify-post-publish.mjs --directory <Linux release artifact> [--starter <tenet.lock>]");
		} else {
			if (!values.directory) throw new Error("Supply --directory for the tested Linux release artifact");
			const result = await verifyPostPublish({
				directory: path.resolve(values.directory),
				starter: path.resolve(values.starter ?? "examples/starter/tenet.lock"),
			});
			console.log(JSON.stringify(result, null, 2));
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
