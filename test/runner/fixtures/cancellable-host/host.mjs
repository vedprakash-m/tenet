#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

const [ready] = process.argv.slice(2);
if (!ready) throw new Error("ready path is required");
const structured = `${JSON.stringify({
	outputs: [],
	summary: { cancellable: true },
	input_tokens: 4,
	output_tokens: 2,
	cost: { amount: 1, unit: "premium-request", status: "known" },
})}\n`;
await new Promise((resolve, reject) => {
	process.stdout.write(structured, (error) => {
		if (error) reject(error);
		else resolve();
	});
});
await writeFile(ready, "settled\n", "utf8");
setInterval(() => {}, 1_000);
