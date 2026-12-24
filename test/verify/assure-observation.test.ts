// What the recorder accepts as the signed result of the external hidden-test check (CP-0047, L-0066).
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify } from "./build.ts";

buildVerify();
const { assureReadiness, holdoutReceipt, holdoutStorePath } = await import("../../dist/verify/assure-readiness.js");
const { signReceipt } = await import("../../dist/core/sign.js");
const { evidenceFilePath } = await import("../../dist/verify/evidence.js");
const { loadPolicy } = await import("../../dist/policy/load.js");

const key = () => ({ algorithm: "ed25519" as const,
  private_key: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString() });

test("the holdout result counts only as declared, with its check run, from the pinned App", async () => {
  const pair = generateKeyPairSync("ed25519");
  const signing = { algorithm: "ed25519" as const, private_key: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const verifyKey = { algorithm: "ed25519" as const, public_key: pair.publicKey.export({ type: "spki", format: "pem" }).toString() };
  const binding = { repository: "fixture/project", tested_commit: "a".repeat(40), policy_digest: "sha256:policy", check: "hidden-cases" };
  const good = { complete: true, passed: true, isolation: "declared", check_run_id: 991, app_id: 4242 };
  const refused = async (outcome: object, app: number | null = 4242, signer = signing) => {
    const observed = { ...good, ...outcome };
    const signed = signReceipt(holdoutReceipt(binding, observed), signer);
    const file = evidenceFilePath(holdoutStorePath(binding, observed.check_run_id));
    const { missing } = await assureReadiness({ ...binding, verifyKey, owners: [], bots: [], files: {}, vision_digest: null,
      policy: { standard: "~0.1", holdout: { mode: "external", check: binding.check, app: app ?? undefined } },
      evidence: { readDirectory: async () => ({ tip: null, files: { [file]: JSON.stringify(signed) } }) } as never });
    return missing.some((item) => item.includes("external holdout check") || item.includes("holdout.app"));
  };
  assert.equal(await refused({}), false, "the pinned App's complete result");
  for (const [name, outcome] of Object.entries({ failed: { passed: false }, incomplete: { complete: false },
    "claimed as proven": { isolation: "proven" }, "no check run": { check_run_id: 0 }, "another App": { app_id: 7 } })) {
    assert.equal(await refused(outcome), true, name);
  }
  assert.equal(await refused({}, null), true, "no pinned App");
  assert.equal(await refused({ app_id: 15368 }, 15368), true, "the forge's own Actions app");
  assert.equal(await refused({}, 4242, key()), true, "another signing key");
});

test("holdout.app is required at assure and is never the forge's own Actions app", async (t) => {
  const repo = await tmpRepo("assure-app");
  t.after(repo.cleanup);
  const load = async (level: string, app: string) => {
    await repo.write("tenet.yaml", `standard: ~0.1\nlevel: ${level}\nholdout: {mode: external, check: hidden-cases${app}}\n`);
    return loadPolicy({ cwd: repo.path });
  };
  assert.equal((await load("assure", ", app: 4242")).level, "assure");
  await assert.rejects(load("assure", ""), /holdout\.app/u);
  await assert.rejects(load("assure", ", app: 15368"), /holdout\.app/u);
  await assert.rejects(load("verify", ", app: 15368"), /holdout\.app/u);
  assert.equal((await load("verify", "")).level, "verify");
});
