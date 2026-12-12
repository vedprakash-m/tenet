# CP-0055 runner build evidence

## Build proof

- Command: `npm test -- test/runner`
- Result: 11 passed on Windows with Node 24.22.1.
- Covered: command adapter invocation and literal placeholders; structured output; transcript masking; untested-adapter refusal; run-request retry; late-result recovery; expired lease takeover; process identity and stop; aggregate exit; packed `@vedprakash-m/tenet` and `@vedprakash-m/tenet-runner` at the same exact version.
- CP-0020 remains external to this build. `workNext` and `recordRun` are reached through `runner/src/core-api.ts` and exercised against a contract fake.

## Pending Owner observation

The real public-sandbox careful-lane observation is pending. It still needs the accepted definition and candidate revisions, decision request, evaluation and card locator, adapter combination, host versions, platforms and promoted qualification records.
