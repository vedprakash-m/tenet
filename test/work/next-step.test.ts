import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { workAssign } from "../../dist/work/assignments.js";
import { workNew, workNext } from "../../dist/work/operations.js";
import { workMove } from "../../dist/work/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function setup(t: TestContext) {
  const repo = await tmpRepo("careful-next-step");
  t.after(repo.cleanup);
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  repo.git(["branch", "-M", "main"]);
  const created = await workNew({
    title: "Careful intake", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  assert.equal(created.result.work?.alias, "CP-0001");
  return repo;
}

test("careful next names the legal move from intake to define", async (t) => {
  const repo = await setup(t);
  const next = await workNext("CP-0001", { cwd: repo.path });
  assert.deepEqual(next.next_actions, [{
    who: "agent", action: "move", command: "tenet move --work CP-0001 --to define",
  }]);
  await workMove("CP-0001", "define", undefined, { cwd: repo.path, actor: "Owner" });
  const define = await workNext("CP-0001", { cwd: repo.path });
  assert.equal(define.next_actions[0]?.command, "tenet assign --step shape --work CP-0001");
});

test("assign at intake lists the agent steps available after moving to define", async (t) => {
  const repo = await setup(t);
  await assert.rejects(workAssign("CP-0001", { step: "shape" }, { cwd: repo.path }), (error: unknown) => {
    const finding = error as { code?: string; fix?: string };
    assert.equal(finding.code, "TN-USAGE-WORK");
    assert.match(finding.fix ?? "", /define/);
    assert.match(finding.fix ?? "", /shape/);
    assert.match(finding.fix ?? "", /review/);
    assert.match(finding.fix ?? "", /tests/);
    return true;
  });
});

test("move refusal lists legal stations and holding statuses", async (t) => {
  const repo = await setup(t);
  await assert.rejects(workMove("CP-0001", "shape", undefined, { cwd: repo.path }), (error: unknown) => {
    const finding = error as { code?: string; fix?: string };
    assert.equal(finding.code, "TN-WORK-EDGE");
    assert.match(finding.fix ?? "", /define/);
    assert.match(finding.fix ?? "", /blocked/);
    return true;
  });
});
