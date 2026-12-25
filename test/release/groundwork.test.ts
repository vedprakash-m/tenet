import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	assertPair,
	expectedTarballIntegrity,
	fetchProvenance,
	kitDigest,
	packageLockProvenanceProblems,
	packWorkspace,
	pairProblems,
	provenanceAuditProblems,
	publicationTag,
	publicationPlan,
	publicationWait,
	readSchemas,
	registryState,
	releaseNpmVersion,
	schemaIdProblems,
	verifiedPublicationPlan,
	verifyPublishedSchemas,
	verifyStarter,
	withoutNotices,
} from "../../scripts/release/pair.mjs";

const fixtures = path.resolve("test/release");
const validCertificate =
	"MIIC/DCCAeSgAwIBAgIBATANBgkqhkiG9w0BAQsFADAPMQ0wCwYDVQQDDAR0ZXN0MB4XDTI2MTIxMjA4NTQ1MloXDTI2MTIxNDA4NTQ1MlowDzENMAsGA1UEAwwEdGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAOuEbF+RmtU/xWKXUgzRd7GxnQ/BQGwhqvIaOX188ruNF5Im3exuD72lh7xlu57JiTQb/kceVQ4npQx7f0htmRIKC2CdspXPR0qUllaWC7cBLya4W6ouLkI7H4xv13VlAFyRjk4RzPsuTSsGaI2olKhfpbIbNeS32IWQNqUrFecvwPLutZm+akS2FjdmxuMAPcjfbpLo5MhrRauyqWGY33F7sdZ6EtwTKDsg4voZQYXKNPstU8Gl/1+bQhet6v+4CInRwHRmAQNBOLyIJ0h3ZGKxb4Mc/0EOZw8zcPv6bq3YFYCSPgVfE5sGw8E1oSKt1xigVNzlreK0b966yurMMMcCAwEAAaNjMGEwXwYDVR0RBFgwVoZUaHR0cHM6Ly9naXRodWIuY29tL3ZlZHByYWthc2gtbS90ZW5ldC8uZ2l0aHViL3dvcmtmbG93cy9yZWxlYXNlLnltbEByZWZzL3RhZ3MvdjAuMi4wMA0GCSqGSIb3DQEBCwUAA4IBAQC9bjRF8obSzZI6LW1cFKCwC+ZXcylR5KlQBs+Uuo0LONpoLR7JCKO/5cue9x5694Zrlh1if8OKeFEo/8udkJIKS2/SnX+3bhTswL5yTvfbasL/14yNdCBbV+Hqq+zLpgU7jfRKCi5+Q0yRYM4bVKK61hlLqL379p0S5cYfhbABpfymXTVKNJfhUCQcFSM6xfUSWYWVtDrywggWZ0mfX7ZsUK2Mk9pUTVaWCGGZUgoAPYQ197FvPwf2c8Ma6LLpq+lObnATyNltXxFmMvrKkjWtXp/UlBBI1bvaCnFIJmZNubKdFV86UHQaOo5syeTPbCSGi3725ZI7gVV6LMxLATys";
