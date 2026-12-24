import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { durabilityFixture } from "../../../dist/verify/durability.js";

const root = path.resolve("pkg/conformance/health-cp-0060");
const names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
assert.equal(names.length, 13);

const conflicts: Record<string, string> = {
	"p04-delayed-integration": "Owner-pending: accepted commit-bound receipt and exact aggregate outcome are not approved (CP0060 Q7)",
	"p05-delayed-human-agent-backfill": "Owner-pending: accepted explicit supersession and the fixture-versus-code conflict are unresolved (CP0060 Q8)",
	"p07-over250-commits": "Owner-pending: partial-page shape and uncertain versus incomplete are unresolved (CP0060 Q10)",
	"p10-incremental-equals-full": "Owner-pending: exact eligible_lines placement and full_incremental_equal are unresolved; harness gap",
};

function json(filename: string): unknown {
	return JSON.parse(readFileSync(filename, "utf8"));
}

function project(actual: Record<string, unknown>, expected: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.keys(expected).map((key) => [key, actual[key]]));
}

for (const name of names) {
	const options = conflicts[name] ? { todo: conflicts[name] } : {};
	test(`CP-0060 case ${name}`, options, () => {
		const input = json(path.join(root, name, "input.json")) as Parameters<typeof durabilityFixture>[0];
		const expected = json(path.join(root, name, "expected.json")) as Record<string, unknown>;
		const actual = durabilityFixture(input);
		assert.deepEqual(project(actual, expected), expected);
	});
}
