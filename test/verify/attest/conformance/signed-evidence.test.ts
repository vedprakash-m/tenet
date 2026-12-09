import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { parse } from "yaml";
import { buildVerify } from "../../build.ts";
import { built } from "../../trust/build.ts";
import { tmpRepo } from "../../../helpers/tmpRepo.ts";
import { provenanceFixture } from "../record-fixtures.ts";

buildVerify();
const { sha256, jcs } = await import("../../../../dist/core/hash.js");
const { selectSigningBackend, signingKeyFromEnvironment, signReceipt, verifyReceipt } =
  await import("../../../../dist/core/sign.js");
const {
  candidateRecordPath,
  personPresentPayload,
  recordCandidate,
  verifyPersonPresent,
} = await import("../../../../dist/verify/attest.js");
const { keepEvidence } = await import("../../../../dist/verify/evidence.js");
const { runChecks } = await import("../../../../dist/verify/run-checks.js");
const { checkFindings } = await import("../../../../dist/commands/verify.js");
const { requiredOutcome } = await import(built("verify/safe-failure.js"));

type Row = Record<string, unknown>;

const suite = path.resolve("pkg/conformance/signed-evidence");

function memoryStore() {
  const files: Record<string, string> = {};
  let tip = 0;
  return {
    files,
    read: async () => ({ tip: String(tip), files: { ...files } }),
    write: async (snapshot: { tip: string }, changed: Record<string, string>) => {
      if (snapshot.tip !== String(tip)) return false;
      Object.assign(files, changed);
      tip += 1;
      return true;
    },
  };
}

function signingKey(keyId = "attest-ed25519-1") {
  const pair = generateKeyPairSync("ed25519");
  return {
    key_id: keyId,
    private_key: pair.privateKey,
    public_key: pair.publicKey,
  };
}

function personRequest(subject: Row["subject"] = "f".repeat(40)) {
  return {
    repository: "vedprakash-m/tenet-sandbox",
    work: "pr-5",
    request_id: `sha256:${"9".repeat(64)}`,
    evaluation_id: "0123456789abcdef",
    subject,
    policy_revision: `sha256:${"b".repeat(64)}`,
    decision_kind: "approve",
    expires_at: "2026-11-24T12:00:00Z",
  };
}

async function sealedProjection(
  t: TestContext,
  input: Row,
): Promise<{ inconclusive: boolean; result: "pass" | "inconclusive"; error_code?: string }> {
  const repo = await tmpRepo("signed-conformance-sealed");
  t.after(repo.cleanup);
  await repo.write("tracked.txt", "before\n");
  if (input.report_valid === true) {
    await repo.write(".tenet/reports/unit.xml", "<testsuite><testcase name=\"unit\"/></testsuite>\n");
  }
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "sealed baseline"]);
  const commit = repo.git(["rev-parse", "HEAD"]).trim();
  const changed = jcs(input.before_subject) !== jcs(input.after_subject);
  const result = await runChecks({
    level: "verify",
    specs: { id_prefix: "R" },
    checks: {
      unit: {
        run: "fixture",
        report: "junit",
        report_path: ".tenet/reports/unit.xml",
        timeout_minutes: 1,
      },
    },
  } as never, {
    cwd: repo.path,
    ci: true,
    sealed: true,
    repository: "fixture/project",
    tested: { commit, kind: "head", head: commit, base: commit },
    run: { id: "1", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
  }, {
    execute: async () => {
      if (changed) await writeFile(path.join(repo.path, "tracked.txt"), "after\n");
      return {
        exitCode: Number(input.exit_code),
        stdout: Buffer.alloc(0),
        timedOut: false,
      };
    },
  } as never);
  const entry = result.bundle.checks[0];
  if (!entry) throw new Error("sealed fixture produced no check");
  const finding = checkFindings(result.bundle, {
    level: "verify",
    specs: { id_prefix: "R" },
    checks: {},
  } as never).find((item) => item.code === "TN-SEALED-DIRTY");
  const inconclusive = entry.outcome === "inconclusive";
  return {
    inconclusive,
    result: inconclusive ? "inconclusive" : "pass",
    ...(finding ? { error_code: finding.code } : {}),
  };
}