const wrongSanCertificate =
	"MIIC+jCCAeKgAwIBAgIBAjANBgkqhkiG9w0BAQsFADAPMQ0wCwYDVQQDDAR0ZXN0MB4XDTI2MTIxMjA4NTUzN1oXDTI2MTIxNDA4NTUzN1owDzENMAsGA1UEAwwEdGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAMyamE2y5brBp3UDy6b6CaKojvLJGj2BjuvgHNxHX9NK9URopfPkYWjVAB10aUuMrnAMs6bRi+nJ94c5wuCA3nkLr6wjSs8AINENt1VMkrc7n5RnWMRbeWoVeXkBsKcNn4fUrh5j0cAeBeNv0aeK4QhQbYa5f1rikjLf4hlbigx5Wm3DaBF9OJ5c368LohHSCn2BqFcbBWRTLf+rw/I9v/W+jy/ifJT6O5QL2iKPdjDQ3iHFlKeTbxj+ZBZdXmyzcXjPaH+zU8tkhfRHOc/jBR9IpM0h+amKHxJY5A9P8DktWtlYLHeoAAwotWBx0NhSRUBrTLQwUo8jwFlYWa8fCgsCAwEAAaNhMF8wXQYDVR0RBFYwVIZSaHR0cHM6Ly9naXRodWIuY29tL3ZlZHByYWthc2gtbS90ZW5ldC8uZ2l0aHViL3dvcmtmbG93cy9vdGhlci55bWxAcmVmcy90YWdzL3YwLjIuMDANBgkqhkiG9w0BAQsFAAOCAQEAaaU/iEZZhUGwQ245BjzVVTT8f9vvsC+/aU3d7ZrocMl6Bv4xSz3qiNZV4/CooRKBJDhErPsYdz5/Ejwb++Dkrv+Y3zaQnIaxT33qB0C/EvQO/eRKVrt6pFK7REU+2Joo/b8QQoGVqeLiEi0bFa/LZ6qqbZ7gWfCczHHElMh4Nk7cvDYFbzWG8StwGUlVqusdrLZ7xUuBslkpBG3s1/D1Stw+QmKhn97IXor2JkK95IZG7u6IsJOxiQ1ENrQc2atCU5q/0jqrdOe3Bfw0z+ryEclb3MlrAmhctA8X1q8XWDYyYbBa9xRDHRvlCmR9m1d6XDOCpyyDrtdgwpAdCbtkKA==";

type TestStatement = {
	_type: string;
	subject: Array<{ name: string; digest: { sha512: string } }>;
	predicateType: string;
	predicate: {
		buildDefinition: {
			buildType: string;
			externalParameters: {
				workflow: { repository: string; path: string; ref: string };
			};
			internalParameters: { github: object };
			resolvedDependencies: unknown[];
		};
		runDetails: { builder: { id: string } };
	};
};

async function fixture(directory: string, file = "pair.json") {
	return JSON.parse(
		await readFile(path.join(fixtures, directory, file), "utf8"),
	);
}

function validRecord<T extends { name: string; version: string }>(record: T) {
	const integrity = `sha512-${Buffer.alloc(64, 7).toString("base64")}`;
	return { ...record, integrity };
}

function validAudit(record: { name: string; version: string }) {
	const digest = Buffer.alloc(64, 7).toString("hex");
	const statement: TestStatement = {
		_type: "https://in-toto.io/Statement/v1",
		subject: [
			{
				name: "pkg:npm/%40vedprakash-m/tenet@0.2.0",
				digest: { sha512: digest },
			},
		],
		predicateType: "https://slsa.dev/provenance/v1",
		predicate: {
			buildDefinition: {
				buildType:
					"https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
				externalParameters: {
					workflow: {
						repository: "https://github.com/vedprakash-m/tenet",
						path: ".github/workflows/release.yml",
						ref: "refs/tags/v0.2.0",
					},
				},
				internalParameters: { github: {} },
				resolvedDependencies: [],
			},
			runDetails: {
				builder: {
					id: "https://github.com/actions/runner/github-hosted",
				},
			},
		},
	};
	return {
		invalid: [],
		missing: [],
		verified: [
			{
				name: record.name,
				version: record.version,
				location: `node_modules/${record.name}`,
				registry: "https://registry.npmjs.org/",
				attestations: {
					provenance: {
						predicateType: "https://slsa.dev/provenance/v1",
					},
				},
				attestationBundles: [
					{
						predicateType: "https://slsa.dev/provenance/v1",
						bundle: {
							mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
							verificationMaterial: {
								certificate: { rawBytes: validCertificate },
							},
							dsseEnvelope: {
								payloadType: "application/vnd.in-toto+json",
								payload: Buffer.from(JSON.stringify(statement)).toString(
									"base64",
								),
								signatures: [{ sig: "signature" }],
							},
						},
					},
				],
			},
		],
	};
}

function editStatement(
	report: ReturnType<typeof validAudit>,
	edit: (statement: TestStatement) => void,
) {
	const envelope =
		report.verified[0].attestationBundles[0].bundle.dsseEnvelope;
	const statement = JSON.parse(
		Buffer.from(envelope.payload, "base64").toString("utf8"),
	) as TestStatement;
	edit(statement);
	envelope.payload = Buffer.from(JSON.stringify(statement)).toString("base64");
}

