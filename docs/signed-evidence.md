# Signed evidence

Tenet 0.3.0 plans signed evidence for verifier results. The attest job writes a signature with a protected identity for the workflow run, and the evidence stays separate from the test job that ran the checks.

## What a receipt represents

A receipt describes the verified subject and the evidence produced for it. It can include:

- the tested commit and fixed candidate;
- the test workflow run and attempt;
- report digests and check outcomes;
- provenance and verifier version;
- trust observations and merge-status observations;
- the key or signing backend used by the attest job.

The receipt is content signed: changing the tested report or candidate changes the subject or evidence that verification must match.

## Signing configuration

The installed recorder reads `TENET_SIGNING_BACKEND`, `TENET_SIGNING_KEY`, and optional `TENET_SIGNING_KEY_ID`:

- `TENET_SIGNING_BACKEND` is a repository variable and defaults to `ed25519`.
- `TENET_SIGNING_KEY` is a protected-workflow secret containing an Ed25519 private key PEM.
- `TENET_SIGNING_KEY_ID` is an optional repository variable.

The signing helper and adapter hooks exist, but the shipped `verify --record` path uses the environment-supplied Ed25519 key. The shipped workflow has no Sigstore/GitHub attestations integration or OIDC token request, and it does not select a fallback automatically. Public signing, GitHub attestations and forge OIDC are design options in CI §5, not automatic shipped fallbacks.

Write access to the evidence store alone does not make an unsigned record trusted. Missing or unusable signing material is reported as `unsigned` with `failure`; it produces no signed receipt.

## Checking a receipt

The SDK exports `verifyReceipt`. Pass the stored `{receipt, envelope}` value and the public key used to verify it:

```ts
import { verifyReceipt } from "@vedprakash-m/tenet";

const result = verifyReceipt({
  receipt: stored.receipt,
  envelope: stored.envelope,
  key: {
    public_key,
    key_id: "sandbox-2026-12",
  },
});
```

The key can be passed through `key`, `public_key`, or `publicKey`. When the key object has no `key_id` or `keyId`, `verifyReceipt` expects the key ID to be `sha256:<fingerprint>` of the public key's DER encoding. A receipt signed with `TENET_SIGNING_KEY_ID` set carries that explicit key ID, so verification needs the same `key_id` in the public key object; a fingerprint-only key object does not match.

## The evidence store

Signed records are written under `refs/tenet/evidence/<subject-digest>/<id>.json`. The subject digest identifies the fixed content that the evidence covers. The evidence store is separate from the pull-request work tree, and the attest job has the write path for it.

The store does not prove that the test code is correct or that a change under test could not influence its own check. It gives protected provenance to the result and keeps the test and recording roles separate.

## Failed and stale evidence

The verifier distinguishes missing or unusable evidence from a passing result:

- a report from another workflow run is not matched to the candidate;
- a tampered report does not verify;
- a missing key or signature remains observable as unsigned or unavailable evidence;
- a candidate whose head changed is stale;
- a bundle that is partial or incomplete does not become a complete result;
- retry attempts keep distinct run and attempt information while staying idempotent for the relevant result.

These outcomes are visible in the receipt and the proof card instead of being rewritten as a successful result.

## Read with the card

Signed evidence strengthens provenance, but it does not replace the rest of the review:

- the change still needs adequate tests;
- independent review and external holdout cover limits of self-testing;
- trust observations describe what the host protected;
- merge protection and decision strength remain separate observations.

See [The two-job verifier](two-job-verifier.md), [CI verification](../tenet/specs/tech-spec/ci.md), and [trust observations](../tenet/specs/tech-spec/evidence.md).
