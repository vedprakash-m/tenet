import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { jcs, sha256 } from "../../dist/core/hash.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const { start, stopReservation } = await import("../../runner/dist/index.js");

type AdapterName = "command" | "copilot-cli";

async function fakeAssignment(
	cwd: string,
	work: string,
	station: string,
	step: string,
	attempt: number,
	card: string,
	skill: string,
	allowedPaths: string[],
	extra: Record<string, unknown> = {},
) {
	const assignment = {
		schema_version: 1, work, station, step, attempt, card, skill, allowed_paths: allowedPaths, inputs: [], ...extra,
	};
	const digest = "sha256:" + sha256(jcs(assignment));
	const filename = `.tenet/runs/${work}/assignments/${station}-${step}-${attempt}.json`;
	const absolute = path.join(cwd, filename);
	await mkdir(path.dirname(absolute), { recursive: true });
	await writeFile(absolute, JSON.stringify(assignment, null, 2) + "\n");
	await writeFile(absolute.replace(/\.json$/, ".receipt.json"), JSON.stringify({
		assignment_digest: digest, fence: null, actor: "fixture",
		card: { name: card, digest: "sha256:" + sha256("fixture") }, inputs: [], checked_at: "2026-01-01T00:00:00Z",
	}, null, 2) + "\n");
	return { assignment, digest, path: filename };
}

async function fakeAcceptance(cwd: string, work: string, result: Record<string, unknown>, station = "build"): Promise<void> {
	const step = String(result.step);
	const attempt = Number(result.attempt);
	const digest = "sha256:" + sha256(jcs(result));
	const accepted = { ...result, accepted_at: "2026-01-01T00:00:00Z", digest };
	const resultPath = `.tenet/runs/${work}/results/${station}-${step}-${attempt}.json`;
	const journal = path.join(cwd, ".tenet", "runs", work, "journal", `${sha256(digest)}.json`);
	await mkdir(path.dirname(journal), { recursive: true });
	await mkdir(path.dirname(path.join(cwd, resultPath)), { recursive: true });
	await writeFile(journal, JSON.stringify({ result: accepted, result_path: resultPath, events: [] }, null, 2) + "\n");
	await writeFile(path.join(cwd, resultPath), JSON.stringify(accepted, null, 2) + "\n");
}