async function waitPair() {
	const pair = await fixture("matching-pair");
	const registry = await fixture("matching-pair", "registry.json");
	for (const role of ["core", "runner"]) {
		pair[role] = validRecord(pair[role]);
		registry[pair[role].name].dist.integrity = pair[role].integrity;
	}
	return { pair, registry };
}

function auditFor(record: { name: string; version: string }) {
	const audit = validAudit(record);
	editStatement(audit, (statement) => {
		statement.subject[0].name = `pkg:npm/${record.name.split("/").map(encodeURIComponent).join("/")}@${encodeURIComponent(record.version)}`;
	});
	return audit;
}

function fakeClock() {
	let time = 0;
	const waits: number[] = [];
	return {
		waits,
		now: () => time,
		sleep: async (ms: number) => { waits.push(ms); time += ms; },
	};
}

function registryRecord(pair: Awaited<ReturnType<typeof waitPair>>["pair"], url: string) {
	return [pair.core, pair.runner].find((item) =>
		new URL(url).pathname === `/${encodeURIComponent(item.name)}/${item.version}`);
}

test("publication verification retries unpublished packages every 20 seconds until ready", async () => {
	const { pair, registry } = await waitPair();
	const clock = fakeClock();
	const tries: Array<{ attempt: number; status: string }> = [];
	const calls: string[] = [];
	const fetcher = async (url: string) => {
		const record = registryRecord(pair, url);
		assert.ok(record);
		calls.push(record.name);
		if (clock.now() < 40_000) return new Response(null, { status: 404 });
		return Response.json(structuredClone(registry[record.name]));
	};
	const state = await registryState(pair, fetcher, {
		intervalMs: 20_000, maxWaitMs: 480_000, clock, log: (entry: { attempt: number; status: string }) => tries.push(entry),
	}, async (record) => auditFor(record));
	assert.equal(publicationPlan(pair, state).status, "ready");
	assert.deepEqual(clock.waits, [20_000, 20_000]);
	assert.equal(calls.length, 6);
	assert.deepEqual(tries.map(({ attempt, status }) => [attempt, status]), [[1, "unpublished"], [2, "unpublished"], [3, "ready"]]);
});

test("publication verification stops at eight minutes when packages remain unpublished", async () => {
	const { pair } = await waitPair();
	const clock = fakeClock();
	const tries: number[] = [];
	let calls = 0;
	const state = await registryState(pair, async () => { calls += 1; return new Response(null, { status: 404 }); }, {
		intervalMs: 20_000, maxWaitMs: 480_000, clock, log: ({ attempt }: { attempt: number }) => tries.push(attempt),
	});
	assert.equal(publicationPlan(pair, state).status, "unpublished");
	assert.equal(clock.now(), 480_000);
	assert.equal(clock.waits.length, 24);
	assert.equal(calls, 50);
	assert.deepEqual(tries, Array.from({ length: 25 }, (_, index) => index + 1));
});

test("publication verification waits for a partial listing but refuses conflicts at once", async () => {
	const { pair, registry } = await waitPair();
	const clock = fakeClock();
	let calls = 0;
	const statuses: string[] = [];
	const state = await registryState(pair, async (url: string) => {
		calls += 1;
		const record = registryRecord(pair, url);
		assert.ok(record);
		if (record.role === "runner" && clock.now() === 0) return new Response(null, { status: 404 });
		return Response.json(structuredClone(registry[record.name]));
	}, { intervalMs: 20_000, maxWaitMs: 480_000, clock, log: ({ status }: { status: string }) => statuses.push(status) }, async (record) => auditFor(record));
	assert.equal(publicationPlan(pair, state).status, "ready");
	assert.deepEqual(statuses, ["partial", "ready"]);
	assert.deepEqual(clock.waits, [20_000]);
	assert.equal(calls, 3);

	const bad = fakeClock();
	let badCalls = 0;
	const blocked = await registryState(pair, async (url: string) => {
		badCalls += 1;
		const record = registryRecord(pair, url);
		assert.ok(record);
		if (record.role === "runner") return new Response(null, { status: 404 });
		return Response.json({ ...registry[record.name], dist: { ...registry[record.name].dist, integrity: "wrong" } });
	}, { intervalMs: 20_000, maxWaitMs: 480_000, clock: bad }, async (record) => auditFor(record));
	assert.equal(publicationPlan(pair, blocked).status, "blocked");
	assert.deepEqual(bad.waits, []);
	assert.equal(badCalls, 2);
});

