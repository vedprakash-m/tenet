import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpRepo } from "../../../helpers/tmpRepo.ts";
import { buildVerify } from "../../build.ts";
import { provenanceFixture } from "../record-fixtures.ts";

buildVerify();
const { runChecks } = await import("../../../../dist/verify/run-checks.js");
const { checkFindings } = await import("../../../../dist/commands/verify.js");

test("a sealed check that mutates tracked files emits TN-SEALED-DIRTY before report use", async (t) => {
  const repo = await tmpRepo("sealed-dirty");
  t.after(repo.cleanup);
  await repo.write("tracked.txt", "before\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "baseline"]);
  const commit = repo.git(["rev-parse", "HEAD"]).trim();
  const policy = {
    level: "verify",
    specs: { id_prefix: "R" },
    checks: {
      mutates: { run: "fixture", report: "none", timeout_minutes: 1 },
    },
  };
  const result = await runChecks(policy as never, {
    cwd: repo.path,
    ci: true,
    sealed: true,
    repository: "fixture/project",
    tested: { commit, kind: "head", head: commit, base: commit },
    run: { id: "1", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
  }, {
    execute: async () => {
      await writeFile(repo.path + "/tracked.txt", "after\n");
      return { exitCode: 0, stdout: Buffer.alloc(0), timedOut: false };
    },
  } as never);
  assert.equal(result.bundle.checks[0].outcome, "inconclusive");
  assert.equal(Reflect.get(result.bundle.checks[0], "x-sealed-dirty"), true);
  assert.equal(Reflect.get(result.bundle.checks[0], "x-sealed-error"), "TN-SEALED-DIRTY");
  assert.equal(result.bundle.checks[0].report, "none");
  const findings = checkFindings(result.bundle, policy as never);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "TN-SEALED-DIRTY");
  assert.equal(findings[0].file, null);
});

test("the recorder refuses sealed-dirty report bytes at verify", async (t) => {
  const { results } = await provenanceFixture(t, "sealed", { level: "verify" });
  assert.equal(results[0].conclusion, "failure");
  assert.equal(results[0].card.tests.total, 0);
  assert.ok(results[0].card.degraded.includes(
    "not checked: sealed check changed tracked files (TN-SEALED-DIRTY)",
  ));
});
