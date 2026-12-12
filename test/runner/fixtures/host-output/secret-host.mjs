#!/usr/bin/env node
await new Promise((resolve) => setTimeout(resolve, 2_500));
process.stdout.write(
	`${JSON.stringify({
		outputs: [],
		summary: `token=${process.env.TENET_RUNNER_TOKEN}`,
	})}\n`,
);