test("publication verification refuses present but invalid provenance at once", async () => {
	const { pair, registry } = await waitPair();
	const unverified = fakeClock();
	let provenanceCalls = 0;
	const invalid = await registryState(pair, async (url: string) => {
		provenanceCalls += 1;
		const record = registryRecord(pair, url);
		assert.ok(record);
		return Response.json(structuredClone(registry[record.name]));
	}, { intervalMs: 20_000, maxWaitMs: 480_000, clock: unverified }, async () => ({ invalid: [{ name: "wrong" }], missing: [], verified: [] }));
	assert.equal(publicationPlan(pair, invalid).status, "blocked");
	assert.deepEqual(unverified.waits, []);
	assert.equal(provenanceCalls, 2);

	for (const field of ["predicate", "url"]) {
		const clock = fakeClock();
		const state = await registryState(pair, async (url: string) => {
			const record = registryRecord(pair, url);
			assert.ok(record);
			const published = structuredClone(registry[record.name]);
			if (field === "predicate") published.dist.attestations.provenance.predicateType = "wrong";
			else published.dist.attestations.url = "https://wrong.example.invalid";
			return Response.json(published);
		}, { intervalMs: 20_000, maxWaitMs: 480_000, clock }, async (record) => auditFor(record));
		assert.equal(publicationPlan(pair, state).status, "blocked");
		assert.deepEqual(clock.waits, []);
	}
});

test("publication verification retries missing attestations and empty or unavailable verifier results", async (t) => {
	const { pair, registry } = await waitPair();
	for (const mode of ["metadata", "empty", "404"]) {
		await t.test(mode, async () => {
			const clock = fakeClock();
			const calls = new Map<string, number>();
			const state = await registryState(pair, async (url: string) => {
				const record = registryRecord(pair, url);
				assert.ok(record);
				const published = structuredClone(registry[record.name]);
				if (mode === "metadata" && clock.now() === 0) delete published.dist.attestations;
				return Response.json(published);
			}, { intervalMs: 20_000, maxWaitMs: 480_000, clock }, async (record) => {
				const count = (calls.get(record.name) ?? 0) + 1;
				calls.set(record.name, count);
				if (mode === "empty" && count === 1) return { invalid: [], missing: [], verified: [] };
				if (mode === "404" && count === 1) throw new Error("npm audit signatures returned HTTP 404");
				return auditFor(record);
			});
			assert.equal(publicationPlan(pair, state).status, "ready");
			assert.deepEqual(clock.waits, [20_000]);
			assert.ok([...calls.values()].every((count) => count >= (mode === "metadata" ? 1 : 2)));
		});
	}
});

test("publication verification fails after eight minutes if provenance never arrives", async () => {
	const { pair, registry } = await waitPair();
	const clock = fakeClock();
	let calls = 0;
	const state = await registryState(pair, async (url: string) => {
		calls += 1;
		const record = registryRecord(pair, url);
		assert.ok(record);
		const published = structuredClone(registry[record.name]);
		delete published.dist.attestations;
		return Response.json(published);
	}, { intervalMs: 20_000, maxWaitMs: 480_000, clock });
	assert.equal(publicationPlan(pair, state).status, "blocked");
	assert.equal(clock.now(), 480_000);
	assert.equal(calls, 50);
});

