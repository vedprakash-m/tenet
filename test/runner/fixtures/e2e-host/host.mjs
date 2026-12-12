#!/usr/bin/env node
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

const [card, skill, assignment] = process.argv.slice(2);
if (!card || !skill || !assignment) {
	throw new Error("card, skill and assignment are required");
}
await writeFile("candidate.txt", "runner proof", "utf8");
const digest = createHash("sha256").update("runner proof", "utf8").digest("hex");
process.stdout.write(
	`${JSON.stringify({
		outputs: [`candidate.txt@sha256:${digest}`],
		summary: { card, skill, assignment },
		cost: { amount: null, unit: null, status: "unknown" },
	})}\n`,
);
