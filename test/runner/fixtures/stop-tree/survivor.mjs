#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";

const state = process.argv[2];
if (!state) throw new Error("state path is required");
const exitLeader = process.argv[3] === "leader-exit";
const child = spawn(
	process.execPath,
	[
		"-e",
		"process.on('SIGTERM', () => {}); setInterval(() => undefined, 60_000);",
	],
	{ detached: process.platform === "win32", stdio: "ignore" },
);
if (!child.pid) throw new Error("child did not start");
await writeFile(
	state,
	`${JSON.stringify({ root: process.pid, child: child.pid })}\n`,
	"utf8",
);
if (exitLeader) {
	setTimeout(() => process.exit(0), 5_000);
} else {
	setInterval(() => undefined, 60_000);
}