test("release verification opts into the eight-minute wait within the ten-minute publish job", async () => {
	const script = await readFile("scripts/release/verify-publication.mjs", "utf8");
	const workflow = await readFile(".github/workflows/release.yml", "utf8");
	assert.deepEqual(publicationWait, { intervalMs: 20_000, maxWaitMs: 480_000 });
	assert.match(script, /registryState\(pair, fetch, \{\s*\.\.\.publicationWait/);
	assert.doesNotMatch(script, /npm.*publish|publish-if-needed/);
	assert.match(workflow, /publish:[\s\S]*?timeout-minutes: 10/);
});

test("publication verification logs and refuses an HTTP error without retrying", async () => {
	const { pair } = await waitPair();
	const clock = fakeClock();
	const statuses: string[] = [];
	let calls = 0;
	await assert.rejects(registryState(pair, async () => {
		calls += 1;
		return new Response(null, { status: 503 });
	}, { ...publicationWait, clock, log: ({ status }: { status: string }) => statuses.push(status) }), /HTTP 503/);
	assert.equal(calls, 1);
	assert.deepEqual(clock.waits, []);
	assert.deepEqual(statuses, ["error"]);
});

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

test("publication verification rejects changed tarballs before registry lookup", async (t) => {
	const directory = await mkdtemp(
		path.join(os.tmpdir(), "tenet-publication-integrity-"),
	);
	t.after(() => rm(directory, { recursive: true, force: true }));
	const pair = await fixture("matching-pair");
	for (const role of ["core", "runner"]) {
		const bytes = Buffer.from(`original ${role} tarball`);
		pair[role].integrity = expectedTarballIntegrity(bytes);
		pair[role].sha256 = createHash("sha256").update(bytes).digest("hex");
		await writeFile(path.join(directory, pair[role].filename), bytes);
	}
	await writeFile(
		path.join(directory, "pair.json"),
		`${JSON.stringify(pair, null, 2)}\n`,
	);
	await writeFile(
		path.join(directory, pair.core.filename),
		Buffer.from("changed core tarball"),
	);
	let registryCalls = 0;
	await assert.rejects(
		verifiedPublicationPlan(directory, "core", async () => {
			registryCalls += 1;
			return {};
		}),
		/tarball integrity.*pair record/,
	);
	assert.equal(registryCalls, 0);
});

test("publication tags stable and prerelease versions consistently", () => {
	assert.equal(publicationTag("0.4.0"), "latest");
	assert.equal(publicationTag("0.4.0-rc.1"), "next");
	assert.equal(publicationTag("0.4.0", "beta"), "beta");
});

test("matching publication requires reusable provenance", async () => {
	const pair = await fixture("matching-pair");
	const registry = await fixture("matching-pair", "registry.json");
	const plan = publicationPlan(pair, registry);
	assert.equal(plan.status, "ready");
	assert.deepEqual(plan.actions, [
		{ role: "core", action: "reuse", name: "@vedprakash-m/tenet" },
		{ role: "runner", action: "reuse", name: "@vedprakash-m/tenet-runner" },
	]);
	delete registry["@vedprakash-m/tenet"].tenet_provenance;
	const unverified = publicationPlan(pair, registry);
	assert.equal(unverified.status, "blocked");
	assert.match(unverified.errors.join("\n"), /verification is missing/);
	registry["@vedprakash-m/tenet"].tenet_provenance = {
		verified: true,
		problems: [],
	};
	delete registry["@vedprakash-m/tenet"].dist.attestations;
	const unavailable = publicationPlan(pair, registry);
	assert.equal(unavailable.status, "blocked");
	assert.match(
		unavailable.errors.join("\n"),
		/provenance.*missing or invalid/i,
	);
	assert.equal(
		unavailable.actions.find(({ role }) => role === "core")?.action,
		"block",
	);
});

test("npm verified provenance allows valid reuse", async () => {
	const pair = await fixture("matching-pair");
	const registry = await fixture("matching-pair", "registry.json");
	pair.core = validRecord(pair.core);
	registry[pair.core.name].dist.integrity = pair.core.integrity;
	const verified = await fetchProvenance(
		pair.core,
		registry[pair.core.name],
		async () => validAudit(pair.core),
	);
	registry[pair.core.name].tenet_provenance = verified;
	assert.equal(verified.verified, true);
	assert.deepEqual(verified.problems, []);
	assert.equal(publicationPlan(pair, registry).status, "ready");
});

test("provenance lock must bind the exact direct package and integrity", async () => {
	const pair = await fixture("matching-pair");
	const record = validRecord(pair.core);
	const lock = {
		packages: {
			"": { dependencies: { [record.name]: record.version } },
			[`node_modules/${record.name}`]: {
				version: record.version,
				integrity: record.integrity,
			},
		},
	};
	assert.deepEqual(packageLockProvenanceProblems(record, lock), []);
	lock.packages[`node_modules/${record.name}`].integrity = "sha512-wrong";
	assert.match(
		packageLockProvenanceProblems(record, lock).join("\n"),
		/integrity.*tested tarball/i,
	);
});

test("npm provenance verification fails closed on verifier failure", async () => {
	const pair = await fixture("matching-pair");
	const registry = await fixture("matching-pair", "registry.json");
	const record = validRecord(pair.core);
	const result = await fetchProvenance(
		record,
		registry[record.name],
		async () => {
			throw new Error("sigstore unavailable");
		},
	);
	assert.equal(result.verified, false);
	assert.match(result.problems.join("\n"), /verification failed.*sigstore/i);
});

test("npm provenance verification rejects malformed and empty reports", async () => {
	const pair = await fixture("matching-pair");
	const record = validRecord(pair.core);
	for (const report of [{}, { invalid: [], missing: [], verified: [] }]) {
		const problems = provenanceAuditProblems(record, report);
		assert.ok(problems.length > 0);
		assert.match(
			problems.join("\n"),
			/malformed JSON|no verified package records/,
		);
	}
});

test("npm provenance verification requires the complete signed envelope", async () => {
	const pair = await fixture("matching-pair");
	const record = validRecord(pair.core);
	for (const [name, breakEnvelope] of [
		[
			"signature",
			(report: ReturnType<typeof validAudit>) => {
				report.verified[0].attestationBundles[0].bundle.dsseEnvelope.signatures =
					[];
			},
		],
		[
			"envelope",
			(report: ReturnType<typeof validAudit>) => {
				delete report.verified[0].attestationBundles[0].bundle.dsseEnvelope;
			},
		],
		[
			"certificate",
			(report: ReturnType<typeof validAudit>) => {
				delete report.verified[0].attestationBundles[0].bundle
					.verificationMaterial.certificate;
			},
		],
	] as const) {
		const report = validAudit(record);
		breakEnvelope(report);
		assert.match(
			provenanceAuditProblems(record, report).join("\n"),
			new RegExp(name, "i"),
		);
	}
});

test("npm provenance verification accepts the npm x509 certificate chain leaf", async () => {
	const pair = await fixture("matching-pair");
	const record = validRecord(pair.core);
	const report = validAudit(record);
	const material =
		report.verified[0].attestationBundles[0].bundle.verificationMaterial;
	const rawBytes = material.certificate.rawBytes;
	delete material.certificate;
	material.x509CertificateChain = { certificates: [{ rawBytes }] };
	assert.deepEqual(provenanceAuditProblems(record, report), []);

	material.x509CertificateChain.certificates[0].rawBytes = wrongSanCertificate;
	assert.match(
		provenanceAuditProblems(record, report).join("\n"),
		/workflow SAN/,
	);
});

test("npm provenance verification enforces the exact signed release binding", async () => {
	const pair = await fixture("matching-pair");
	const record = validRecord(pair.core);
	const cases = [
		[
			"predicate",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.predicateType = "https://slsa.dev/provenance/v0.2";
				}),
			/predicate type/i,
		],
		[
			"build type",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.predicate.buildDefinition.buildType =
						"https://actions.github.io/buildtypes/workflow/v1";
				}),
			/GitHub workflow build type/i,
		],
		[
			"PURL",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.subject[0].name = "pkg:npm/wrong@0.2.0";
				}),
			/npm PURL/i,
		],
		[
			"digest",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.subject[0].digest.sha512 = "0".repeat(128);
				}),
			/digest does not match/i,
		],
		[
			"workflow repository",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.predicate.buildDefinition.externalParameters.workflow.repository =
						"https://github.com/vedprakash-m/other";
				}),
			/workflow repository/i,
		],
		[
			"workflow path",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.predicate.buildDefinition.externalParameters.workflow.path =
						".github/workflows/other.yml";
				}),
			/workflow path/i,
		],
		[
			"workflow ref",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.predicate.buildDefinition.externalParameters.workflow.ref =
						"refs/tags/v0.2.1";
				}),
			/workflow ref/i,
		],
		[
			"workflow SAN",
			(report: ReturnType<typeof validAudit>) => {
				report.verified[0].attestationBundles[0].bundle.verificationMaterial.certificate.rawBytes =
					wrongSanCertificate;
			},
			/workflow SAN/i,
		],
		[
			"hosted builder",
			(report: ReturnType<typeof validAudit>) =>
				editStatement(report, (statement) => {
					statement.predicate.runDetails.builder.id =
						"https://github.com/actions/runner/self-hosted";
				}),
			/GitHub hosted runner/i,
		],
	] as const;
	for (const [, mutate, expected] of cases) {
		const report = validAudit(record);
		mutate(report);
		assert.match(provenanceAuditProblems(record, report).join("\n"), expected);
	}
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
	assert.equal(verifyStarter(pair, stale).length, 3);
	const wrongKit = { ...matching, kit_sha256: "0".repeat(64) };
	const problems = verifyStarter(pair, wrongKit);
	assert.equal(problems.length, 1);
	assert.match(problems[0] ?? "", /kit_sha256/);
});