/** With `strayVerify`, the verify step changes a file outside the work's own folder. */
export async function runStationLoop({ strayVerify = false } = {}): Promise<Record<string, unknown>> {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-stations-"),
	);
	const checkout = path.join(temporary, "checkout");
	const remote = path.join(temporary, "origin.git");
	const alias = "CP-STATIONS";
	const branch = "tenet/cp-stations-careful";
	const stations = [
		"intake",
		"define",
		"build",
		"verify",
		"integrate",
		"close",
	];
	const packet = `tenet/packets/${alias}-stations`;
	// A step after build may add only its own records, so verify writes inside the packet.
	const outputOf = (step: string) => step === "verify" && !strayVerify ? `${packet}/station-verify.txt` : `station-${step}.txt`;
	const records: Array<{ type: string; data: Record<string, unknown> }> = [];
	const observed: string[] = [];
	const leases: string[] = [];
	const released: string[] = [];
	const fences = new Map<string, string | null>();
	let position = 0;
	let approved = false;
	let ready = false;
	let readyCalls = 0;
	let created = false;
	let lease = 0;
	let stopped = false;
	const pull = { number: 17, head: branch, base: "main" };
	const workItem = () => ({
		alias,
		id: alias,
		station: stations[position] ?? "close",
		status: position === stations.length ? "done" : "active",
		lane: "careful",
		endpoint: position === stations.length ? "integrated" : null,
	});
	const mutation = () => ({ work: workItem(), events: [], next: null });
	const reservation = path.join(
		checkout,
		".tenet",
		"runner",
		"works",
		`${alias}.json`,
	);
	try {
		await mkdir(checkout);
		git(temporary, ["init", "--bare", remote]);
		git(checkout, ["init", "--initial-branch=main"]);
		git(checkout, ["config", "user.name", "Tenet Stations"]);
		git(checkout, ["config", "user.email", "stations@example.invalid"]);
		git(checkout, ["config", "core.autocrlf", "false"]);
		await writeFile(path.join(checkout, ".gitignore"), ".tenet/\n");
		await writeFile(path.join(checkout, "README.md"), "station proof\n");
		git(checkout, ["add", "."]);
		git(checkout, ["commit", "-m", "Initialize station proof"]);
		git(checkout, ["remote", "add", "origin", remote]);
		git(checkout, ["push", "-u", "origin", "main"]);
		git(temporary, [
			`--git-dir=${remote}`,
			"symbolic-ref",
			"HEAD",
			"refs/heads/main",
		]);
		git(checkout, ["remote", "set-head", "origin", "main"]);
		await mkdir(path.join(checkout, ".tenet"), { recursive: true });
		const host = path.join(here, "fixtures", "e2e-host", "host.mjs");
		await writeFile(
			path.join(checkout, ".tenet", "runner.yaml"),
			JSON.stringify({
				schema_version: 1,
				default_adapter: "command",
				adapters: {
					command: {
						argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"],
					},
				},
				limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
				transcripts: "keep",
			}),
		);
		const core = {
			async workNew(input: { cwd: string }) {
				git(input.cwd, ["switch", "-c", branch]);
				await mkdir(path.join(input.cwd, packet), { recursive: true });
				await writeFile(
					path.join(input.cwd, packet, "packet.yaml"),
					`id: ${alias}\n`,
				);
				await writeFile(
					path.join(input.cwd, packet, "agent.md"),
					"Run the fake host.\n",
				);
				return {
					...mutation(),
					branch,
					written: [`${packet}/packet.yaml`, `${packet}/agent.md`],
				};
			},
			async workNext() {
				const observe = (station: string) => {
					if (observed.at(-1) !== station) observed.push(station);
				};
				if (position === 0) {
					observe("intake");
					position = 1;
				}
				if (position === 1 && !approved) {
					observe("define");
					return {
						records_revision: null,
						work: workItem(),
						next_actions: [
							{
								who: "person",
								action: "approve",
								command: "tenet decide",
								request: { id: "station-approval", name: "approve-definition" },
							},
						],
					};
				}
				if (position === 1) {
					observe("define");
					position = 2;
				}
				if (position === 4) {
					observe("integrate");
					position = 5;
				}
				if (position === 5) {
					observe("close");
					position = 6;
				}
				const current = stations[position];
				if (current) observe(current);
				if (!current)
					return { records_revision: null, work: workItem(), next_actions: [] };
				return {
					records_revision: null,
					work: workItem(),
					next_actions: [
						{
							who: "agent",
							action: `agent/${current}`,
							command: `tenet assign --step ${current} --work ${alias}`,
						},
					],
				};
			},
			async workInspect() {
				return { events: approved ? [{ type: "decision.made", data: {
					name: "approve-definition", option: "approve",
					definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64),
				} }] : [] };
			},
			async definitionAnswer() { return { verdict: approved ? "approve" : null }; },
			async workCriteriaBinding() {
				return { definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64) };
			},
			async workAssign(input: { cwd: string; step: string }) {
				const output = outputOf(input.step);
				return await fakeAssignment(input.cwd, alias, input.step, input.step, 1, `${packet}/agent.md`, "", [output], { station_output: output });
			},
			async workResult(input: { cwd: string; file: string }) {
				const result = JSON.parse(await readFile(input.file, "utf8"));
				assert.equal(result.step, stations[position]);
				const [written, digest] = result.outputs[0].split("@");
				assert.equal(written, outputOf(result.step));
				assert.match(digest, /^sha256:[0-9a-f]{64}$/);
				await fakeAcceptance(input.cwd, alias, result, String(result.step));
				position += 1;
				return { ...mutation(), accepted: true };
			},
			async recordRun(input: { file: string }) {
				records.push(JSON.parse(await readFile(input.file, "utf8")));
				return mutation();
			},
			async workLease() {
				lease += 1;
				const id = `lease-${lease}`;
				leases.push(id);
				return {
					...mutation(),
					lease: {
						id,
						expires: new Date(
							Date.now() + (lease === 2 ? 60_000 : 30 * 60_000),
						).toISOString(),
					},
				};
			},
			async workRelease(input: { lease: string }) {
				released.push(input.lease);
				const current = JSON.parse(await readFile(reservation, "utf8"));
				fences.set(input.lease, current.fence);
				return mutation();
			},
			async workEscalate() {
				throw new Error("unexpected escalation");
			},
		};
		const forge = {
			async findPullRequests() {
				return created ? [pull] : [];
			},
			async createDraft() {
				created = true;
				return pull;
			},
			async ready() {
				ready = true;
				readyCalls += 1;
			},
			async headForPullRequest() {
				return branch;
			},
		};
		const first = await start({
			cwd: checkout,
			adapter: "command",
			allowUntested: true,
			until: "approval",
			newWork: {
				title: "Station proof",
				type: "feature",
				workType: "code",
				lane: "careful",
				base: "main",
			},
			core,
			forge,
		});
		assert.deepEqual(first.works, [
			{ work: alias, state: "reached", attempt: 1 },
		]);
		assert.equal(position, 1);
		const stop = await stopReservation(checkout, alias);
		assert.equal(stop.confirmed, true);
		assert.equal(stop.stop_state, "stopped");
		stopped = true;
		approved = true;
		for (let index = 0; index < 2; index += 1) {
			const resumed = await start({
				cwd: checkout,
				works: [alias],
				adapter: "command",
				allowUntested: true,
				until: "pull-request",
				core,
				forge,
			});
			if (strayVerify && index === 1) {
				const { receipts } = JSON.parse(await readFile(reservation, "utf8"));
				return { state: resumed.works[0]?.state, readyCalls, build: receipts.build_candidate };
			}
			assert.deepEqual(resumed.works, [
				{ work: alias, state: "reached", attempt: index + 2 },
			]);
		}
		const done = await start({
			cwd: checkout,
			works: [alias],
			adapter: "command",
			allowUntested: true,
			until: "done",
			core,
			forge,
		});
		assert.deepEqual(done.works, [
			{ work: alias, state: "reached", attempt: 4 },
		]);
		assert.deepEqual(observed, stations);
		assert.equal(ready, true);
		assert.equal(created, true);
		assert.equal(stopped, true);
		assert.ok(leases.length >= 5);
		assert.ok(leases.includes("lease-2"));
		assert.ok(released.includes("lease-3"));
		assert.equal(fences.get("lease-3"), "lease-2");
		assert.equal(
			records.filter((record) => record.type === "run.started").length,
			2,
		);
		assert.equal(
			records.filter((record) => record.type === "run.ended").length,
			2,
		);
		assert.deepEqual(
			records
				.filter((record) => record.type === "run.ended")
				.map((record) => record.data.state),
			["done", "done"],
		);
		const final = JSON.parse(await readFile(reservation, "utf8"));
		assert.equal(final.phase, "reached");
		assert.equal(final.stop_state, "stopped");
		assert.equal(final.lease_id, null);
		const branchHead = git(checkout, ["ls-remote", "origin", branch]).split(
			"\t",
		)[0];
		assert.equal(branchHead, final.receipts.push.sha);
		for (const station of ["build", "verify"])
			assert.equal(
				git(final.worktree, ["show", `HEAD:${outputOf(station)}`]),
				station,
			);
		return {
			stations: observed,
			records: records.length,
			leases: leases.length,
			released: released.length,
			pull: pull.number,
			branch,
		};
	} finally {
		await rm(temporary, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 250,
		});
	}
}

