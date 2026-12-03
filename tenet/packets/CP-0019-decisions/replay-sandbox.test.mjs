import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { evidenceCategories, renderDryRun, scenarios } from "./replay-sandbox.mjs";

const script = fileURLToPath(new URL("./replay-sandbox.mjs", import.meta.url));

test("CP-0019 replay plan marks every required step and evidence class", () => {
  assert.deepEqual(scenarios.map(({ id }) => id), [
    "native-approval",
    "reply-approval",
    "stale-edit",
    "ambiguous-reply",
    "ready",
    "draft",
    "close",
  ]);
  assert.deepEqual(
    scenarios.filter(({ identity }) => identity === "needs a second identity").map(({ id }) => id),
    ["native-approval", "reply-approval", "stale-edit", "ambiguous-reply"],
  );
  assert.deepEqual(
    scenarios.filter(({ identity }) => identity === "one identity").map(({ id }) => id),
    ["ready", "draft", "close"],
  );
  assert.deepEqual(evidenceCategories, [
    "workflow-payloads",
    "trusted-token-evidence",
    "decision-records",
    "check-conclusions",
    "redelivery-results",
  ]);
});

test("CP-0019 dry run is side-effect free and needs no gh authentication", () => {
  const result = spawnSync(process.execPath, [
    script,
    "--identity",
    "author",
    "--repo",
    "fixture/tenet-sandbox",
    "--dry-run",
  ], {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN: no gh command/);
  for (const scenario of scenarios) {
    assert.match(result.stdout, new RegExp(`${scenario.identity}: ${scenario.id}`));
  }
  assert.match(result.stdout, /redelivery-results/);
});

test("CP-0019 approver dry run names the two-identity phase", () => {
  const output = renderDryRun({
    identity: "approver",
    repository: "fixture/tenet-sandbox",
  });
  assert.match(output, /Identity phase: approver/);
  assert.match(output, /distinct identity/);
});
