import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { signReceipt } from "../../../dist/core/sign.js";
import type { ProofCard } from "../../../dist/types/generated.js";
import { fetchRecordsWithContinuity, recordsDescendFrom, storedProofAuthority } from "../../../dist/verify/records-reader.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const repository = "fixture/project";
const pr = 7;
const head = "a".repeat(40);
const base = "b".repeat(40);
const otherHead = "c".repeat(40);
const expected = { repository, pr, head };

function signedFixture(binding = expected) {
  const keys = generateKeyPairSync("ed25519");
  const card = { evaluation_id: "evaluation", tested: {
    kind: "head", head: binding.head, commit: binding.head, base,
  } } as ProofCard;
  const subject = { repository: binding.repository, commit: binding.head, target: base };
  const signed = signReceipt({
    id: "evaluation-1-1", repository: binding.repository, work: `pr-${binding.pr}`,
    evaluation_id: card.evaluation_id, subject, subject_digest: `sha256:${sha256(jcs(subject))}`, card,
  }, keys.privateKey);
  const key = { public_key: keys.publicKey };
  assert.equal(storedProofAuthority(binding, card, signed, key), "current");
  return { card, signed, key };
}

test("records continuity requires descent from the locally kept commit", async (t) => {
  const repo = await tmpRepo("records-continuity");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "base"]);
  const common = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["commit", "--allow-empty", "-qm", "kept"]);
  const kept = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["commit", "--allow-empty", "-qm", "descendant"]);
  const descendant = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["checkout", "--detach", common]);
  repo.git(["commit", "--allow-empty", "-qm", "other branch"]);
  const unrelated = repo.git(["rev-parse", "HEAD"]).trim();
  assert.equal(await recordsDescendFrom(repo.path, kept, descendant), true);
  assert.equal(await recordsDescendFrom(repo.path, kept, unrelated), false);
  assert.equal(await recordsDescendFrom(repo.path, kept, null), false);
});

test("a proof lacking an authenticated check has unknown authority", () => {
  const { card, key } = signedFixture();
  assert.equal(storedProofAuthority(expected, card, null, key), "unknown");
});

test("a correctly bound old proof remains history", () => {
  const { card, signed, key } = signedFixture({ ...expected, head: otherHead });
  assert.equal(storedProofAuthority(expected, card, signed, key), "history");
});

test("different proof contents have unknown authority", () => {
  const { card, signed, key } = signedFixture();
  assert.equal(storedProofAuthority(expected, { ...card, evaluation_id: "different" }, signed, key), "unknown");
});

test("a proof belonging to a different pull request has unknown authority", () => {
  const { card, signed, key } = signedFixture({ ...expected, pr: 8 });
  assert.equal(storedProofAuthority(expected, card, signed, key), "unknown");
});

test("a fork signer cannot establish publisher authority", () => {
  const { card, signed, key } = signedFixture({ ...expected, repository: "fixture/fork" });
  assert.equal(storedProofAuthority(expected, card, signed, key), "unknown");
  const unrelated = generateKeyPairSync("ed25519");
  const current = signedFixture();
  assert.equal(storedProofAuthority(expected, current.card, current.signed, { public_key: unrelated.publicKey }), "unknown");
});

test("[AB-2] records fetch isolates staging and advances an ordinary append", async (t) => {
  const repo = await tmpRepo("records-fetch-append");
  const publisher = await tmpRepo("records-append-publisher");
  const remote = `${repo.path}-records.git`;
  t.after(repo.cleanup);
  t.after(publisher.cleanup);
  t.after(() => rm(remote, { recursive: true, force: true }));
  publisher.git(["commit", "--allow-empty", "-qm", "initial history"]);
  const first = publisher.git(["rev-parse", "HEAD"]).trim();
  publisher.git(["clone", "--bare", publisher.path, remote]);
  publisher.git(["remote", "add", "origin", remote]);
  repo.git(["remote", "add", "origin", remote]);
  repo.git(["config", "--add", "remote.origin.fetch", "+refs/tenet/records:refs/tenet/fixture-tracking"]);
  publisher.git(["push", "origin", "HEAD:refs/tenet/records"]);
  await fetchRecordsWithContinuity(repo.path);
  assert.equal(repo.git(["rev-parse", "refs/tenet/records"]).trim(), first);
  publisher.git(["commit", "--allow-empty", "-qm", "next observation"]);
  const next = publisher.git(["rev-parse", "HEAD"]).trim();
  publisher.git(["push", "origin", "HEAD:refs/tenet/records"]);
  await fetchRecordsWithContinuity(repo.path);
  assert.equal(repo.git(["rev-parse", "refs/tenet/records"]).trim(), next);
  assert.equal(repo.git(["for-each-ref", "refs/tenet/staging"]), "");
  assert.equal(repo.git(["for-each-ref", "refs/tenet/fixture-tracking"]), "");
});