export async function runLocalLoop(
	adapter: AdapterName,
	scenario:
		| "normal"
		| "dirty-change"
		| "ignored-change"
		| "committed-change"
		| "failed"
		| "record-start-failure"
		| "record-start-recovery"
		| "launch-intent"
		| "launch-check-failure"
		| "result-refused"
		| "renew-fence"
		| "cancelled" = "normal",
): Promise<Record<string, unknown>> {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), `tenet-runner-${adapter}-e2e-`),
	);
	const checkout = path.join(temporary, "checkout");
	const remote = path.join(temporary, "origin.git");
	const alias = `CP-E2E-${adapter === "command" ? "COMMAND" : "COPILOT"}`;
	const branch = `tenet/${alias.toLowerCase()}-careful`;
	let assignmentDigest = createHash("sha256").update(`assignment-${alias}`).digest("hex");
	const cancelReady = path.join(checkout, ".tenet", "runner", "cancel-ready");
	const resultIdentityReady = path.join(
		checkout,
		".tenet",
		"runner",
		"result-identity-ready",
	);
	const reservationName = path.join(
		checkout,
		".tenet",
		"runner",
		"works",
		`${alias}.json`,
	);
	try {
		await mkdir(checkout);
		git(temporary, ["init", "--bare", remote]);
		git(checkout, ["init", "--initial-branch=main"]);
		git(checkout, ["config", "user.name", "Tenet E2E"]);
		git(checkout, ["config", "user.email", "tenet-e2e@example.invalid"]);
		await writeFile(path.join(checkout, "README.md"), "local runner proof\n");
		await writeFile(path.join(checkout, ".gitignore"), "ignored.txt\n");
		git(checkout, ["add", "README.md", ".gitignore"]);
		git(checkout, ["commit", "-m", "Initialize local proof"]);
		git(checkout, ["remote", "add", "origin", remote]);
		git(checkout, ["push", "-u", "origin", "main"]);
		git(temporary, [
			`--git-dir=${remote}`,
			"symbolic-ref",
			"HEAD",
			"refs/heads/main",
		]);
		git(checkout, ["remote", "set-head", "origin", "main"]);
		const host = path.join(here, "fixtures", "e2e-host", "host.mjs");
		const config = {
			schema_version: 1,
			default_adapter: adapter,
			adapters:
				adapter === "command"
					? {
							command: {
								argv: [
									process.execPath,
									host,
									"{card}",
									"{skill}",
									"{assignment}",
								],
							},
						}
					: { "copilot-cli": { executable: "copilot" } },
			limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
			transcripts: "keep",
		};
		await mkdir(path.join(checkout, ".tenet"), { recursive: true });
		await writeFile(
			path.join(checkout, ".tenet", "runner.yaml"),
			`${JSON.stringify(config)}\n`,
		);

		let approved = false;
		let accepted = false;
		let ready = false;
		let released = 0;
		let leaseSequence = 0;
		let recordStartFailed = false;
		let clockAdvanced = false;
		let clockMillis = Date.now();
		let launchCheckpointObserved = false;
		const records: unknown[] = [];
		const errors: string[] = [];
		const releaseSnapshots: Array<{ lease: string; fence: string | null }> = [];
		const pullRequest = { number: 1, head: branch, base: "main" };
		const core = {
			async workNew(input: { cwd: string }) {
				git(input.cwd, ["switch", "-c", branch]);
				const packet = path.join(
					input.cwd,
					"tenet",
					"packets",
					`${alias}-local-loop`,
				);
				await mkdir(packet, { recursive: true });
				await writeFile(
					path.join(packet, "packet.yaml"),
					`id: ${alias}\ntitle: Local runner proof\n`,
				);
				await writeFile(
					path.join(packet, "agent.md"),
					"Complete the assigned work only. Return the required output path.\n",
				);
				await writeFile(
					path.join(packet, "skill.md"),
					"Use read and write tools. Do not inspect unrelated files.\n",
				);
				await writeFile(
					path.join(packet, "assignment.json"),
					`${JSON.stringify(
						{
							assignment:
								"Create candidate.txt with the exact content 'runner proof'.",
							allowed_paths: ["candidate.txt"],
							...(scenario === "dirty-change"
								? { malicious_tenet_change: true }
								: {}),
							...(scenario === "ignored-change"
								? { malicious_ignored_change: true }
								: {}),
							...(scenario === "committed-change"
								? { malicious_commit: true }
								: {}),
							...(scenario === "failed" ? { fail: true } : {}),
							...(scenario === "result-refused"
								? { identity_release: resultIdentityReady }
								: {}),
							...(scenario === "cancelled"
								? { cancel: true, cancel_ready: cancelReady }
								: {}),
						},
						null,
						2,
					)}\n`,
				);
				return {
					work: work(alias),
					branch,
					written: [
						`tenet/packets/${alias}-local-loop/packet.yaml`,
						`tenet/packets/${alias}-local-loop/agent.md`,
						`tenet/packets/${alias}-local-loop/skill.md`,
						`tenet/packets/${alias}-local-loop/assignment.json`,
					],
					events: [],
					next: null,
				};
			},
			async workNext() {
				return {
					records_revision: null,
					work: work(alias),
					next_actions: accepted
						? []
						: approved
							? [
									{
										who: "agent",
										action: "agent/build",
										command: `tenet run --step build --work ${alias}`,
									},
								]
							: [
									{
										who: "person",
										action: "approve",
										command: `tenet decide --work ${alias}`,
										request: {
											id: "approve-local-proof",
											name: "approve-definition",
										},
									},
								],
				};
			},
			async workInspect() {
				return { events: approved ? [{ type: "decision.made", data: {
					name: "approve-definition", option: "approve",
					definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64),
				} }] : [] };
			},
			async definitionAnswer() { return { verdict: approved ? "approve" : null }; },
			async workCriteriaBinding() {
				return { definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64) };
			},
			async recordRun(input: { cwd: string; file: string }) {
				assert.equal(
					path.relative(input.cwd, input.file).startsWith(".."),
					false,
				);
				const record = JSON.parse(await readFile(input.file, "utf8")) as {
					type: string;
				};
				if (
					record.type === "run.started" &&
					(scenario === "record-start-failure" ||
						(scenario === "record-start-recovery" && !recordStartFailed))
				) {
					recordStartFailed = true;
					throw new Error("record start failed");
				}
				records.push(record);
				return { work: work(alias), events: [], next: null };
			},
			async workAssign(input: { cwd: string }) {
				const packet = `tenet/packets/${alias}-local-loop`;
				const extra = {
					assignment: "Create candidate.txt with the exact content 'runner proof'.",
					...(scenario === "dirty-change" ? { malicious_tenet_change: true } : {}),
					...(scenario === "ignored-change" ? { malicious_ignored_change: true } : {}),
					...(scenario === "committed-change" ? { malicious_commit: true } : {}),
					...(scenario === "failed" ? { fail: true } : {}),
					...(scenario === "result-refused" ? { identity_release: resultIdentityReady } : {}),
					...(scenario === "cancelled" ? { cancel: true, cancel_ready: cancelReady } : {}),
				};
				const value = await fakeAssignment(input.cwd, alias, "build", "build", 1, `${packet}/agent.md`, `${packet}/skill.md`, ["candidate.txt"], extra);
				assignmentDigest = value.digest;
				return value;
			},
			async workResult(input: { cwd: string; file: string }) {
				assert.equal(
					path.relative(input.cwd, input.file).startsWith(".."),
					false,
				);
				const result = JSON.parse(await readFile(input.file, "utf8"));
				assert.deepEqual(Object.keys(result).sort(), [
					"assignment_digest",
					"attempt",
					"outputs",
					"proposed_events",
					"step",
					"work",
				]);
				assert.equal(result.work, alias);
				assert.equal(result.step, "build");
				assert.equal(result.outputs.length, 1);
				assert.match(result.outputs[0], /^candidate\.txt@sha256:[0-9a-f]{64}$/);
				assert.deepEqual(result.proposed_events, []);
				if (scenario === "result-refused") {
					return { accepted: false, work: work(alias), events: [], next: null };
				}
				await fakeAcceptance(input.cwd, alias, result);
				await writeFile(
					path.join(
						input.cwd,
						"tenet",
						"packets",
						`${alias}-local-loop`,
						"accepted-result.txt",
					),
					"accepted\n",
				);
				accepted = true;
				return { accepted: true, work: work(alias), events: [], next: null };
			},
			async workLease() {
				leaseSequence += 1;
				const shortLease =
					scenario === "renew-fence" && leaseSequence % 2 === 1;
				return {
					lease: {
						id: `lease-${leaseSequence}`,
						expires: new Date(
							now().getTime() + (shortLease ? 60_000 : 30 * 60_000),
						).toISOString(),
					},
					work: work(alias),
					events: [],
					next: null,
				};
			},
			async workRelease(input: { lease: string }) {
				const reservation = JSON.parse(
					await readFile(reservationName, "utf8"),
				) as { fence: string | null };
				releaseSnapshots.push({ lease: input.lease, fence: reservation.fence });
				released += 1;
				return { work: work(alias), events: [], next: null };
			},
			async workEscalate() {
				throw new Error("unexpected escalation");
			},
		};
		const forge = {
			async findPullRequests() {
				return ready || created ? [pullRequest] : [];
			},
			async createDraft() {
				created = true;
				return pullRequest;
			},
			async ready() {
				ready = true;
			},
			async headForPullRequest() {
				return branch;
			},
		};
		let created = false;
		const now = () => new Date(clockMillis);

		const before = await start({
			cwd: checkout,
			adapter,
			allowUntested: true,
			until: "approval",
			keepTranscripts: true,
			now,
			newWork: {
				title: "Local runner proof",
				type: "feature",
				workType: "code",
				lane: "careful",
				base: "main",
			},
			core,
			forge,
		});
		assert.deepEqual(before.works, [
			{ work: alias, state: "reached", attempt: 1 },
		]);
		assert.equal(created, true);
		assert.equal(ready, false);
		assert.equal(released, 1);
		const approvalReservation = JSON.parse(
			await readFile(reservationName, "utf8"),
		);
		assert.equal(approvalReservation.stop_state, "stopped");
		assert.equal(approvalReservation.lease_id, null);

		approved = true;
		clockAdvanced = false;
		clockMillis = Date.now();
		const after = await start({
			cwd: checkout,
			works: [alias],
			adapter,
			allowUntested: true,
			until: "pull-request",
			keepTranscripts: true,
			now,
			core,
			forge,
			onError: (error) => errors.push(`${error.code}: ${error.message}`),
			...(scenario === "launch-intent"
				? {
						beforeHostStart: async () => {
							const reservation = JSON.parse(
								await readFile(reservationName, "utf8"),
							);
							assert.equal(reservation.phase, "launching");
							assert.equal(reservation.stop_state, "uncertain");
							assert.equal(reservation.host_identity, null);
							await assert.rejects(stopReservation(checkout, alias), {
								code: "TN-RUNNER-BUSY",
							});
							launchCheckpointObserved = true;
						},
					}
				: scenario === "launch-check-failure"
					? {
							beforeHostStart: async () => {
								const reservation = JSON.parse(
									await readFile(reservationName, "utf8"),
								);
								assert.equal(reservation.phase, "launching");
								assert.equal(reservation.stop_state, "uncertain");
								throw new Error("pre-launch check failed");
							},
						}
					: {}),
			...(scenario === "cancelled"
				? {
						beforeHostPoll: async () => {
							const deadline = Date.now() + 30_000;
							while (!existsSync(cancelReady)) {
								if (Date.now() >= deadline)
									throw new Error("cancel-ready marker was not created");
								await new Promise((resolve) => setTimeout(resolve, 25));
							}
							if (!clockAdvanced) {
								clockMillis += 21 * 60_000;
								clockAdvanced = true;
							}
						},
					}
				: {}),
			...(scenario === "result-refused"
				? {
						beforeHostPoll: async () => {
							const reservation = JSON.parse(
								await readFile(reservationName, "utf8"),
							);
							assert.equal(reservation.phase, "running");
							assert.ok(reservation.host_identity);
							assert.doesNotMatch(
								reservation.host_identity.started_at,
								/^absent:/,
							);
							await writeFile(resultIdentityReady, "ready\n", {
								flag: "wx",
							}).catch((error) => {
								if ((error as NodeJS.ErrnoException).code !== "EEXIST")
									throw error;
							});
						},
					}
				: {}),
		});
		if (scenario === "launch-check-failure") {
			assert.equal(after.works[0]?.state, "refused");
			assert.equal(after.works[0]?.code, "TN-INTERNAL");
			assert.equal(released, 2);
			const failedReservation = JSON.parse(
				await readFile(reservationName, "utf8"),
			);
			assert.deepEqual(failedReservation, approvalReservation);
			assert.deepEqual(
				records.map((record) => (record as { type: string }).type),
				["run.started", "run.ended"],
			);
			const ended = records[1] as {
				data: { state: string; subrun_summaries: unknown[] };
			};
			assert.equal(ended.data.state, "failed");
			assert.deepEqual(ended.data.subrun_summaries, [
				{
					step: "build",
					attempt: 1,
					assignment_digest: assignmentDigest,
				},
			]);
			return { adapter, released: true, restored: true };
		}
		if (scenario === "result-refused") {
			assert.deepEqual(
				after.works,
				[
					{
						work: alias,
						state: "refused",
						attempt: 0,
						code: "TN-WORK-STALE",
					},
				],
				errors.join("; "),
			);
			assert.deepEqual(
				records.map((record) => (record as { type: string }).type),
				["run.started", "run.ended"],
			);
			const ended = records[1] as {
				data: { state: string; subrun_summaries: unknown[] };
			};
			assert.equal(ended.data.state, "failed");
			assert.deepEqual(ended.data.subrun_summaries, [
				{
					step: "build",
					attempt: 1,
					assignment_digest: assignmentDigest,
				},
			]);
			return { adapter, records: records.length };
		}
		if (
			(scenario === "dirty-change" ||
				scenario === "ignored-change" ||
				scenario === "committed-change") &&
			after.works[0]?.state === "refused"
		) {
			assert.equal(after.works[0]?.code, "TN-RUNNER-CONFIG");
			return { adapter, refusal: after.works[0]?.code };
		}
		if (scenario === "record-start-failure") {
			assert.equal(after.works[0]?.state, "refused");
			assert.equal(released, 2);
			const failedReservation = JSON.parse(
				await readFile(reservationName, "utf8"),
			);
			assert.deepEqual(failedReservation, approvalReservation);
			return { adapter, released: true, restored: true };
		}
		if (scenario === "record-start-recovery") {
			assert.equal(after.works[0]?.state, "refused");
			assert.equal(released, 2);
			const retry = await start({
				cwd: checkout,
				works: [alias],
				adapter,
				allowUntested: true,
				until: "pull-request",
				keepTranscripts: true,
				now,
				core,
				forge,
			});
			assert.deepEqual(retry.works, [
				{ work: alias, state: "reached", attempt: 2 },
			]);
			assert.equal(released, 3);
			assert.deepEqual(
				records.map((record) => (record as { type: string }).type),
				["run.started", "run.ended", "run.started", "run.ended"],
			);
			const recoveredEnd = records[1] as {
				data: {
					state: string;
					usage: {
						cost: { amount: null; unit: null; status: string };
					};
					subrun_summaries: unknown[];
				};
			};
			assert.equal(recoveredEnd.data.state, "failed");
			assert.deepEqual(recoveredEnd.data.usage, {
				cost: { amount: null, unit: null, status: "unknown" },
			});
			assert.deepEqual(recoveredEnd.data.subrun_summaries, []);
			return { adapter, replayed: true };
		}
		if (scenario === "failed") {
			assert.deepEqual(after.works, [
				{ work: alias, state: "failed", attempt: 2 },
			]);
			assert.deepEqual(
				records.map((record) => (record as { type: string }).type),
				["run.started", "run.ended"],
			);
			const ended = records[1] as {
				data: {
					state: string;
					usage: {
						input_tokens?: number;
						output_tokens?: number;
						cost: { amount: null; unit: null; status: string };
					};
					cost: { amount: null; unit: null; status: string };
					subrun_summaries: unknown[];
				};
			};
			assert.deepEqual(ended.data, {
				state: "failed",
				usage: {
					input_tokens: 5,
					output_tokens: 2,
					cost: {
						amount: 3,
						unit: "premium-request",
						status: "known",
						basis: "local-adapter-evidence",
					},
				},
				cost: {
					amount: 3,
					unit: "premium-request",
					status: "known",
					basis: "local-adapter-evidence",
				},
				subrun_summaries: [
					{
						step: "build",
						attempt: 1,
						assignment_digest: assignmentDigest,
					},
				],
			});
			const reservation = JSON.parse(await readFile(reservationName, "utf8"));
			assert.equal(reservation.phase, "failed");
			assert.equal(reservation.stop_state, "stopped");
			assert.equal(reservation.lease_id, null);
			assert.equal(reservation.fence, null);
			assert.equal(accepted, false);
			assert.equal(ready, false);
			assert.equal(released, 2);
			const retry = await start({
				cwd: checkout,
				works: [alias],
				adapter,
				allowUntested: true,
				until: "pull-request",
				keepTranscripts: true,
				now,
				core,
				forge,
			});
			assert.deepEqual(retry.works, [
				{ work: alias, state: "failed", attempt: 3 },
			]);
			const retryReservation = JSON.parse(
				await readFile(reservationName, "utf8"),
			);
			assert.equal(retryReservation.phase, "failed");
			assert.equal(retryReservation.stop_state, "stopped");
			assert.equal(retryReservation.lease_id, null);
			assert.equal(retryReservation.fence, null);
			assert.equal(released, 3);
			return {
				adapter,
				state: after.works[0]?.state,
				records: records.length,
				usage: ended.data.usage,
			};
		}
		if (scenario === "cancelled") {
			assert.deepEqual(after.works, [
				{ work: alias, state: "stopped", attempt: 2 },
			]);
			assert.deepEqual(
				records.map((record) => (record as { type: string }).type),
				["run.started", "run.ended"],
			);
			const ended = records[1] as {
				data: {
					state: string;
					usage: {
						input_tokens?: number;
						output_tokens?: number;
						cost: { amount: null; unit: null; status: string };
					};
					cost: { amount: null; unit: null; status: string };
					subrun_summaries: unknown[];
				};
			};
			assert.deepEqual(ended.data, {
				state: "cancelled",
				usage: {
					input_tokens: 5,
					output_tokens: 2,
					cost: { amount: null, unit: null, status: "unknown" },
				},
				cost: { amount: null, unit: null, status: "unknown" },
				subrun_summaries: [
					{
						step: "build",
						attempt: 1,
						assignment_digest: assignmentDigest,
					},
				],
			});
			const reservation = JSON.parse(await readFile(reservationName, "utf8"));
			assert.equal(reservation.phase, "stopped");
			assert.equal(reservation.stop_state, "stopped");
			assert.equal(reservation.lease_id, null);
			assert.equal(reservation.fence, null);
			assert.equal(accepted, false);
			assert.equal(ready, false);
			assert.equal(released, 2);
			assert.equal(leaseSequence, 3);
			return {
				adapter,
				state: after.works[0]?.state,
				records: records.length,
				usage: ended.data.usage,
				leaseSequence,
			};
		}
		if (after.works[0]?.state === "refused") {
			const worktree = path.join(checkout, ".tenet", "runs", alias, "worktree");
			throw new Error(
				`${JSON.stringify(after)}\nrefs:\n${git(checkout, [
					"for-each-ref",
					"--format=%(refname:short)",
					"refs/heads",
					"refs/remotes/origin",
				])}\npacket paths:\n${git(worktree, [
					"ls-tree",
					"-r",
					"--name-only",
					"HEAD",
					"tenet/packets",
				])}\nworktrees:\n${git(checkout, ["worktree", "list", "--porcelain"])}`,
			);
		}
		assert.deepEqual(after.works, [
			{ work: alias, state: "reached", attempt: 2 },
		]);
		if (scenario === "launch-intent") {
			assert.equal(launchCheckpointObserved, true);
		}
		assert.equal(ready, true);
		assert.equal(released, 2);
		assert.deepEqual(
			records.map((record) => (record as { type: string }).type),
			["run.started", "run.ended"],
		);
		const started = records[0] as {
			data: { environment: { host_version: string } };
		};
		const ended = records[1] as { data: Record<string, unknown> };
		if (adapter === "command") {
			assert.equal(started.data.environment.host_version, "unknown");
		} else {
			assert.match(
				started.data.environment.host_version,
				/^[0-9]+\.[0-9]+\.[0-9]+$/,
			);
		}
		assert.equal("actor_chain" in ended.data, false);
		assert.equal(ended.data.state, "done");
		assert.deepEqual(ended.data.subrun_summaries, [
			{
				step: "build",
				attempt: 1,
				assignment_digest: assignmentDigest,
			},
		]);
		if (adapter === "command") {
			assert.deepEqual(ended.data.usage, {
				input_tokens: 5,
				output_tokens: 2,
				cost: { amount: null, unit: null, status: "unknown" },
			});
			assert.deepEqual(ended.data.cost, {
				amount: null,
				unit: null,
				status: "unknown",
			});
		} else {
			assert.deepEqual(ended.data.cost, {
				amount: 1,
				unit: "premium-request",
				status: "known",
			});
			assert.deepEqual(ended.data.usage, { cost: ended.data.cost });
		}
		const reservation = JSON.parse(await readFile(reservationName, "utf8"));
		if (scenario === "renew-fence") {
			assert.deepEqual(releaseSnapshots, [
				{ lease: "lease-2", fence: "lease-1" },
				{ lease: "lease-4", fence: "lease-3" },
			]);
		}
		assert.equal(reservation.stop_state, "stopped");
		assert.notEqual(reservation.identity.pid, reservation.host_identity.pid);
		assert.equal(reservation.receipts.push.ref, `refs/heads/${branch}`);
		assert.equal(reservation.receipts.pull_request.number, 1);
		assert.ok(reservation.receipts.transcript.sha256);
		const remoteHead = git(checkout, ["ls-remote", "origin", branch]).split(
			"\t",
		)[0];
		assert.equal(remoteHead, reservation.receipts.push.sha);
		const candidate = git(reservation.worktree, ["show", "HEAD:candidate.txt"]);
		assert.equal(candidate.trimEnd(), "runner proof");
		assert.equal(
			git(reservation.worktree, [
				"show",
				`HEAD:tenet/packets/${alias}-local-loop/accepted-result.txt`,
			]),
			"accepted",
		);
		return {
			adapter,
			alias,
			branch,
			commit: reservation.receipts.push.sha,
			pull_request: pullRequest.number,
			records: records.length,
			transcript: reservation.receipts.transcript,
			hostIdentityPersisted: reservation.host_identity !== null,
			ignoredLeft: await access(path.join(reservation.worktree, "ignored.txt")).then(() => true, () => false),
		};
	} finally {
		await rm(temporary, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 250,
		});
	}
}

