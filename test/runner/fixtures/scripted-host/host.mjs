#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const [card, skill, assignment] = process.argv.slice(2);
if (!card || !skill || !assignment) {
	throw new Error("card, skill and assignment are required");
}
if ([card, skill, assignment].some((value) => value.includes("{"))) {
	throw new Error("placeholder leaked");
}
const source = await readFile(assignment, "utf8");
const digest = createHash("sha256").update("candidate", "utf8").digest("hex");
await new Promise((resolve) => setTimeout(resolve, 2_500));
process.stdout.write(
	`${JSON.stringify({
		outputs: [`candidate.txt@sha256:${digest}`],
		summary: { card, skill, assignment, assignment_bytes: source.length },
		cost: { amount: null, unit: null, status: "unknown" },
	})}\n`,
);
