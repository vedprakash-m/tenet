# CP-0055 runner build evidence

## Build proof

- Command: `npm test -- test/runner`
- Result: 13 passed on Windows with Node 24.22.1.
- Covered: command adapter invocation and literal placeholders; structured output; transcript masking; deterministic adapter refusal; a real Git/bare-remote approval-to-ready-PR-equivalent loop; refusal of unaccepted packet edits; run-request retry; late-result recovery; expired lease takeover; coordinator/host identity and descendant stop confirmation; aggregate exit; packed `@vedprakash-m/tenet` and `@vedprakash-m/tenet-runner` at the same exact version.
- CP-0020 remains external to this build. `workNext` and `recordRun` are reached through `runner/src/core-api.ts` and exercised against a contract fake.

## Named host observation

- `tenet-runner doctor --qualify copilot-cli` produced candidate evidence for Copilot CLI 1.0.126 on Windows. All four checks passed.
- The same local loop passed with Copilot CLI 1.0.126, including a real host edit, changed-file hashing, structured result, push, ready PR-equivalent receipt, and resumed reservation.
- See `local-loop.md` and `copilot-cli-1.0.126-win32.json`.

## Real-sandbox gaps

The public-host observation still needs hosted PR transitions, hosted branch protection and CI, public-sandbox policy enforcement, macOS and Linux named-host qualification, and Owner-promotion of qualification records.
