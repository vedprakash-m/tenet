---
id: L-0059
kind: decision
date: 2026-12-11
packet: owner
title: "Owner decisions settle 0.3.0 sandbox evidence, 0.4.0 contracts and release closure"
---
# L-0059 · Owner decisions on 2026-12-11

## Context

On 2026-12-11 Ved approved decisions that settle release evidence and the 0.4.0 contracts for CP-0020 and CP-0055.

## Decision

The Owner decides:

1. **S13 release-candidate exception.** The s13 starter integrity exception extends to 0.3.0-rc.3.
2. **Sandbox bootstrap.** One one-time sandbox bootstrap is approved for the rc.3 evidence run.
3. **Public key location.** The rc.2 evidence identifies the public verification key location for `sandbox-2026-12`.
4. **Optional-health base.** An isolated optional-health base branch is approved for proof work that needs an optional health indicator.
5. **Decision and override proof.** The live proof scope covers a valid decision and override, including the actor, subject, evaluation, expiry and check conclusion; a missing or unobservable proof remains a separate result.
6. **CP-0055 E1, E5 and runner diagnostics.** The E1 network boundary, E5 adapter contract, and the contracts §13 runner diagnostic rows are approved for CP-0055.
7. **CP-0020 protected items.** The protected CP-0020 items approved in #151 are settled for the 0.4.0 contracts.
8. **CP-0021 p04.** The p04 red-team case uses the rule from the merged packet, not the earlier proposed text.
9. **0.3.1 plan and Gate 5.** The 0.3.1 plan is approved, with Gate 5 on a free organization.
10. **Release drafts and rc.3 close-out.** #140, #136 and #170 are closed. #177 closes after rc.3 evidence and release review.
