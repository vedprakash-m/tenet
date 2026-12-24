# Independent reader (CP-0027, R-064)

A read-only evaluator written from the specification text, without the SDK. It reads a case and prints canonical JSON. It makes no network or model calls and writes nothing.

    node pkg/independent-reader/cli.mjs <input.json|input.yaml>
    node pkg/independent-reader/compare.mjs

Do not import anything from `src/`, `runner/` or `dist/` here: the value of this folder is its independence. Where the text does not define a behaviour, the reader answers `{"supported": false}` instead of guessing.

## What it reads

Part I, the sections it names, and, since the third pass, tech spec §§5, 6.2 and 8 (leases, the `minimal` pack, generated views) and the build contracts CP-0007, CP-0019, CP-0042 and CP-0049 in `specs/plan/`. Much of what the reader needs is stated only there.

    node --test pkg/independent-reader/reader.test.mjs