test("packed core records the canonical kit digest from its tarball", async (t) => {
	const destination = await mkdtemp(path.join(os.tmpdir(), "tenet-core-pack-"));
	t.after(() => rm(destination, { recursive: true, force: true }));
	const record = await packWorkspace("core", process.cwd(), destination);
	assert.equal(record.kit_sha256, await kitDigest("kit"));
	assert.match(record.kit_sha256, /^[0-9a-f]{64}$/);
	const packed = JSON.parse(await readFile(path.join(destination, "pack.json"), "utf8"));
	assert.equal(packed.length, 1);
	assert.equal(packed[0].filename, record.filename);
	assert.equal(packed[0].integrity, record.integrity);
	assert.equal(Object.hasOwn(packed[0], "kit_sha256"), false);
	assert.equal(Object.hasOwn(packed[0], "manifestFiles"), false);
});

test("release workflows pin the proven npm CLI for every setup-node job", async () => {
	assert.equal(releaseNpmVersion, "11.19.1");
	for (const workflow of [
		".github/workflows/release.yml",
		".github/workflows/release-groundwork.yml",
	]) {
		const text = await readFile(workflow, "utf8");
		const setupCount = [...text.matchAll(/uses: actions\/setup-node@/g)].length;
		const pinnedCount = [
			...text.matchAll(
				new RegExp(
					`run: npm install --global npm@${releaseNpmVersion.replaceAll(".", "\\.")}`,
					"g",
				),
			),
		].length;
		assert.equal(pinnedCount, setupCount, `${workflow} must pin every job`);
	}
});

test("kit digest converts CRLF and CR before hashing", async (t) => {
	const kit = await mkdtemp(path.join(os.tmpdir(), "tenet-kit-digest-"));
	t.after(() => rm(kit, { recursive: true, force: true }));
	const filename = path.join(kit, "example.txt");
	await writeFile(filename, "first\r\nsecond\r");
	const converted = await kitDigest(kit);
	await writeFile(filename, "first\nsecond\n");
	assert.equal(await kitDigest(kit), converted);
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
	assert.equal(record.version, "0.4.6");
	assert.deepEqual(record.dependencies, { "@vedprakash-m/tenet": "0.4.6" });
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

test("a failed npm command shows npm's reason, not its list of packed files", () => {
	assert.equal(
		withoutNotices("npm notice 11kB LICENSE\r\nnpm notice\nnpm error code E401\nnpm error Unable to authenticate\n"),
		"npm error code E401\nnpm error Unable to authenticate\n",
	);
});
