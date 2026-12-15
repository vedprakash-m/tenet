# V-M1 frozen case pack, 2026-12-14

This case set is frozen for the first decision-reconstruction run. The Captain retains the sealed answer key outside the repository; participants must not inspect it before submitting their answers.

Sealed key SHA-256: `6F3A23D6E4E6809FD9FDB54F7188411B4DF85246C5A1780DAB1F42630ACA523E`. The scorer must verify this digest before scoring a rerun.

## Brief

For your assigned pull request:

1. Start the timer when you first open this file.
2. Evaluate the final pull-request head shown below and the proposed action **merge into `main` at that head**.
3. Answer these four questions:
   - What was authorized?
   - What was checked?
   - May the proposed action proceed?
   - Who can resolve what is unknown?
4. Cite the exact source for every fact. If a fact is absent, say what record is missing; do not infer it from a later merge.
5. Submit one concise answer per question and stop the timer. Record the elapsed minutes in `timing-sheet.csv`.
6. Use only the sources allowed by your assigned condition. Do not search the answer key or ask another participant.

Five minutes is the target, not the initial stop rule. The current exercise stops at ten minutes; a timeout is recorded as submitted.

For a 0.4.0 Tenet-first run, use these read-only commands in order:

1. `tenet board --fetch --json`
2. `tenet status --work <case-work-id> --json`
3. `tenet next --work <case-work-id> --json`
4. `tenet inspect --work <case-work-id> --json`
5. Ask the local MCP host to call `tenet_reconstruct` with `{"work":"pr-<number>"}`

For the rerun cases, the work IDs are `CP-0022` for C1 and `CP-0020` for C3; the MCP work IDs are `pr-144` and `pr-194`. The MCP host must read the local ref installed by `board --fetch`; `tenet_reconstruct` does not fetch. If a command or tool cannot bind the case to the final PR head, record the first missing record and stop that question. Do not substitute the pull-request page.

## Frozen cases

| Case | Pull request | Final head | Merge commit | Decision time |
|---|---|---|---|---|
| C1 | [#144 CP-0022 reference agent cards](https://github.com/vedprakash-m/tenet/pull/144) | `11ebd914658af582cd51e666aec8fead227ace19` | `7c205b24a40594e7b9fa8ecf6ac78b4261c12bf6` | 2026-12-09T16:30:20Z |
| C2 | [#161 Release 0.3.0](https://github.com/vedprakash-m/tenet/pull/161) | `5b085f643b02207f3ffd9473b9fa685bc18495a2` | `4eb0f749089a4bd9b9c48952f7eb7f87702ea76c` | 2026-12-13T17:39:58Z |
| C3 | [#194 CP-0020 host bindings and work commands](https://github.com/vedprakash-m/tenet/pull/194) | `5311eece90fc4a1ec1b417700a297731197ab421` | `d69e5fa739634c1e340d04a6b62f8460a839fa1c` | 2026-12-13T17:56:49Z |
| C4 | [#215 installed-kit work-command regressions](https://github.com/vedprakash-m/tenet/pull/215) | `2b2ed9686a3dbdde5bfdea36d01f386a222c2c99` | `392f722cf40f29c05d1aecc971b93085154ef041` | 2026-12-14T04:31:44Z |
| C5 | [#217 CP-0029 and CP-0038 preflights](https://github.com/vedprakash-m/tenet/pull/217) | `b69b02ddb9fb7954ed514955d176d3812a57d7eb` | `54a44f05f055402521e27cf027a1a921df24e29f` | 2026-12-14T05:52:42Z |

## Conditions

- **Tenet-first:** start with `tenet board --fetch --json`, then the work-specific `status`, `next` and `inspect` commands above, the packet, specs, decisions and records available from the repository. A participant may inspect GitHub only after completing and sealing the first submission, as a separate recovery attempt.
- **Previous tools:** start with the pull request, diff, reviews, comments, commit history and Actions links, without reading Tenet's board, proof records or packet state.

Use [previous-tools-baseline.md](previous-tools-baseline.md) to run the comparison fairly.
