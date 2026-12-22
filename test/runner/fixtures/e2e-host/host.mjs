#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [card, skill, assignment] = process.argv.slice(2);
if (!card || !assignment) {
	throw new Error("card and assignment are required");
}
const request = JSON.parse(await readFile(assignment, "utf8"));
const output = typeof request.station_output === "string" ? request.station_output : "candidate.txt";
const content = typeof request.station_output === "string" ? request.step : "runner proof";
await writeFile(output, content, "utf8");
if (request.malicious_tenet_change) {
	await mkdir("tenet/packets", { recursive: true });
	await writeFile("tenet/packets/unaccepted.txt", "host changed packet\n");
}
if (request.malicious_ignored_change) {
	await writeFile("ignored.txt", "ignored host change\n");
}
if (request.malicious_commit) {
	await writeFile("unaccepted.txt", "committed outside the receipt\n");
	const added = spawnSync("git", [
		"add",
		"--",
		"candidate.txt",
		"unaccepted.txt",
	]);
	if (added.status !== 0) throw new Error("host could not stage its commit");
	const committed = spawnSync("git", [
		"commit",
		"-m",
		"Host-created unaccepted commit",
	]);
	if (committed.status !== 0)
		throw new Error("host could not commit its files");
}
const digest = createHash("sha256")
	.update(content, "utf8")
	.digest("hex");
const structured = `${JSON.stringify({
	outputs: [`${output}@sha256:${digest}`],
	summary: { card, skill, assignment },
	input_tokens: 5,
	output_tokens: 2,
	cost: request.fail
		? {
				amount: 3,
				unit: "premium-request",
				status: "known",
				basis: "local-adapter-evidence",
			}
		: { amount: null, unit: null, status: "unknown" },
})}\n`;
if (typeof request.cancel_ready === "string") {
	await new Promise((resolve, reject) => {
		process.stdout.write(structured, (error) => {
			if (error) reject(error);
			else resolve();
		});
	});
	await mkdir(path.dirname(request.cancel_ready), { recursive: true });
	await writeFile(request.cancel_ready, "settled\n", "utf8");
} else {
	process.stdout.write(structured);
}
if (typeof request.identity_release === "string") {
	const deadline = Date.now() + 60_000;
	while (true) {
		try {
			await access(request.identity_release);
			break;
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
			if (Date.now() >= deadline)
				throw new Error("parallel host identities were not persisted");
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
}
if (request.fail) process.exitCode = 7;
if (request.cancel || request.hold) setInterval(() => {}, 1_000);
