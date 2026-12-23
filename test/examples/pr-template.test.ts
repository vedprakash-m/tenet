import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseAcceptance } from "../../dist/reports/acceptance.js";

test("[AB-1] PR template has an acceptance block and unchanged template gives no acceptance work", () => {
  const template = readFileSync(
    path.join(process.cwd(), ".github", "pull_request_template.md"),
    "utf8",
  );

  assert.match(template, /^## Why/m);
  assert.match(template, /^## What changed/m);
  assert.match(template, /^## Acceptance/m);
  assert.match(template, /^## How it was proved/m);
  assert.match(template, /^## Risks/m);
  assert.match(template, /^## Acceptance\s*\n+<!--/m);
  assert.doesNotMatch(template, /^Implements:\s*R-/m);
  assert.doesNotMatch(template, /^\s*[-*]\s*(?:\[[ xX]\]\s*)?\[AB-\d+\]\s+/m);

  const unchanged = parseAcceptance(template);
  assert.deepEqual(unchanged.problems, []);
  assert.deepEqual(unchanged.implements, []);
  assert.deepEqual(unchanged.items, []);

  const filled = parseAcceptance([
    "## Acceptance",
    "Implements: R-12",
    "- [AB-1] one retry after a timeout",
  ].join("\n"));
  assert.deepEqual(filled.problems, []);
  assert.deepEqual(filled.implements, ["R-12"]);
  assert.deepEqual(filled.items, [
    { id: "AB-1", text: "one retry after a timeout" },
  ]);
});
