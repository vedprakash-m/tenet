---
tenet:
  spec: 1
  doc: tech-spec
  level: L2
  version: "0.12"
  owner: ved
sections:
  3-onboarding-measures-alg-13:
    state: draft
    digest: sha256:a00346e4acb3192a523dcb9d69c2473aef6780aa78a17225cae471fb84949eda
    flags: []
---
## 3. Onboarding measures (ALG-13)

- **A statement** is one requirement line, or one sentence in a vision, design, experience or plan section.
- **Kept:** whitespace-collapsed, `{…}`-removed text identical in draft/blessed copy. Other text is substantive edit. Unchanged adoptions count in `kept` and `adopted`; deleted drafts count in `edited` (`kept + edited === drafted`). `bless` compares each finished section with `drafted_at_rev`, the commit holding the agent's draft, then writes `<records>/blessed/log.jsonl` (**proposal · CP-0066 AB-A5:** `minutes` tracks section review). Missing or unreachable `drafted_at_rev` after squash merge leaves all five `statements` counts `null`.
- **Denominator:** statements in blessed or rejected sections (`defer` writes a log row but stays outside `ALG-13`).
- **Recall:** human-scored answer-key obligations matched by a kept or edited statement.
- **Invented:** statements found in neither sources nor answer key.
- **Blessing minutes (proposal · CP-0066 AB-A5):** sum section review minutes in the log.
- **Automatic checks:** every citation resolves; fixture conflicts appear as `CF` items; every fixture `asked` statement has an answer in `.tenet/onboard/interview.json`.
- **Each run records** agent, model, effort and fixture revision.
