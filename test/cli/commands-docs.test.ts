import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("[AB-1] command docs show the exact onboarding and level usage gates", async () => {
  const text = await readFile("docs/commands.md", "utf8");
  assert.match(text, /`tenet check` exits 1 with `TN-ONBOARD-REQUIRED` until a specification draft is committed/i);
  assert.match(text, /`tenet level` without a target exits 2/i);
  assert.match(text, /section slug \(for example `vision`, not `Vision`\)/i);
});
