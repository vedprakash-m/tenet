# Independent reader (CP-0027, R-064)

A read-only evaluator written from the specification text, without the SDK. It reads a case and prints canonical JSON. It makes no network or model calls and writes nothing.

    node pkg/independent-reader/cli.mjs <input.json|input.yaml>
    node pkg/independent-reader/compare.mjs

Do not import anything from `src/`, `runner/` or `dist/` here: the value of this folder is its independence. Where the text does not define a behaviour, the reader answers `{"supported": false}` instead of guessing.
