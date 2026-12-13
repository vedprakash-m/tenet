#!/usr/bin/env node

process.stdout.write(
	`${JSON.stringify({
		outputs: [],
		summary: { cancellable: true },
		input_tokens: 4,
		output_tokens: 2,
		cost: { amount: 1, unit: "premium-request", status: "known" },
	})}\n`,
);
setInterval(() => {}, 1_000);
