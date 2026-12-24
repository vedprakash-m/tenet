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
  assert.ok(work.includes("## Careful work: from intake to a draft pull request"));
  assert.ok(runner.includes("## Careful work and the pull-request target"));
  assert.ok(work.includes("**0.4.5.**"));
  assert.ok(runner.includes("**0.4.5.**"));
  assert.ok(runner.includes("In 0.4.5, the base and publication target for new or existing work."));
  assert.ok(runner.includes("In 0.4.5, the runner checks the publication base for existing careful work"));
  assert.ok(work.includes("[Careful changes are an early preview: they have not run on a live project yet.](reference-runner.md#careful-work-and-the-pull-request-target)"));
  assert.ok(runner.includes("stops until the Owner answers the approval request on the pull request"));
  assert.ok(work.includes("(reference-runner.md#careful-work-and-the-pull-request-target)"));
  assert.ok(runner.includes("(work-commands.md#careful-work-from-intake-to-a-draft-pull-request)"));
  assert.ok(work.includes("Station intake has no loop to assign."));
  assert.ok(work.includes("Run tenet move --to define, then tenet assign --step shape (shape, review, tests)."));
  assert.ok(work.includes("https://github.com/fixture/careful/pull/1"));
  assert.ok(runner.includes("waiting-human"));
  assert.ok(runner.includes("TN-RUNNER-BUSY"));
  assert.ok(runner.includes("until the recorder posted the approval request and the Owner answered it"));
  assert.ok(runner.includes("left it in draft"));
  assert.ok(!runner.includes("marked it ready"));
  assert.ok(!runner.includes("journal/<hash>.json"));
  assert.ok(!runner.includes("acceptance recovery found worktree changes outside the durable result snapshot"));
  assert.ok(!work.includes("not yet on"));
  assert.ok(!runner.includes("Historical origin-main proof"));
  assert.ok(!runner.includes("TN-WORK-STALE"));
});
