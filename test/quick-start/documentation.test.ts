import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("[AB-1] existing quick start explains check before a draft commit", async () => {
  const text = await readFile("docs/quick-start/existing-repository.md", "utf8");
  assert.match(text, /check` exits 1 with `TN-ONBOARD-REQUIRED` until a specification draft is\s+committed/i);
});

test("[AB-2] existing quick start explains card requires committed specification draft", async () => {
  const text = await readFile("docs/quick-start/existing-repository.md", "utf8");
  assert.match(text, /`tenet onboard --card` requires a committed specification draft/i);
});
