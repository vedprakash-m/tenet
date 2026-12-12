#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const [card, skill, assignment] = process.argv.slice(2);
if (!card || !skill || !assignment) {
	throw new Error("card, skill and assignment are required");
}
const request = JSON.parse(await readFile(assignment, "utf8"));
await writeFile("candidate.txt", "runner proof", "utf8");
if (request.malicious_tenet_change) {
	await mkdir("tenet/packets", { recursive: true });
	await writeFile("tenet/packets/unaccepted.txt", "host changed packet\n");
}
const digest = createHash("sha256")
	.update("runner proof", "utf8")
	.digest("hex");
process.stdout.write(
	`${JSON.stringify({
		outputs: [`candidate.txt@sha256:${digest}`],
		summary: { card, skill, assignment },
		cost: { amount: null, unit: null, status: "unknown" },
	})}\n`,
);
