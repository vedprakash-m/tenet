# Tenet 0.2.1 · Draft

This draft waits for live replay evidence. It must not be published until the 0.2.1 release gate is met.

## CP-0019 · Decisions on pull requests

0.2.0 proved decision capture against fixtures and independent cases. 0.2.1 prepares the live replay for:

- native approval;
- reply approval;
- stale edit;
- ambiguous reply;
- ready;
- draft;
- close.

The Owner runbook is `tenet/packets/CP-0019-decisions/sandbox-replay-runbook.md`. It uses the same replay script and test already present on `main`.

## CP-0040 and CP-0046 · Real-sandbox evidence

The draft also prepares the single-sitting real-sandbox checks required by CP-0040 and CP-0046:

- a fork pull request with required checks concluding `neutral` and `failure`;
- sealed test and attest paths;
- signed candidate and tamper paths;
- wrong-run, retry, partial-shard and fork paths;
- person-presence and missing-key evidence.

These paths remain evidence pending. They are not represented as passed in this draft.

## Release status

No replay evidence, exact 0.2.1 package integrity or publishing decision is assumed. Record the replay evidence in CP-0019 and the release gate audit before changing this draft into a release.
