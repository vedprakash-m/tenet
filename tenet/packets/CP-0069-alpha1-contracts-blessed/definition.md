---
packet: CP-0069
version: 1
---
# CP-0069 · Alpha.1 contracts settled, trimmed and blessed

> Opened on 2026-11-28 under [L-0047](../../ledger/L-0047-alpha1-blessing-scope.md). It closes when the Owner has blessed every section in the scope list below. It then unblocks CP-0049.

## Why

The alpha.1 build contracts still point at CP-0067's readiness reports as proposals, and two of them were rated "not ready". The Owner settled the open questions as OD-1 to OD-12 ([L-0043](../../ledger/L-0043-owner-decisions-0.2.0.md)), but that text isn't in the contracts yet. Three of the files the builders read are over 90% of their token budget. And the independent cases were written for record formats that 0.1.x has since changed (OD-3).

## Work

| Track | Brief | Pull request | Touches |
|---|---|---|---|
| 4 · Flash | [track-4-flash.md](briefs/track-4-flash.md) | `CP-0069 trim: …` (first) | `tech-spec/ci.md`, `tech-spec/contracts.md`, `tech-spec/onboarding.md` |
| 1 · GPT | [track-1-gpt.md](briefs/track-1-gpt.md) | `CP-0069 contracts: …` (part A now; part B after track 4 merges) | `plan/alpha.1.md`, `tech-spec.md`, `tech-spec/{kernel,agents,algorithms,evidence,messages}.md`; then `ci.md` and `contracts.md` |
| 2 · Gemini | [track-2-gemini.md](briefs/track-2-gemini.md) | `CP-0069 cases: …` | `pkg/conformance/{kernel-schemas,events,gate,decisions,full-board,evaluator-trial}/`, `pkg/conformance/INDEPENDENT.md` |

Track 2 works from the contract text on `main` and from track 1's pull request once it's open. Where they disagree, it reports, and doesn't choose.

## Scope list: what the Owner blesses

| File | Sections |
|---|---|
| `specs/plan/alpha.1.md` | the whole file |
| `specs/tech-spec.md` | §3 the seven primitives · §4 the gate rule · §5 events, reduction and replay · §6 policy · §8 views |
| `specs/tech-spec/kernel.md` | §1 to §4 |
| `specs/tech-spec/contracts.md` | §1 files and identifiers · §5 proof card and board models · §8 commands · §11 determinism · §12 evidence payloads · §13 error codes · §14 loops |
| `specs/tech-spec/ci.md` | §3 workflows · §4 records ref · §6 decisions and proof · §10 outcomes |
| `specs/tech-spec/evidence.md` | §1 evidence payloads |
| `specs/tech-spec/agents.md` | §5 loops |
| `specs/tech-spec/algorithms.md` | ALG-01, ALG-05, ALG-06, ALG-07 |
| `specs/tech-spec/messages.md` | §3 alpha.1 message templates |

That's 28 sections plus the alpha.1 plan. Track 1 updates this list in its pull request if a settled contract names another section.

## Acceptance

- **AC-1:** every contract field the CP-0067 readiness reports rated gap, stale or conflict reads as settled text, following OD-1 to OD-12. No contract says "Proposal" or points to a readiness report for a rule.
- **AC-2:** OD-2 (the loop step cap is 20 in `agents.md` §5) and OD-6 (TS §3's `git-tree` subject wording) are in the spec text.
- **AC-3:** each file in the scope list is under 90% of its budget, so `tenet check` gives no budget warning for it. The trim changes no meaning.
- **AC-4:** the independent cases for alpha.1 match the settled contracts and today's record formats (OD-3). The CP-0067 audit's stale and conflict rows are each fixed or explained.
- **AC-5:** `npm run lint`, `npm test` and `node dist/cli.js check` pass on each pull request, on Linux, Windows and macOS.
- **AC-6:** the Owner blesses every section in the scope list with `tenet bless`, and `tenet check` shows them as blessed.

## Out of scope

Any alpha.1 code in `src/`, `kit/` or `test/`. Sections outside the scope list. `kit/TENET.md`, `tenet/vision.md`, existing ledger files and `tenet.yaml`.
