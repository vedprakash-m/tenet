# Signed evidence

Tenet 0.3.0 plans signed evidence for verifier results. The attest job writes a signature with a protected identity for the workflow run, and the evidence stays separate from the test job that ran the checks.

## What a receipt represents

The evaluation receipt is signed content. The recorder creates it with:

- `schema_version`;
- `id`;
- `subject_digest`;
- `repository`;
- `work`;
- `evaluation_id`;
- `subject`, with `repository`, `commit`, and `target`;
- the proof `card`;
- the evaluation `conclusion`.

The proof card is included in the receipt. The receipt is not a general evidence file: it does not add report digests, a verifier version, trust observations or merge-status observations as separate fields. The signing envelope holds `algorithm`, `key_id`, `signature`, and `store_path`.

The signature covers the receipt and is checked against the public key and the key ID. `verifyReceipt` also recomputes the expected evidence path and requires the envelope's `store_path` to match it.

## Signing configuration

The installed recorder reads `TENET_SIGNING_BACKEND`, `TENET_SIGNING_KEY`, and optional `TENET_SIGNING_KEY_ID`:

- `TENET_SIGNING_BACKEND` is a repository variable and defaults to `ed25519`.
- `TENET_SIGNING_KEY` is a protected-workflow secret containing an Ed25519 private key PEM.
- `TENET_SIGNING_KEY_ID` is an optional repository variable.

The signing helper and adapter hooks exist, but the shipped `verify --record` path uses the environment-supplied Ed25519 key. The shipped workflow has no Sigstore/GitHub attestations integration or OIDC token request, and it does not select a fallback automatically. Public signing, GitHub attestations and forge OIDC are design options in CI §5, not automatic shipped fallbacks.

In 0.3.0, setting `TENET_SIGNING_BACKEND=sigstore` or `oidc` does not activate a public signing fallback. The installed private-key path does not support those backends, so signing fails and the recorder reports `unsigned` with `failure` at `verify` or `assure`.

Write access to the evidence store alone does not make an unsigned record trusted. At `verify` or `assure`, missing or unusable signing material is reported as `unsigned` with `failure`; it produces no signed receipt. Lower levels do not add this signing result.

For a public Sigstore probe, `unavailable` is distinct from `unsigned`. Missing `gh`, an HTTP or authentication error, invalid verifier output, replay mismatch or process termination makes the probe unavailable and writes no tamper evidence. The explicit no-attestations result for the exact receipt is the only operational result that the tamper probe reports as `unsigned`; all other verifier failures stop the gate.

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
- a missing key or signature is observable as unsigned or unavailable evidence;
- a fixed merge candidate is stale when its checkout is stale, its candidate ref no longer resolves to the tested commit, or a member head is not an ancestor of the tested candidate; a member head that remains an ancestor is not stale;
- an ordinary pull request whose current head differs from the workflow delivery is filtered out, so it may produce no proof card or receipt;
- a listed artifact that is unavailable or a bundle whose shard is invalid does not become a complete result;
- retry attempts keep distinct run and attempt information while staying idempotent for the relevant result.

Where the recorder produces a proof card, it shows the outcome it detects. Missing signing material produces no signed receipt. Signing happens before the evidence-store write, so a storage failure means the recorder could not confirm that the signed receipt was kept; an identical receipt may already exist at its immutable path, while a conflicting write leaves the existing receipt in place. A stale ordinary pull request delivery is different: if it is filtered out, the recorder may stop with no matching change and publish no card or receipt.

## Read with the card

Signed evidence strengthens provenance, but it does not replace the rest of the review:

- the change still needs adequate tests;
- independent review and external holdout cover limits of self-testing;
- trust observations describe what the host protected;
- merge protection and decision strength remain separate observations.

See [The two-job verifier](two-job-verifier.md), [CI verification](../tenet/specs/tech-spec/ci.md), and [trust observations](../tenet/specs/tech-spec/evidence.md).
