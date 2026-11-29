---
packet: CP-0070
version: 1
---
# CP-0070 · Round 3 fixes

> Opened on 2026-11-28 at the Owner's request. These fixes ship in 0.2.0. The third dogfood run checked 0.1.2 on a private existing project. It confirmed 8 of the 12 round 2 fixes and found one new blocker. The descriptions below are synthetic.

## Why

After drafting, `tenet check` reported `TN-SPEC-MISSING-ID` on cited bullets, and its next step, `Run tenet fix`, changed nothing. So no drafted specification could pass `check`. Two smaller round 2 items were still open.

## Acceptance

### A · `check` and `fix` agree on which lines need an ID (R3-01, R2-13, R2-16)

Contracts §3 already says which bullets need an ID: bullets inside `Requirements`, `Vision` or `L0` sections, **and bullets in any section that end with a trailing non-code `{…}` metadata block**. `check` follows it. `tenet fix` adds IDs only in the first group.

- **AC-A1:** **One rule.** A single function decides whether a line needs an ID, and both `check` (`TN-SPEC-MISSING-ID`) and `fix`'s ID assignment use it. For any file, after `tenet fix`, `check` reports no `TN-SPEC-MISSING-ID`, unless `fix` reported a line it couldn't repair.
- **AC-A2:** **The next step works.** On a synthetic draft with cited bullets under a heading such as "Users", running `tenet fix` once, with no other change, makes `check` pass for that finding.
- **AC-A3:** **The draft skill shows a copyable line.** `kit/skills/draft-specs/SKILL.md` includes one complete example requirement line, in the contracts §3 syntax with an ID, origin and citation, and says to run `tenet fix` for IDs. The example passes `check` when pasted into a draft.

### B · Dead paths are only repository paths (R2-09)

A root-relative reference such as `/me/messages`, with no file suffix and a first segment that isn't a top-level folder in the repository, is reported as a `dead-path`. It's an API route.

- **AC-B1:** **Proposal.** A `/…` reference counts as a path only if its first segment exists at the repository root, or it has a recognizable file suffix, or it's an explicit Markdown link. The onboarding §1 `dead-path` rule says so.

### C · The Windows checksum line works on the real file (R2-02)

The release's `SHA256SUMS` lists `./vedprakash-m-tenet-<version>.tgz`. The PowerShell line in the README and Getting started matches only the bare name, so it fails with a null-value error.

- **AC-C1:** The PowerShell line accepts both forms (`  <file>` and `  ./<file>`), and fails with a clear message if no line matches. A test runs the documented line, or its regex, against a `SHA256SUMS` file in the release format.

### D · Smoke findings on main (2026-11-28)

- **AC-D1:** A same-version `upgrade` after onboarding leaves `.gitattributes` unchanged. The managed block keeps every path Tenet still manages, including those recorded in the prior manifest (such as `tenet/intent.md`), not only the paths in the fresh install plan. This closes CP-0068 AC-C1. [AC-D1] [CP-0070]
- **AC-D2:** `remove --json` lists in `result.removed` every file it deletes, including `.tenet/manifest.json`, matching the human "Will delete" plan. [AC-D2] [CP-0070]

## Out of scope

The interactive `bless` terminal (a host limitation in the run), npm mirrors, and GitHub Actions on the source project.
