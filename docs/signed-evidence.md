# Signed evidence

Tenet 0.3.0 ships signed evidence for verifier results. The attest job writes a signature with the protected identity for the workflow run, and the evidence stays separate from the test job that ran the checks.

## What a receipt represents

A receipt describes the verified subject and the evidence produced for it. It can include:

- the tested commit and fixed candidate;
- the test workflow run and attempt;
- report digests and check outcomes;
- provenance and verifier version;
- trust observations and merge-status observations;
- the key or signing backend used by the attest job.

The receipt is content signed: changing the tested report or candidate changes the subject or evidence that verification must match.

## Signing backends

The backend depends on repository hosting and protection:

- Public repositories can use public signing and a transparency log, such as Sigstore or GitHub attestations.
- Private repositories can use a protected-workflow Ed25519 secret and the public half published in `tenet.yaml`.
- If neither protected backend succeeds, Tenet can use a verified forge OIDC token as a fallback.

Write access to the evidence store alone does not make an unsigned record trusted. The stored evidence is tied to the protected attest identity and its signing path.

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
