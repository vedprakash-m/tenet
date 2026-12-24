import assert from "node:assert/strict";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { loadPolicyModule } from "./loadPolicyModule.ts";

const api = loadPolicyModule();

async function load(yaml: string) {
  const mod = await api;
  const repository = await tmpRepo("approvals");
  try {
    await repository.write("tenet.yaml", `standard: "0.1.0"\n${yaml}`);
    return { mod, policy: await mod.loadPolicy({ cwd: repository.path }) };
  } finally {
    await repository.cleanup();
  }
}

test("the default table is 0, 0, 1, 2 and protected changes are forge-verified", async () => {
  const { mod, policy } = await load("");
  assert.deepEqual(["express", "quick", "careful", "deep"].map((lane) => mod.requiredApprovals(policy, lane).humans), [0, 0, 1, 2]);
  assert.equal(mod.requiredApprovals(policy, "quick").assurance, null);
  assert.equal(mod.requiredApprovals(policy, "quick", { protected: true }).assurance, "forge-verified");
});

test("the table never lowers what the project requires today", async () => {
  const { mod, policy } = await load("");
  assert.equal(mod.requiredApprovals(policy, "quick", { current: 1 }).humans, 1);
  assert.equal(mod.requiredApprovals(policy, "deep", { current: 1 }).humans, 2);
});

test("a project may tighten the table", async () => {
  const { mod, policy } = await load("approvals: {quick: 1, deep: 3, protected: person-present}\n");
  assert.equal(mod.requiredApprovals(policy, "quick").humans, 1);
  assert.equal(mod.requiredApprovals(policy, "careful").humans, 1);
  assert.equal(mod.requiredApprovals(policy, "deep").humans, 3);
  assert.equal(mod.requiredApprovals(policy, "quick", { protected: true }).assurance, "person-present");
});

test("a project may not loosen the table", async () => {
  for (const yaml of ["approvals: {careful: 0}\n", "approvals: {deep: 1}\n"]) {
    await assert.rejects(load(yaml), { code: "TN-POLICY-LOOSEN" });
  }
  await assert.rejects(load("approvals: {protected: detected}\n"), { code: "TN-POLICY-SCHEMA" });
});
