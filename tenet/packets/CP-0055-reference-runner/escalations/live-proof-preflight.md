# CP-0055 live-proof preflight

**Status.** Pending real-sandbox observation under L-0061 decision 4. This is an operational preflight, not a claim that the live proof passed.

## What exists

- The reference runner and its fake-host proofs build on Windows, macOS and Linux.
- The Windows local command-adapter loop and named-host loop are recorded in `evidence/local-loop.md`.
- `evidence/live-sandbox-proof.mjs` drives a careful-lane proof in a public GitHub sandbox. It:
  - refuses a non-public repository, a wrong active `gh` identity, a different origin, a dirty checkout or a base that is not the origin default;
  - backs up and restores `.tenet/runner.yaml`;
  - creates a synthetic host and runs the selected adapters from new work through approval and completion;
  - waits for the Owner's approval at each draft pull request; and
  - writes repository, bot, base, pull-request, check, reservation and receipt evidence as JSON.
- L-0061 decision 4 requires a public sandbox, a `bots[]` identity and hosts run by the Owner. The packet remains "pending real-sandbox observation" until that proof is completed and reviewed.
- The command adapter is development-only. It has no `tested.json` promotion path, and Windows command-adapter execution is covered by three-platform fake-host tests. Named hosts require an exact version/platform qualification record.

## What the Owner must provision

1. A public synthetic sandbox repository with:
   - a clean default branch, expected to be `main`;
   - the required-check and branch-protection configuration;
   - the Tenet and recorder workflows needed to produce the hosted evidence; and
   - no unrelated active changes.
2. A `bots[]` GitHub login with `git` and `gh` write access to the sandbox. This login must differ from the Owner's approval identity.
3. The Owner's sign-in for the named host to be exercised: Copilot CLI or Claude Code.
4. A build host with Node 22 or newer, `git`, `gh`, the exact Tenet core package and the matching `tenet-runner` package.
5. A clean sandbox checkout whose `origin` is exactly the selected public repository and whose `origin/HEAD` points at the selected base.
6. Time for the Owner to approve each draft pull request from the Owner identity. No agent or bot login may approve it.

## Windows host qualification

The specification intentionally does not qualify the command adapter. The expected command below refuses rather than creating a false record:

```text
tenet-runner doctor --qualify command --json --cwd <checkout>
```

Expected result: `TN-ENV-ADAPTER-UNTESTED`, exit 3, with no candidate file.

For an installed named host, run the qualification on the Owner's Windows machine:

```text
tenet-runner doctor --qualify copilot-cli --cwd <checkout>
```

or:

```text
tenet-runner doctor --qualify claude-code --cwd <checkout>
```

Inspect `.tenet/runner/qualify/<adapter>-<version>-win32.json`. Every `checks[].ok` value must be true. A reviewed pull request must copy the candidate into `runner/adapters/<adapter>/tested.json`; a qualification run never promotes itself.

## Exact live run

1. Check out the exact published or release-candidate revision in the Tenet repository and build it:

   ```text
   npm ci
   npm run build
   npm run build --workspace runner
   ```

2. Run and review the required named-host qualification record on the Owner's machine. If the exact host version/platform is intentionally used as untested, the live script's `--allow-untested` pass must remain visible in the resulting run records.
3. Authenticate `gh` as the sandbox `bots[]` login:

   ```text
   gh auth switch --user <bots-login>
   gh api user --jq .login
   ```

4. Clone the public sandbox. Fetch `origin`, confirm that the checkout is clean and confirm:

   ```text
   git remote get-url origin
   git symbolic-ref --short refs/remotes/origin/HEAD
   ```

   The origin repository must match `--repo`, and the symbolic default must match `--base`.

5. From the exact Tenet checkout, run:

   ```text
   node tenet/packets/CP-0055-reference-runner/evidence/live-sandbox-proof.mjs --sandbox <absolute-sandbox-checkout> --repo <owner/repository> --bot <bots-login> --base main --adapters command,copilot-cli --output <absolute-evidence.json>
   ```

   Select `claude-code` instead of `copilot-cli` only when the Owner explicitly provisions and qualifies that host.

6. When the script prints a draft pull-request URL, switch to the Owner identity in the GitHub UI and make the required approval. Press Enter in the script only after the approval is visible. The script never approves or merges.
7. Let the runner resume with `--until done`. Confirm:
   - every required check is green;
   - head and base commits match the evidence;
   - the pull request is ready only after approval and successful candidate publication;
   - the final reservation has no active coordinator or host; and
   - `run.started` and `run.ended`, outputs, receipts and host versions are present.
8. Preserve the output JSON, transcript digests if retained, qualification records, pull-request URLs and CI run URLs with CP-0055 evidence.
9. Review the evidence before changing any "pending real-sandbox observation" wording. Stop on any failure. A fake-host or package-only pass is not a substitute.

## Non-goals

- This preflight does not provision the public sandbox, bots account, host sign-in or branch protection.
- The script does not approve, merge, bless or change policy.
- A successful run does not by itself authorize 0.4.0 release wording; the Owner and the independent review still assess the evidence.
