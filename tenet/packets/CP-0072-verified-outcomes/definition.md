---
packet: CP-0072
version: 1
---
# CP-0072 · Verified outcomes

> Draft for the Owner's approval. The rules are in [CI: verified outcomes](../../specs/tech-spec/ci/verified-outcomes.md). This file is the build contract.

## Why

`tenet board` and `scripts/announcement-gate.mjs` count verified outcomes, but nothing writes them. The specifications name the storage and leave out who starts a quick change's record and who closes it.

## Build contract

1. *Needs:* CI §§3–4 and verified outcomes; contracts §§2 and 5; kernel §1; TS §§5 and 6.2.
2. *Owns:* `src/verify/outcomes.ts` (new), its call in `src/verify/record.ts`, the write in `src/verify/records.ts`, the title, creation time and last-edit time in `src/verify/forge.ts`, an optional `work_outcomes` in `kit/schemas/board.json` and its generated type, and `test/verify/outcomes.test.ts`.
3. *Exports:* `deriveOutcome(card, pull, existingEvents, now) → {events, reasons} | null` and `projectOutcomes(works, packets) → work_outcomes[]`. Both are pure.
4. *Behavior:* As the specification says. One records commit holds the proof, events and board.
5. *Edge cases:* No acceptance block; an item added after merge; unknown edit time; two pull requests in one push; a pull request that touches a packet; rerun; a rejected push; an existing closed stream; a malformed event; an unavailable bundle; an imported packet.
6. *Out of scope:* Signing; new workflow triggers or permissions; counting changes merged before this ships; changes to replay or to `tenet close`.
7. *Fixtures:* `test/verify/fixtures/outcomes/`, plus independent cases written by someone who does not see the build.
8. *Proving:* `node --test "test/verify/outcomes.test.ts" "test/verify/record*.test.ts" "test/views/**/*.test.ts"` on three platforms. Then merge one real quick change to `main` and show it as verified in `node scripts/announcement-gate.mjs --limit 5`.

## Acceptance

- **AC-1:** A merged change whose items all passed gets one `integrated` outcome, and the announcement gate counts it.
- **AC-2:** A merged change with no acceptance items gets `implemented-unverified` and is not counted.
- **AC-3:** Acceptance text edited after the merge never produces a verified outcome.
- **AC-4:** Running the recorder twice gives the same records.
- **AC-5:** A careful packet counts only with an Owner-approved definition, pinned independent tests and an accepted judge result.
- **AC-6:** When the evaluation was unavailable, nothing is written, and a later run can complete it.
