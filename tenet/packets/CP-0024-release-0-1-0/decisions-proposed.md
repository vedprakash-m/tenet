# CP-0024 proposed decisions

These answer the twelve rows in [preflight.md](preflight.md). Each item gives the rule I recommend, where its text would go, an alternative, and why I recommend it. The Owner approves or changes them item by item. Nothing here takes effect until the Owner approves it.

Drafted by the independent reviewer (Sonnet). The reviewer will later review CP-0024's build against the text the Owner approves, not against this draft.

Changes to PRD requirements are L1 changes and need the Owner as document owner (R-209). Changes to CI §3 are marked **PROTECTED – needs Owner approval**. Tech spec §2 is `provisional` and also needs the Owner.

## How to approve

Answer each item with *approve*, *approve with change: …*, *take the alternative*, or *defer*. G1, G2, G3 and G6 need Owner actions outside this repository (npm and GitHub settings). Please settle those first.

| Item | Topic | Recommendation | Touches |
|---|---|---|---|
| G1 | Version and npm tag | npm 0.4.0; publish under `next`, re-prove, then move `latest`; record why 0.1.0–0.2.0 used `latest` | PRD R-221 (L1), `release.yml`, ledger |
| G2 | Runner package | Pack and publish both workspaces, core first; retry the same version on a partial publish | `release.yml`, `runner/package.json` |
| G3 | Publishing credential | npm trusted publishing; remove `NPM_TOKEN` after the first runner publish | `release.yml`, npm settings (Owner) |
| G4 | Action pins | Pin `release.yml` actions by SHA, as CI §3 does | `release.yml` only; CI §3 unchanged |
| G5 | Kit archive and `kit.json` | Define both, below | tech spec §2 (provisional), onboarding §4 |
| G6 | Schema site | Schema `<minor>` follows the standard (stays `0.1`); a Pages job after publish; a resolution check | L-0031 unchanged, `release.yml`, Pages (Owner) |
| G7 | Licence files | Ship `LICENSE` and `LICENSE-docs` in both tarballs; the manifest check asserts them | `package.json`, `runner/` |
| G8 | Asserted file list | `package.json` is the list; update tech spec §2 to match | tech spec §2 (provisional) |
| G9 | R-004 and R-005 proof | A release test over `kit/CHANGELOG.md` and `pkg/migrations/` | plan 0.1.0 CP-0024 Fixtures |
| G10 | Real-sandbox gate | The public sandbox; the release may ship with named observations pending only if the Owner says so in the release decision | plan 0.1.0, ledger |
| G11 | Release decision | The builder drafts a new ledger file; the Owner approves it | ledger (new file) |
| G12 | Starter pin | Pin the starter only from the verified registry digest, after publication | onboarding §4 step 7 |

## G1. Version and npm tag

