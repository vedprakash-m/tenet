import assert from "node:assert/strict";
import test from "node:test";
import { documentedNewProjectCommands, hasNoFindings } from "../../scripts/quick-start.mjs";

test("new-project proof runs init before the first commit from the documented journey", async () => {
  const commands = await documentedNewProjectCommands();
  const init = commands.indexOf("tenet init --yes");
  const commit = commands.indexOf('git commit -m "Set up Tenet"');
  assert.ok(init >= 0, "the journey must initialize Tenet");
  assert.ok(commit > init, "Tenet must initialize before the repository's first commit");
  assert.equal(commands.at(-1), "tenet check");
});

test("new-project proof requires zero check findings", () => {
  assert.equal(hasNoFindings("Check: 0 errors · 0 warnings · 0 advises\n"), true);
  assert.equal(hasNoFindings("Check: 0 errors · 1 warning · 0 advises\n"), false);
  assert.equal(hasNoFindings("Check: 0 errors · 0 warnings · 1 advise\n"), false);
});
