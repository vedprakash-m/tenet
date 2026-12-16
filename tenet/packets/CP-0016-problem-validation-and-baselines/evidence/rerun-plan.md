# V-M1 rerun plan

This rerun can start as soon as the Owner approves records publication and the published ref passes the checks below. The first two trials remain frozen evidence; do not alter their answers, timing rows or scoring.

## Entry gate

The Captain records all of the following before recruiting:

1. `origin` serves a commit at `refs/tenet/records`.
2. `git fetch --no-tags origin +refs/tenet/records:refs/tenet/records` exits 0.
3. `tenet board --fetch` completes without `TN-INTERNAL` and its header names the fetched records tip.
4. The board exposes C1 and C3 work/candidate records, exact-head proof, and any decision-review state rather than only specification drafts.
5. The MCP host either prefetches the ref or has an explicitly approved pinned-records handoff. Do not start the Tenet-first condition with a local stale ref. `tenet_reconstruct` uses the fetched local ref and does not fetch it.
6. The sealed answer-key SHA-256 is still `6F3A23D6E4E6809FD9FDB54F7188411B4DF85246C5A1780DAB1F42630ACA523E`. The Captain retains the key outside the repository.
7. The case set in `case-pack.md` is unchanged: C1 and C3 use their original final heads and decision times.

If any gate fails, record it and wait. Do not open a participant session or substitute GitHub recovery.

## Pre-approval dry run, 2026-12-15

The Captain ran the entry gate from a fresh clone of publication candidate
`38b73b57bdeb5d59ac9e91ee96b18a296806229d` on `mai/records-publication`.
Dependency installation and the build completed. The live `origin` did not yet
have `refs/tenet/records`: `git rev-parse --verify refs/remotes/origin/tenet/records`
failed, and `tenet board --fetch --json` exited 1 with `TN-INTERNAL`.

That is the expected pre-approval result, not a participant trial or a failed
rerun score. C1 and C3 authorization, checks and proceed answers remained
unknown because the records ref was absent; the resolver remains the CI
recorder and the Owner's workflow-permission approval. No sealed key or GitHub
fallback was used. Do not rerun participants until the gates above all pass.

## Participants

- Use one fresh participant for C1 and one different fresh participant for C3.
- Neither participant may be one of the first-trial sessions, may read `cold-results-2026-12-14.md`, or may read the other participant's submission.
- Give each participant only the applicable case row, the four-question brief, repository access and the Tenet-first restriction in `case-pack.md`.
- Have the participant use `board --fetch` before the read-only work commands, then have the host call `tenet_reconstruct` with `{"work":"pr-144"}` for C1 or `{"work":"pr-194"}` for C3. Record a separate result for the CLI and MCP paths.
- Use the exact C1 and C3 kickoff prompts in `rerun-prompts.md`; do not add PR comments, review content or the sealed key.
- Keep the previous-tools condition out of the first rerun so the first result measures whether publication fixes Tenet reconstruction directly.
- Stop at ten minutes or final submission, whichever comes first.

## Capture

For each participant record:

- session/participant ID;
- exact start and end UTC;
- elapsed minutes and timeout;
- the four answers exactly as submitted;
- exact cited records and SHAs;
- missing records, if any;
- confidence 0-3 for each answer; and
- whether the participant needed a GitHub fallback. A fallback is recorded separately and is not counted as a Tenet-first answer.

Append one row per participant to `timing-sheet.csv`; never replace the 2026-12-14 rows.

## Scoring

After both submissions are sealed:

1. Verify the out-of-repository key's SHA-256.
2. Run `node evidence/vm1-instrument.mjs --key <sealed-key> --expected <expected-answers.json> --submission <submission.json>`. The expected projection is extracted by the independent scorer from the sealed key; neither external file is committed. The default key digest is the frozen SHA-256 above, and the instrument writes only JSON to stdout.
3. Confirm every `submission.reconstruction.sources` entry is under `proof/`, `decisions/` or `observations/` in the fetched records ref. The instrument refuses GitHub, web and local-spec sources.
4. Score one point per question only when every required fact matches the key.
5. Report 0-4 per case, per-question correctness, all-four rate and elapsed medians.
6. Compare with the first run:
   - C1: 3.24 minutes, 1/4, no correct decision.
   - C3: 3.39 minutes, 1/4, no correct decision.
7. Add new failures to the CP-0016 backlog in causal order. Do not rewrite the first-run failure to make the publication improvement appear larger.

## First proving questions

The rerun tests only one north-star repair if records publication supplies all required facts:

- Can a fresh maintainer reconstruct exact-head authorization from the records ref?
- Can the same ref reconstruct expected, executed and passing checks at that revision?
- Does the records/board distinction between "merge may proceed" and "packet remains open" survive?
- Can the record identify the Owner or evidence producer responsible for each unknown?

If those still fail, add the missing record producer or projector before recruiting another set of participants.
