import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";

// npm test builds dist once before any test runs.
const { fixHints } = await import("../../dist/reports/fix-hints.js");
const { writeFixHints } = await import("../../dist/verify/fix-hints-file.js");

const sarif = (results: unknown[]) => Buffer.from(JSON.stringify({
  version: "2.1.0",
  runs: [{ properties: { coverage: { complete: true, analyzed_paths: ["src/a.ts"] }, scope_digest: "sha256:" + "a".repeat(64) }, results }],
}));
const result = (ruleId: string, text: string | undefined, uri = "src/a.ts") => ({
  ruleId, ...(text === undefined ? {} : { message: { text } }),
  locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }],
});

test("takes bounded rule_id, path and hint from static reports", () => {
  const hints = fixHints([{ format: "sarif", bytes: sarif([
    result("b-rule", "second\u0000\u001b[2J line\nnext"), result("a-rule", "x".repeat(2_000)),
    result("a-rule", "x".repeat(2_000)), result("no-text", undefined),
  ]) }]);
  assert.deepEqual(hints.map((item: { rule_id: string }) => item.rule_id), ["a-rule", "b-rule"]);
  assert.equal(hints[0].hint.length, 500);
  assert.deepEqual(hints[1], { rule_id: "b-rule", path: "src/a.ts", hint: "second [2J line next" });
});

test("caps the list and ignores reports it cannot admit", () => {
  const many = sarif(Array.from({ length: 300 }, (_, index) => result(`rule-${index}`, "fix")));
  assert.equal(fixHints([{ format: "sarif", bytes: many }]).length, 200);
  assert.deepEqual(fixHints([{ format: "sarif", bytes: sarif([result("r", "fix", "../outside.ts")]) }]), []);
  assert.deepEqual(fixHints([{ format: "lcov", bytes: Buffer.from("SF:a\nDA:1,0\n") }]), []);
});

test("writes the fix loop findings file without overwriting one Tenet did not write", async () => {
  const repository = await tmpRepo("fix-hints");
  try {
    const file = path.join(repository.path, ".tenet", "runs", "CP-1", "findings.json");
    const hint = { rule_id: "r", path: "src/a.ts", hint: "fix" };
    assert.equal(await writeFixHints(repository.path, "CP-1", []), undefined);
    assert.equal(await writeFixHints(repository.path, "CP-1", [hint]), ".tenet/runs/CP-1/findings.json");
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { schema_version: 1, "x-source": "check-fix-hints", fix_hints: [hint] });
    await writeFixHints(repository.path, "CP-1", []);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).fix_hints, []);
    await repository.write(".tenet/runs/CP-1/findings.json", "{\"findings\":[]}");
    assert.equal(await writeFixHints(repository.path, "CP-1", [hint]), undefined);
    assert.equal(await readFile(file, "utf8"), "{\"findings\":[]}");
  } finally {
    await repository.cleanup();
  }
});

test("reads hints from the reports in a verification bundle", async () => {
  const { recordFixHints } = await import("../../dist/verify/fix-hints-file.js");
  const repository = await tmpRepo("fix-hints-bundle");
  try {
    const data = {
      bundle: { checks: [{ name: "lint", report: "reports/lint.sarif" }, { name: "none", report: "none" }] },
      files: new Map([["reports/lint.sarif", sarif([result("r", "fix")])]]),
    };
    const policy = { checks: { lint: { report: "sarif" }, none: { report: "none" } } };
    const written = await recordFixHints(repository.path, "CP-2", policy as never, data as never);
    assert.equal(written, ".tenet/runs/CP-2/findings.json");
  } finally {
    await repository.cleanup();
  }
});
