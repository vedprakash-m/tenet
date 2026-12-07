import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpRepo } from "../../../helpers/tmpRepo.ts";
import { built } from "../build.ts";
import { repository } from "../build.ts";

const { observeTrust } = await import(built("verify/trust.js"));
const { doctorEvaluation } = await import(built("install/doctor.js"));

test("fresh T1-T4 and a required status produce enforced-star", () => {
  assert.deepEqual(observeTrust({
    observed_at: "2026-11-20T12:00:00Z",
    t1_protected_verifier: true,
    t2_signed_identity: true,
    t3_human_decision_proof: true,
    t4_credential_separation: "enforced",
    merge_requires_status: true,
  }, "2026-11-23T12:00:00Z"), {
    t1: true,
    t2: true,
    t3: true,
    t4: "enforced",
    merge_requires_status: true,
    observed_at: "2026-11-20T12:00:00Z",
    stale: false,
    guarantee: "enforced*",
  });
});

test("the seven-day boundary is fresh and the next second is stale", () => {
  const input = {
    observed_at: "2026-11-16T12:00:00Z",
    t1: true,
    t2: true,
    t3: true,
    t4: "enforced",
    merge_requires_status: true,
  };
  assert.equal(observeTrust(input, "2026-11-23T12:00:00Z").stale, false);
  const stale = observeTrust(input, "2026-11-23T12:00:01Z");
  assert.equal(stale.stale, true);
  assert.equal(stale.guarantee, "detected");
});

test("doctor reads a supplied trust observation offline", async () => {
  const result = await doctorEvaluation({
    cwd: repository,
    asOf: "2026-11-23T12:00:00Z",
    environment: {
      git: { state: "committed", version: "git version 2.49.0" },
      tools: {
        node: "v22.0.0",
        git: "git version 2.49.0",
        ssh: "OpenSSH_9.5",
        gh: "gh version 2.80.0",
      },
      trust_observation: {
        observed_at: "2026-11-23T10:00:00Z",
        t1: true,
        t2: true,
        t3: true,
        t4: "enforced",
        merge_requires_status: true,
      },
    },
    verifyLock: async () => ({
      ok: true,
      path: `${repository}/kit`,
      sha256: "",
      skipped: true,
      lock_sha256: null,
    }),
  });
  assert.equal(result.trust?.guarantee, "enforced*");
});

test("doctor reads the latest trust observation from the local records ref", async (t) => {
  const repo = await tmpRepo("doctor-trust-records");
  t.after(repo.cleanup);
  await repo.write("board/board.json", JSON.stringify({
    trust_observation: {
      observed_at: "2026-11-23T10:00:00Z",
      t1: true,
      t2: true,
      t3: true,
      t4: "enforced",
      merge_requires_status: true,
    },
  }));
  repo.git(["add", "board/board.json"]);
  repo.git(["commit", "-qm", "trust observation"]);
  repo.git(["update-ref", "refs/tenet/records", "HEAD"]);

  const result = await doctorEvaluation({
    cwd: repo.path,
    asOf: "2026-11-23T12:00:00Z",
    environment: {
      git: { state: "committed", version: "git version 2.49.0" },
      tools: {
        node: "v22.0.0",
        git: "git version 2.49.0",
        ssh: "OpenSSH_9.5",
        gh: "gh version 2.80.0",
      },
    },
    verifyLock: async () => ({
      ok: true,
      path: `${repository}/kit`,
      sha256: "",
      skipped: true,
      lock_sha256: null,
    }),
  });
  assert.equal(result.trust?.guarantee, "enforced*");
});
