import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jcs, sha256 } from "../../../dist/core/hash.js";

const checkout = process.argv[2];
const fault = process.argv[3];
const root = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const { start, stopReservation } = await import(
	"../../../runner/dist/index.js"
);
const alias = "CP-FAULT";
const branch = "tenet/cp-fault-recovery";
const packet = `tenet/packets/${alias}-recovery`;
const statePath = path.join(checkout, ".tenet", "fault.json");
const marker = path.join(checkout, ".tenet", "fault-marker");
const state = existsSync(statePath)
	? JSON.parse(readFileSync(statePath, "utf8"))
	: { leases: 0, created: false, completed: false };
const save = () => writeFileSync(statePath, JSON.stringify(state));
const git = (cwd, args) => {
	const child = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		windowsHide: true,
	});
	if (child.status !== 0) throw new Error(child.stderr);
	return child.stdout.trim();
};
const kill = (phase) => {
	if (fault !== phase) return;
	save();
	writeFileSync(marker, phase);
	process.kill(process.pid, "SIGKILL");
};
const work = () => ({
	alias,
	id: alias,
	station: "build",
	status: state.completed ? "done" : "active",
	lane: "careful",
	endpoint: state.completed ? "integrated" : null,
});
const mutation = () => ({ work: work(), events: [], next: null });
const pull = { number: 23, head: branch, base: "main" };
const core = {
	async workNew(input) {
		const branchExists = git(input.cwd, ["branch", "--list", branch]);
		if (branchExists) git(input.cwd, ["switch", branch]);
		else git(input.cwd, ["switch", "-c", branch]);
		mkdirSync(path.join(input.cwd, packet), { recursive: true });
		writeFileSync(
			path.join(input.cwd, packet, "packet.yaml"),
			`id: ${alias}\n`,
		);
		writeFileSync(
			path.join(input.cwd, packet, "agent.md"),
			"Run the fake host.\n",
		);
		kill("reserving");
		return {
			...mutation(),
			branch,
			written: [`${packet}/packet.yaml`, `${packet}/agent.md`],
		};
	},
	async workNext() {
		return {
			records_revision: null,
			work: work(),
			next_actions: state.completed
				? []
				: [
						{
							who: "agent",
							action: "agent/build",
							command: `tenet assign --step build --work ${alias}`,
						},
					],
		};
	},
	async workAssign(input) {
		const filename = `.tenet/runs/${alias}/assignments/build-build-1.json`;
		const assignment = {
			schema_version: 1,
			work: alias,
			station: "build",
			step: "build",
			attempt: 1,
			card: `${packet}/agent.md`,
			allowed_paths: ["candidate.txt"],
			hold: fault === "launching",
		};
		const digest = "sha256:" + sha256(jcs(assignment));
		mkdirSync(path.dirname(path.join(input.cwd, filename)), { recursive: true });
		writeFileSync(path.join(input.cwd, filename), JSON.stringify(assignment, null, 2) + "\n");
		writeFileSync(path.join(input.cwd, filename.replace(/\.json$/, ".receipt.json")), JSON.stringify({
			assignment_digest: digest, fence: null, actor: "fixture",
			card: { name: assignment.card, digest: "sha256:" + sha256("fixture") }, inputs: [], checked_at: "2026-01-01T00:00:00Z",
		}, null, 2) + "\n");
		return { assignment, digest, path: filename };
	},
	async workResult(input) {
		const result = JSON.parse(readFileSync(input.file, "utf8"));
		const digest = "sha256:" + sha256(jcs(result));
		const resultPath = `.tenet/runs/${alias}/results/build-build-1.json`;
		const journal = `.tenet/runs/${alias}/journal/${sha256(digest)}.json`;
		const accepted = { ...result, accepted_at: "2026-01-01T00:00:00Z", digest };
		mkdirSync(path.dirname(path.join(input.cwd, resultPath)), { recursive: true });
		mkdirSync(path.dirname(path.join(input.cwd, journal)), { recursive: true });
		writeFileSync(path.join(input.cwd, resultPath), JSON.stringify(accepted, null, 2) + "\n");
		writeFileSync(path.join(input.cwd, journal), JSON.stringify({ result: accepted, result_path: resultPath, events: [] }, null, 2) + "\n");
		state.completed = true;
		save();
		return { ...mutation(), accepted: true };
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
	async recordRun() {
		return mutation();
	},
	async workLease() {
		state.leases += 1;
		save();
		if (state.leases === 1) kill("leasing");
		if (state.leases > 1) kill("renewing");
		return {
			...mutation(),
			lease: {
				id: `lease-${state.leases}`,
				expires: new Date(
					Date.now() +
						(fault === "renewing" && state.leases === 1 ? 60_000 : 30 * 60_000),
				).toISOString(),
			},
		};
	},
	async workRelease() {
		return mutation();
	},
	async workEscalate() {
		throw new Error("unexpected escalation");
	},
};
const forge = {
	async findPullRequests() {
		return state.created ? [pull] : [];
	},
	async createDraft() {
		kill("publishing");
		state.created = true;
		save();
		return pull;
	},
	async ready() {},
	async headForPullRequest() {
		return branch;
	},
};
if (fault === "stop") {
	const work = process.argv[4];
	assert.ok(work);
	const stopped = await stopReservation(checkout, work);
	process.stdout.write(JSON.stringify(stopped));
} else {
	const result = await start({
		cwd: checkout,
		adapter: "command",
		allowUntested: true,
		until: "pull-request",
		newWork: {
			title: "Fault recovery",
			type: "feature",
			workType: "code",
			lane: "careful",
			base: "main",
		},
		core,
		forge,
		...(fault === "launching"
			? { beforeHostPoll: async () => kill("launching") }
			: {}),
	});
	process.stdout.write(JSON.stringify(result));
}
assert.ok(existsSync(root));
