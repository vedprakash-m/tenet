import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseAcceptance } from "../../dist/reports/acceptance.js";

test("[AB-1] PR template has an exact acceptance block and unchanged placeholders do not count as work", () => {
  const template = readFileSync(
    path.join(process.cwd(), ".github", "pull_request_template.md"),
    "utf8",
  );

  assert.match(template, /^## Why/m);
  assert.match(template, /^## What changed/m);
  assert.match(template, /^## Acceptance/m);
  assert.match(template, /^## How it was proved/m);
  assert.match(template, /^## Risks/m);
  assert.match(template, /^## Acceptance\s*\n+Implements: R-<n>\s*\n+- \[AB-1\] <one result that must hold>/m);

  const unchanged = parseAcceptance(template);
  assert.deepEqual(unchanged.problems, []);
  assert.equal(
    unchanged.implements.filter((id) => /^R-\d+$/.test(id)).length,
    0,
  );
  assert.equal(
    unchanged.items.filter((item) => !item.text.startsWith("<")).length,
    0,
  );
  assert.equal(unchanged.items.length, 1);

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