async function runCase(t: TestContext, input: Row): Promise<Row> {
  const name = String(input.op ?? "");
  if (name === "signAndVerify") {
    const key = signingKey(String(input.key_id));
    const signed = signReceipt(input.receipt as Row, key);
    const verified = verifyReceipt({ ...signed, key });
    return {
      valid: verified.valid,
      evidence_state: verified.evidence_state,
      envelope: {
        algorithm: signed.envelope.algorithm,
        key_id: signed.envelope.key_id,
        store_path: signed.envelope.store_path,
      },
    };
  }
  if (name === "verifyReceipt") {
    const key = signingKey("fixture-key");
    const unsigned = signReceipt({
      ...(input.receipt as Row),
      result: "pass",
    }, key);
    const verified = verifyReceipt({
      receipt: input.receipt as Row,
      envelope: unsigned.envelope,
      key,
    });
    return {
      valid: verified.valid,
      evidence_state: verified.evidence_state,
      conclusion: requiredOutcome({
        level: input.level,
        situation: verified.valid ? "all-clear" : "signature-unavailable",
      }).conclusion,
    };
  }
  if (name === "attest") {
    const fixture = await provenanceFixture(t,
      "downloaded_bundles" in input ? "partial-shards" : "fork",
      { level: "verify" });
    const result = fixture.results[0];
    if (!result) throw new Error("attest fixture produced no result");
    return name === "attest" && "downloaded_bundles" in input
      ? {
        conclusion: result.conclusion,
        degraded_includes: (result.card.degraded as string[]).find((value) =>
          value.includes("bundles unavailable")) ?? "",
      }
      : {
        evidence_state: (result.card.degraded as string[]).includes("unsigned") ? "unsigned" : "signed",
        conclusion: result.conclusion,
      };
  }
  if ("scenarios" in input) {
    const scenarios = input.scenarios as Row[];
    if (String(scenarios[0]?.name) === "wrong-workflow-run") {
      const wrong = await provenanceFixture(t, "wrong-run", { level: "verify" });
      const dirty = await sealedProjection(t, scenarios[1] as Row);
      const wrongResult = wrong.results[0];
      return {
        scenarios: [
          {
            name: scenarios[0].name,
            accepted: wrongResult?.conclusion === "success",
            error_code: (wrongResult?.card.degraded ?? []).some((value) =>
              value.includes("TN-RECORD-BUNDLE")) ? "TN-RECORD-BUNDLE" : "",
          },
          {
            name: scenarios[1]?.name,
            ...dirty,
          },
        ],
      };
    }
    if (String(scenarios[0]?.name) === "distinct-challenge-reuse") {
      const pair = generateKeyPairSync("ed25519");
      const first = personRequest();
      const store = new Map();
      const firstPayload = personPresentPayload(
        first,
        String(scenarios[0].previous_choice),
        "ved",
        String(scenarios[0].challenge),
      );
      verifyPersonPresent({
        payload: firstPayload,
        signature: sign(null, firstPayload, pair.privateKey),
        key: pair.publicKey,
        user_presence: "observed",
        now: "2026-11-23T12:00:00Z",
        challenge_store: store,
      });
      const secondPayload = personPresentPayload(
        first,
        String(scenarios[0].new_choice),
        "ved",
        String(scenarios[0].challenge),
      );
      const reused = verifyPersonPresent({
        payload: secondPayload,
        signature: sign(null, secondPayload, pair.privateKey),
        key: pair.publicKey,
        user_presence: "observed",
        now: "2026-11-23T12:00:00Z",
        challenge_store: store,
      });
      const ordinary = personPresentPayload(
        first,
        "approve",
        "ved",
        "ordinary-key",
      );
      const absent = verifyPersonPresent({
        payload: ordinary,
        signature: sign(null, ordinary, pair.privateKey),
        key: pair.publicKey,
        now: "2026-11-23T12:00:00Z",
      });
      return {
        scenarios: [
          { name: scenarios[0].name, accepted: reused.accepted, error_kind: reused.error_kind },
          { name: scenarios[1]?.name, accepted: absent.accepted, user_presence: absent.user_presence },
        ],
      };
    }
    return {
      scenarios: scenarios.map((scenario) => {
        const backend = selectSigningBackend({
          visibility: String(scenario.visibility) === "public" ? "public" : "private",
          sigstore_ok: scenario.sigstore_ok === true,
          ed25519_key: scenario.ed25519_key === true,
          oidc_ok: scenario.oidc_ok === true,
        });
        return { name: scenario.name, backend };
      }),
    };
  }
  if (name === "personPresentPayload") {
    const bytes = personPresentPayload(
      input.request as Row,
      input.choice as string,
      input.actor as string,
      String(input.challenge),
    );
    const payload = JSON.parse(bytes.toString("utf8")) as Row;
    return {
      namespace: "tenet-decision",
      payload,
      canonical_json: bytes.toString("utf8"),
      sha256: `sha256:${sha256(bytes)}`,
    };
  }
  if (name === "verifyPersonPresentRedelivery") {
    const pair = generateKeyPairSync("ed25519");
    const bytes = Buffer.from(jcs(input.payload), "utf8");
    const store = new Map();
    const common = {
      payload: bytes,
      signature: sign(null, bytes, pair.privateKey),
      key: pair.publicKey,
      user_presence: "observed" as const,
      now: "2026-11-23T12:00:00Z",
      challenge_store: store,
    };
    const first = verifyPersonPresent(common);
    const second = verifyPersonPresent(common);
    return {
      idempotent: first.accepted && jcs(first) === jcs(second),
      executions: store.size,
      challenge_consumed: second.challenge_consumed,
    };
  }
  if (name === "sealedCheck") {
    return sealedProjection(t, input);
  }
  if (name === "storeAndRetry") {
    const key = signingKey("store-key");
    const store = memoryStore();
    const receipts = [input.receipt_1, input.receipt_2].map((receipt) =>
      signReceipt({ ...(receipt as Row), subject: input.subject }, key));
    for (const signed of receipts) {
      assert.equal(await keepEvidence(store, signed), true);
    }
    const before = Object.keys(store.files).length;
    const redelivery = await keepEvidence(store, receipts[0]);
    return {
      stored_paths: receipts.map((signed) => signed.envelope.store_path),
      redelivery_noop: redelivery && Object.keys(store.files).length === before,
    };
  }
  if (name === "recordCandidate") {
    const store = memoryStore();
    if ("tested_candidate_revision" in input) {
      const { results } = await provenanceFixture(t, "merge-group", {
        candidateRevision: String(input.current_candidate_revision),
        level: "verify",
      });
      return {
        candidate_valid: !results[0]?.card.degraded.includes("merge-candidate-stale"),
        degraded_includes: "merge-candidate-stale",
        conclusion: results[0]?.conclusion,
      };
    }
    const candidate = {
      repository: String(input.repository),
      candidate_id: String(input.candidate_id),
      candidate_revision: String(input.candidate_revision),
      target_revision: String(input.target_revision),
      member_work: input.member_work as string[],
    };
    assert.equal(await recordCandidate(store, candidate, async () => {}), true);
    const recordPath = candidateRecordPath(candidate);
    const record = JSON.parse(store.files[recordPath] ?? "{}") as Row;
    return {
      candidate_id: record.candidate_id,
      record_path: recordPath,
      member_work: record.member_work,
    };
  }
  if (name === "attestFork") {
    const key = signingKey("fork-key");
    const evidence = memoryStore();
    const { results } = await provenanceFixture(t, "fork", {
      level: "verify",
      signingKey: key,
      evidence,
    });
    const producer = parse(await readFile("kit/workflows/tenet-tests.yml", "utf8")) as {
      permissions: Record<string, string>;
    };
    return {
      fork: input.fork,
      evidence_state: results.every((result) =>
        !(result.card.degraded as string[]).includes("unsigned")) ? "signed" : "unsigned",
      write_credentials_exposed_to_test_job: Object.values(producer.permissions).includes("write"),
    };
  }
  if (name === "verifyPersonPresent") {
    const pair = generateKeyPairSync("ed25519");
    const bytes = Buffer.from(jcs(input.payload), "utf8");
    const result = verifyPersonPresent({
      payload: bytes,
      signature: sign(null, bytes, pair.privateKey),
      key: pair.publicKey,
      now: "2026-11-23T12:00:00Z",
    });
    return {
      user_presence: result.user_presence,
      accepted: result.accepted,
      error_kind: result.error_kind,
    };
  }
  throw new Error(`unsupported signed-evidence fixture operation: ${name}`);
}

test("signing environment accepts only complete supported material", () => {
  const key = signingKey("environment-key");
  const pem = key.private_key.export({ format: "pem", type: "pkcs8" }).toString();
  const selected = signingKeyFromEnvironment({
    TENET_SIGNING_BACKEND: "ed25519",
    TENET_SIGNING_KEY: pem,
    TENET_SIGNING_KEY_ID: "environment-key",
  });
  assert.ok(selected);
  assert.equal(selected?.algorithm, "ed25519");
  assert.equal(selected?.key_id, "environment-key");
  assert.equal(signingKeyFromEnvironment({}), null);
  assert.equal(signingKeyFromEnvironment({
    TENET_SIGNING_BACKEND: "unknown",
    TENET_SIGNING_KEY: pem,
  }), null);
});

test("signed evidence conformance runs every independent case", async (t) => {
  const names = (await readdir(suite, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.equal(names.length, 15);
  for (const name of names) {
    await t.test(name, async (caseTest) => {
      const input = JSON.parse(await readFile(path.join(suite, name, "input.json"), "utf8")) as Row;
      const expected = JSON.parse(await readFile(path.join(suite, name, "expected.json"), "utf8")) as Row;
      assert.deepEqual(await runCase(caseTest, input), expected);
    });
  }
});
