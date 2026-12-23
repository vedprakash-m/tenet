import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("[AB-1] careful docs keep the observed core and runner commands aligned", async () => {
  const work = await readFile("docs/work-commands.md", "utf8");
  const runner = await readFile("docs/reference-runner.md", "utf8");
  for (const command of [
    "tenet --json new --title 'Add greeting helper' --type feature --work-type feature --lane careful --base main",
    "tenet --json move --work CP-0001 --to define",
    "tenet --json assign --work CP-0001 --step shape",
    "git push origin tenet/CP-0001-add-greeting-helper",
    "gh pr create --draft --base main --head tenet/CP-0001-add-greeting-helper --title 'Add greeting helper' --body 'Careful fixture'",
  ]) assert.ok(work.includes(command), command);
  for (const command of [
    "tenet-runner --json start CP-0001 --adapter command --until approval",
    "tenet-runner --json status CP-0001",
    "tenet-runner --json start CP-0001 --adapter command --until pull-request",
  ]) assert.ok(runner.includes(command), command);
  assert.ok(work.includes("(reference-runner.md#careful-work-and-the-pull-request-target)"));
  assert.ok(runner.includes("(work-commands.md#careful-work-from-intake-to-a-draft-pull-request)"));
  assert.ok(work.includes("Station intake has no loop to assign."));
  assert.ok(work.includes("Move to define, then choose an agent step: shape, review, tests."));
  assert.ok(work.includes("A separate packed local fix returned `CP-0002`"));
  assert.ok(runner.includes("TN-RUNNER-CONFIG"));
  assert.ok(runner.includes("TN-WORK-STALE"));
});
