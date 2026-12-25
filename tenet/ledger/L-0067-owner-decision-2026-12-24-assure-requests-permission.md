---
id: L-0067
kind: decision
date: 2026-12-24
packet: null
title: "Owner decision of 2026-12-24: assure and request wording, and permission to post comments"
---
# L-0067 · `assure` and request wording, and permission to post comments

## Context

L-0065 settled the choices for `assure`, request records and area readiness, but left their protected wording open until the parts were finished. While checking the joined release, a reviewer found that the standard recorder workflow could not post a decision request on a pull request, in any version up to 0.4.5.

## Decision

At about 17:33 on 2026-12-24 the Owner answered "Approve both" to:

1. **Wording for 0.4.6:** `assure` (tech-spec.md, ci.md, ci/assure.md, ci/decision-replies.md), request records (contracts.md §4a) and readiness (tech-spec.md, ux-spec.md). An area needs five completed test runs, all within the last seven days.
2. **Two old tests** (`test/verify/assure/bare-strength.test.ts`, `test/verify/campaign-record.test.ts`): their sample projects name a hidden-test check, and the first also its owner's account, author and committers. An approval that only claims a person was present is now refused at `assure`; before, the test required it to be accepted.
3. **Recorder permission:** `pull-requests: read` becomes `pull-requests: write` in the standard recorder workflow, with the matching specification text and pinned test, only to post decision requests as comments. One live test comment on the release pull request proves it before publishing.

Not decided here: the tag and publishing.

## Evidence

The Owner gave the answer in chat; it is recorded here as relayed by the coordinating session. `issues: write` was proposed first and withdrawn: two live tests in a public report on GitHub's own tracker (github/rest-api-description issue 6994) show it refused for a pull request, and `pull-requests: write` accepted.