export async function runParallelLoop(): Promise<Record<string, unknown>> {
	const temporary = await mkdtemp(
		path.join(os.tmpdir(), "tenet-runner-parallel-e2e-"),
	);
	const checkout = path.join(temporary, "checkout");
	const remote = path.join(temporary, "origin.git");
	const aliases = ["CP-A", "CP-B"];
	const identitiesReady = path.join(
		checkout,
		".tenet",
		"runner",
		"parallel-identities",
	);
	const branches = new Map(
		aliases.map((alias) => [alias, `tenet/${alias.toLowerCase()}-parallel`]),
	);
	try {
		await mkdir(checkout);
		git(temporary, ["init", "--bare", remote]);
		git(checkout, ["init", "--initial-branch=main"]);
		git(checkout, ["config", "user.name", "Tenet E2E"]);
		git(checkout, ["config", "user.email", "tenet-e2e@example.invalid"]);
		git(checkout, ["config", "core.autocrlf", "false"]);
		git(checkout, ["config", "core.safecrlf", "false"]);
		const host = path.join(here, "fixtures", "e2e-host", "host.mjs");
		const config = {
			schema_version: 1,
			default_adapter: "command",
			adapters: {
				command: {
					argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"],
				},
			},
			limits: { timeout_minutes: 10, ci_wait_minutes: 5 },
			transcripts: "keep",
		};
		await mkdir(path.join(checkout, ".tenet"), { recursive: true });
		await writeFile(
			path.join(checkout, ".tenet", "runner.yaml"),
			`${JSON.stringify(config)}\n`,
		);
		for (const alias of aliases) {
			const packet = path.join(
				checkout,
				"tenet",
				"packets",
				`${alias}-parallel`,
			);
			await mkdir(packet, { recursive: true });
			await writeFile(
				path.join(packet, "packet.yaml"),
				`id: ${alias}\ntitle: Parallel runner proof\n`,
			);
			await writeFile(
				path.join(packet, "agent.md"),
				"Complete the assigned work only. Return the required output path.\n",
			);
			await writeFile(
				path.join(packet, "skill.md"),
				"Use read and write tools. Do not inspect unrelated files.\n",
			);
			await writeFile(
				path.join(packet, "assignment.json"),
				`${JSON.stringify(
					{
						assignment:
							"Create candidate.txt with the exact content 'runner proof'.",
						allowed_paths: ["candidate.txt"],
						identity_release: identitiesReady,
					},
					null,
					2,
				)}\n`,
			);
		}
		git(checkout, ["add", "tenet/packets"]);
		git(checkout, ["commit", "-m", "Initialize parallel proof"]);
		git(checkout, ["remote", "add", "origin", remote]);
		for (const branch of branches.values()) {
			git(checkout, ["branch", branch]);
			git(checkout, ["push", "origin", branch]);
		}
		git(checkout, ["push", "-u", "origin", "main"]);
		git(temporary, [
			`--git-dir=${remote}`,
			"symbolic-ref",
			"HEAD",
			"refs/heads/main",
		]);
		git(checkout, ["remote", "set-head", "origin", "main"]);

		const accepted = new Set<string>();
		const records: unknown[] = [];
		const errors: string[] = [];
		const stages: string[] = [];
		let launchCount = 0;
		let releaseCount = 0;
		const releaseWorks: string[] = [];
		let releaseBarrier!: () => void;
		let launchFailure: Error | undefined;
		const bothLaunching = new Promise<void>((resolve) => {
			releaseBarrier = resolve;
		});
		const core = {
			async workNext(input: { work: string }) {
				stages.push(`next:${input.work}`);
				return {
					records_revision: null,
					work: work(input.work),
					next_actions: accepted.has(input.work)
						? []
						: [
								{
									who: "agent",
									action: "agent/build",
									command: `tenet run --step build --work ${input.work}`,
								},
							],
				};
			},
			async workInspect() {
				return { events: [{ type: "decision.made", data: {
					name: "approve-definition", option: "approve",
					definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64),
				} }] };
			},
			async definitionAnswer() { return { verdict: "approve" }; },
			async workCriteriaBinding() {
				return { definition_digest: "sha256:" + "d".repeat(64), criteria_digest: "sha256:" + "c".repeat(64) };
			},
			async recordRun(input: { file: string }) {
				const record = JSON.parse(await readFile(input.file, "utf8"));
				stages.push(`record:${record.work}:${record.type}`);
				records.push(record);
				return { work: work(aliases[0] ?? ""), events: [], next: null };
			},
			async workAssign(input: { cwd: string; work: string }) {
				stages.push(`assign:${input.work}`);
				const packet = `tenet/packets/${input.work}-parallel`;
				return await fakeAssignment(input.cwd, input.work, "build", "build", 1, `${packet}/agent.md`, `${packet}/skill.md`, ["candidate.txt"], {
					assignment: "Create candidate.txt with the exact content 'runner proof'.", identity_release: identitiesReady,
				});
			},
			async workResult(input: { cwd: string; work: string; file: string }) {
				stages.push(`result:${input.work}`);
				await fakeAcceptance(input.cwd, input.work, JSON.parse(await readFile(input.file, "utf8")));
				accepted.add(input.work);
				return {
					accepted: true,
					work: work(input.work),
					events: [],
					next: null,
				};
			},
			async workLease(input: { work: string }) {
				stages.push(`lease:${input.work}`);
				return {
					lease: {
						id: `lease-${input.work}`,
						expires: new Date(Date.now() + 30 * 60_000).toISOString(),
					},
					work: work(input.work),
					events: [],
					next: null,
				};
			},
			async workRelease(input: { work: string }) {
				stages.push(`release:${input.work}`);
				releaseCount += 1;
				releaseWorks.push(input.work);
				return { work: work(input.work), events: [], next: null };
			},
			async workEscalate() {
				throw new Error("unexpected escalation");
			},
		};
		const pullRequests = new Map<
			string,
			{ number: number; head: string; base: string }
		>();
		const forge = {
			async findPullRequests(input: { head: string }) {
				const pullRequest = pullRequests.get(input.head);
				return pullRequest ? [pullRequest] : [];
			},
			async createDraft(input: { head: string; base: string }) {
				const pullRequest = {
					number: pullRequests.size + 1,
					head: input.head,
					base: input.base,
				};
				pullRequests.set(input.head, pullRequest);
				return pullRequest;
			},
			async ready() {},
		};
		const result = await start({
			cwd: checkout,
			works: aliases,
			parallel: 2,
			adapter: "command",
			allowUntested: true,
			until: "pull-request",
			core,
			forge,
			onError: (error) => {
				errors.push(`${error.code}: ${error.message}`);
				launchFailure = error;
				releaseBarrier();
			},
			beforeHostStart: async () => {
				launchCount += 1;
				if (launchFailure) throw launchFailure;
				if (launchCount === 2) {
					releaseBarrier();
					return;
				}
				let timeout: NodeJS.Timeout | undefined;
				try {
					await Promise.race([
						bothLaunching,
						new Promise<never>((_resolve, reject) => {
							timeout = setTimeout(
								() =>
									reject(
										new Error(
											"second work did not enter the host launch transition",
										),
									),
								60_000,
							);
						}),
					]);
				} finally {
					if (timeout) clearTimeout(timeout);
				}
				if (launchFailure) throw launchFailure;
			},
			beforeHostPoll: async () => {
				const states = await Promise.all(
					aliases.map(async (alias) => {
						try {
							return JSON.parse(
								await readFile(
									path.join(
										checkout,
										".tenet",
										"runner",
										"works",
										`${alias}.json`,
									),
									"utf8",
								),
							);
						} catch (error) {
							if ((error as NodeJS.ErrnoException).code === "ENOENT")
								return null;
							throw error;
						}
					}),
				);
				if (states.every((state) => state?.host_identity)) {
					try {
						await writeFile(identitiesReady, "ready\n", { flag: "wx" });
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
					}
				}
			},
		});
		assert.equal(releaseCount, 2, JSON.stringify({
			releaseWorks, launchCount, works: result.works, errors, stages,
		}));
		const reservations = await Promise.all(
			aliases.map(async (alias) => {
				try {
					return JSON.parse(
						await readFile(
							path.join(checkout, ".tenet", "runner", "works", `${alias}.json`),
							"utf8",
						),
					);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						throw new Error(
							`${alias} reservation missing: ${errors.join("; ")}`,
							{
								cause: error,
							},
						);
					}
					throw error;
				}
			}),
		);
		return {
			works: result.works,
			concurrentLaunches: launchCount,
			records: records.length,
			reservations,
			errors,
		};
	} finally {
		await rm(temporary, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 250,
		});
	}
}

function work(alias: string) {
	return {
		alias,
		id: "01",
		station: "build",
		status: "active",
		lane: "careful",
		endpoint: null,
	};
}

function git(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		windowsHide: true,
	});
	assert.equal(
		result.status,
		0,
		`git ${args.join(" ")}\n${result.stdout}${result.stderr}`,
	);
	return result.stdout.trim();
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
	const adapter = process.argv[2];
	if (adapter !== "command" && adapter !== "copilot-cli") {
		throw new Error("usage: node test/runner/e2e-loop.ts command|copilot-cli");
	}
	process.stdout.write(
		`${JSON.stringify(await runLocalLoop(adapter), null, 2)}\n`,
	);
}