**Rule.**
- Release 0.1.0 is npm `0.4.0` (open PR #154).
- `release.yml` publishes under `next`, as R-221 and onboarding §4 say.
- After publication, the release job re-runs CP-0013's proving against the registry package at `verify` (CP-0013 F4) and compares the bytes with the tested tarballs (onboarding §4 step 6). Only then does it run `npm dist-tag add @vedprakash-m/tenet@0.4.0 latest`, and the same for the runner.
- R-221's "until 0.1.0" is read as the standard's 0.1.0: from npm 0.4.0 on, releases end on `latest`.
- A new ledger entry records that npm 0.1.0 to 0.2.0 were published straight to `latest`, against the written rule.

**Why.** Users who run `npm install @vedprakash-m/tenet` never get bytes that failed the re-check. The written rule and the workflow agree again.

**Alternative.** Keep publishing straight to `latest` and change R-221 and onboarding §4 to match (an L1 change). Simpler, but a bad publish reaches every user at once.

## G2. Runner package

**Rule.**
- `runner/package.json` gets `name: @vedprakash-m/tenet-runner`, `version` equal to the root's, and `dependencies: {"@vedprakash-m/tenet": "<exact version>"}` (CP-0055 E12; tech spec §2).
- `release.yml` packs both workspaces once, records both digests in `SHA256SUMS`, and runs the packed journey with both tarballs.
- Publish the core first, then the runner. If the runner fails, retry with the same version (onboarding §4 step 4). Never bump the version to recover.
- The first publish of the new package needs the Owner's npm account: create the package, or configure its trusted publisher (G3).

**Why.** Users install the runner against the core it was tested with, and publishing the core first means the runner's dependency always resolves.

## G3. Publishing credential

**Rule.** Use npm trusted publishing from `release.yml`'s `publish` job, which already has `id-token: write`. For the first runner publish only, if trusted publishing cannot be configured before the package exists, use a short-lived granular token, as onboarding §4 allows. Then remove `NPM_TOKEN` from the repository secrets (an Owner action).

L-0056 D2 is unaffected: it limits the recorder workflow, not the release workflow.

**Alternative.** Keep `NPM_TOKEN` and change onboarding §4. I advise against it: a long-lived publish token is what trusted publishing replaces.

## G4. Action pins

**Rule.** Pin every action in `release.yml` by commit SHA, with the tag in a comment, as CI §3 requires for Tenet's own workflows. CI §3 is not edited. This applies its existing rule to the workflow that holds publish rights.

**Alternative.** Leave the tags. The CI §3 rule covers the workflows Tenet writes into projects, so this is a choice, not a conflict. I still recommend pinning, because this job can publish.

## G5. Kit archive and `kit.json`

**Rule.**
- `kit.json` (generated by `npm pack`'s `prepack`, never committed): `{schema_version: 1, package, version, kit_sha256, files: [{path, sha256}]}`. Paths are relative to `kit/`, sorted by path bytes. `kit_sha256` uses the same algorithm as `tenet.lock`'s `kit_sha256`, so a vendored kit can be checked against either.
- Kit archive: `tenet-kit-<version>.tar.gz` holding `kit/` and `kit.json`, built from the packed tarball's `package/kit/` (not from the working tree). It is listed in `SHA256SUMS` and attached to the GitHub release.
- The text goes into tech spec §2 (provisional) and onboarding §4 step 5, with the Owner's approval.

**Alternative.** Drop the kit archive and `kit.json` (`init --vendor` already copies the kit from the package), and delete them from tech spec §2, onboarding §4 and CP-0024 Owns.

## G6. Schema site

**Rule.**
- Schema `$id`s follow the standard's minor version and stay `/schemas/0.1/`. npm versions move faster than the standard, and a schema ID should change only when the standard does.
- The Owner enables GitHub Pages from Actions.
- A `pages` job in `release.yml`, after publication, publishes `kit/schemas/` from the packed tarball to `/tenet/schemas/<minor>/`.
- A release step then fetches every `$id` and compares the bytes. This network use is in the release workflow only. The CLI still never fetches schemas (R-080).

**Alternative.** Schema `<minor>` follows npm (`/schemas/0.4/`). That changes every `$id` and every project's validation at each npm minor, so I advise against it.

## G7. Licence files

**Rule.** Add `LICENSE` and `LICENSE-docs` to the root `files` list. Put copies of both in `runner/`, kept identical by a test. The release manifest check asserts that both files are in each tarball.

## G8. Asserted file list

**Rule.** `package.json` `files` is the list the release asserts. Update tech spec §2 (provisional) to match: list the shipped `pkg/conformance` folders by name, and drop `pkg/hosts` until a packet creates it.

**Alternative.** Make `package.json` match tech spec §2. That would ship all of `pkg/conformance`, including the red-team cases. Whether those may ship is itself an Owner question (`pkg/evals` must not; `pkg/conformance` may).

## G9. R-004 and R-005 proof

**Rule.** Add `test/release/changelog/`, which reads `kit/CHANGELOG.md` and `pkg/migrations/`:
- the released version has a changelog section;
- each `breaking` entry names its migration file, and that file exists;
- each removal names a `deprecated` entry from an earlier minor version (R-005).

Add fixture cases to CP-0024's Fixtures: `missing-changelog`, `breaking-without-migration`, `removal-without-deprecation`.

## G10. Real-sandbox gate

**Rule.**
- The careful lane runs in the public sandbox (L-0056 D4), with the Owner's second identity giving the approval, and the Owner running the paid hosts.
- The release decision (G11) lists every observation still pending.
- The release ships with pending observations only if the Owner says so in that decision. The announcement (evidence track) waits for them in any case.

**Why.** It keeps the plan §1 gate honest without blocking a release on an account setup only the Owner can do.

## G11. Release decision

**Rule.** The builder drafts a new file, `tenet/ledger/L-nnnn-release-0.1.0.md`, following L-0050. It records:
- the npm and standard versions;
- the tested tarball digests and the matching registry digests;
- the CI run IDs for all three platforms;
- the observations that are done and those still pending;
- the dist-tag move.

The Owner approves it in the release pull request. The release notes live in the CP-0024 packet, as in 0.2.0.

## G12. Starter pin

**Rule.**
- After publication and the G1 re-check, pin `examples/starter/tenet.lock` to the registry `integrity` and `kit_sha256` of the published package. Never use a local or pre-publication digest.
- Then copy the payload to the template repository and tag it (CP-0013 F2; onboarding §4 step 7).
- A release test fails if the starter's pin differs from the tested tarball's digest.
