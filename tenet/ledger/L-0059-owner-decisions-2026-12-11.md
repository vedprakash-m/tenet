---
id: L-0059
kind: decision
date: 2026-12-11
packet: null
title: "Owner decisions settle 0.3.0 sandbox evidence, 0.4.0 contracts and release closure"
---
# L-0059 · Owner decisions on 2026-12-11

## Context

On 2026-12-11 Ved approved decisions that settle release evidence and the 0.4.0 contracts for CP-0020 and CP-0055.

## Decision

The Owner decides:

1. **S13 release-candidate exception.** The s13 starter integrity exception extends to 0.3.0-rc.3 and later candidates, limited to the same three values in `04-onboard-inventory.json`.
2. **Sandbox bootstrap.** One one-time sandbox bootstrap is approved for tenet-sandbox rc.3, recorded directly as a bootstrap rather than a release gate. It pins rc.3 as the target and records tenet-sandbox#21, the known rc.1 recorder failure, as a baseline.
3. **Public key location.** Ved commits the public key for `sandbox-2026-12` at a fixed path in the sandbox repository, for example `.tenet/keys/sandbox-2026-12.pub`; the private key is never committed.
4. **Optional-health base.** An isolated non-default optional-health base branch is approved for proof work that needs an optional health indicator. The indicator is advisory and single; the main/default policy is not changed.
5. **Decision and override proof.** A recorder replay counts as 0.3.0 proof for decisions that cannot be observed live. The live re-request stays in 0.3.1. The override is proved on rc.3, after code is fixed if needed, with proof of the actor, subject, evaluation, expiry and check conclusion.
6. **CP-0055 E1, E5 and runner diagnostics.** The E1 network boundary, E5 adapter contract, the contracts §8 runner row, and the contracts §13 runner diagnostic rows are approved for CP-0055.
7. **CP-0020 protected items.** The protected CP-0020 items approved in #151 are settled for the 0.4.0 contracts. PR #186 removes their marker text.
8. **CP-0061 p04.** The p04 sampled-runs rule is the merged packet rule: `agree` concatenates samples and `distinct` refuses overlapping selectors.
9. **0.3.1 plan and Gate 5.** The 0.3.1 plan is approved, with Gate 5 on a free organization. The public synthetic sandbox required for Gate 5 is Ved's responsibility.
10. **Release drafts and rc.3 close-out.** #140, #136 and #170 are closed. #177 closes after rc.3 is tagged, not after rc.3 evidence and release review.

## Evidence

Ved replied "Approve all" to the ten recommendations on 2026-12-11.
