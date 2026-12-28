# Getting started with Tenet

Use Node.js 22 or later and Git 2.40 or later. Set your Git name and email before making commits. Pull-request proof cards need a GitHub repository with Actions enabled.

## Install

~~~sh
npm install --global @vedprakash-m/tenet@0.4.8
tenet --version
~~~

For a project-local 0.4.7 install:

~~~sh
npm install --save-dev @vedprakash-m/tenet@0.4.8
npx tenet --version
~~~

npm and npx need registry access to fetch uncached packages. If Tenet reports `TN-ENV-REGISTRY` or you know the registry is blocked, use `tenet init --offline` or `tenet upgrade --offline`. These commands record local package integrity. The flag belongs to Tenet and works after the tool and its dependencies are installed. Run `tenet doctor` to check the lock and available tools.

An unversioned npm install follows the registry's `latest` package. For a reproducible installation or upgrade, add an exact package version and keep the core and runner pair on the same version.

### Install from a release tarball

A mirror that has not synced Tenet can return 404 for both `npm install --global @vedprakash-m/tenet` and `npx`. Download a release tarball and its `SHA256SUMS` file from GitHub. Tags start with `v`; package and tarball versions do not. The repository flag targets Tenet from your own project:

~~~sh
gh release download v<version> --repo vedprakash-m/tenet --pattern "vedprakash-m-tenet-<version>.tgz"
gh release download v<version> --repo vedprakash-m/tenet --pattern "SHA256SUMS"
sha256sum -c SHA256SUMS
npm install --global ./vedprakash-m-tenet-<version>.tgz
~~~

On Windows PowerShell, verify the same tarball with:

~~~powershell
$file = "vedprakash-m-tenet-<version>.tgz"; $line = Get-Content SHA256SUMS | Where-Object { $_ -match "  (?:\./)?$([regex]::Escape($file))$" } | Select-Object -First 1; if ($null -eq $line) { throw "No checksum found for $file in SHA256SUMS" }; $expected = $line.Split()[0]; if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $expected) { throw "Checksum mismatch" }
~~~

You can use the release page in a browser instead of `gh release download`. npm dependencies in the tarball still come from your configured registry or mirror.

After the global install works, use the offline step:

~~~sh
tenet init --offline
~~~

Run `tenet upgrade` once online so CI can verify the package. If no checks appear on a pull request, check that GitHub Actions can run on the account.

## Upgrade from an earlier release

Install the 0.4.7 package, then run the upgrade in the repository. If you use the runner, install `@vedprakash-m/tenet-runner@0.4.8` too, so core and runner stay on the same version.

~~~sh
npm install --global @vedprakash-m/tenet@0.4.8
tenet upgrade
tenet doctor
~~~

`tenet upgrade` updates the lock and the managed setup files for the installed package version. It writes the changes at once, without asking. Review them with `git diff`, commit every file it changed, and merge that before you open a new pull request. If you plan to make careful changes, also add `forge_accounts: [<your account>]` to your entry under `owners` in `tenet.yaml`, and merge it before you start one.

With your own CI, Tenet adds its bundle step to the selected job and leaves that workflow's triggers and permissions alone. Add `merge_group` with `types: [checks_requested]` for a merge queue, and `push` on your default branch for [readiness](status.md#readiness).

### Configure signing

The recorder workflow reads these GitHub Actions values:

- `TENET_SIGNING_BACKEND`: a repository variable; it defaults to `ed25519` when unset, or set it explicitly to `ed25519` for the private-key path.
- `TENET_SIGNING_KEY`: a protected repository secret containing an Ed25519 private key in PEM form.
- `TENET_SIGNING_KEY_ID`: an optional repository variable. If set, it becomes the receipt's explicit key ID.

Generate a key outside the repository and keep the private PEM out of `tenet.yaml`, Git, logs and pull-request text. OpenSSL must be installed and on `PATH` for this example:

~~~sh
openssl genpkey -algorithm Ed25519 -out tenet-signing-key.pem
~~~

Store the PEM file contents only in `TENET_SIGNING_KEY`. Do not put a real private key in examples or documentation.

Setting `TENET_SIGNING_BACKEND=sigstore` or `oidc` does not activate those fallbacks in the recorder. With only the private-key environment path, that setting makes signing unusable and can produce `unsigned` with `failure` at `verify` or `assure`.

### First verify run

After setup and signing are configured:

~~~sh
tenet verify --local
~~~

Then open a pull request. The recorder reads the target lock, validates the test bundle and posts the `Tenet` check. At `verify` or `assure`, missing or unusable signing and evidence-store failures are explicit; lower levels do not add the `unsigned` signing result.

To move a project to `verify`:

~~~sh
tenet level verify
~~~

The level command checks whether a stricter rule mode needs an approved `change-policy` decision. If it refuses, it exits `4` and names the rule in human output; `tenet --json level verify` includes `TN-POLICY-RULE-DECISION`. Record that decision through the repository's approved workflow before running `tenet level verify` again. See [Troubleshooting](troubleshooting.md) for recorder and signing diagnostics.

## Use Tenet in an existing repository

Open a terminal at the root of a Git repository with at least one commit. If you finished the README quick start, continue at [Use Tenet on the next change](#use-tenet-on-the-next-change).

~~~sh
git switch -c tenet-setup
tenet init
git add -A
git commit -m "Set up Tenet"
tenet onboard --inventory-only
~~~

Read the setup plan and answer the prompts before confirming. If Tenet asks to record local package integrity because it cannot reach the public npm registry, answer `y`; Enter cancels. If no test runner is detected, Tenet asks `What command runs your tests? (blank to skip)` (with `--yes`, no test check is written). Tenet may ask about adding a report to existing CI or changing local agent settings. Use the local settings option only if you want to authorize those writes. The inventory and assignment are written to `.tenet/onboard/`. Read the inventory before giving source material to your agent.

Onboarding skips `.archive/`, `archive/` and `old/` folders at any depth and lists them as `archive` in the inventory. Its output tells you how to add a negated pattern to `onboard.exclude` when you want those folders included.

## Configure your tests

Set or fix your test command in `tenet.yaml` during the setup pull request. CI always loads `checks` from the target (base) branch so an unmerged pull request cannot weaken what tests run; if a later pull request changes a check's `run` command, the proof card notes that the change takes effect after merge. Use `tenet verify --local` to run working-tree checks and preview the proof card locally before merging.

Each entry under `checks` (typically `checks.test`) uses:

| Field | Required | Meaning |
|---|---|---|
| `run` | yes | Shell command that executes the suite from the repository root |
| `report` | yes | Report parser format. Tests: `junit`, `ctrf`, `go-test-json`, `jest-json`, or `none`. Health: `tenet-health-json`, `sarif`, `lcov` or `cobertura`; see [health indicators](health.md#indicator-inputs). Advisory: `mutation`; see [mutation](owner-controls.md#check-categories-and-mutation) |
| `report_from` | no | Where Tenet reads the report: `file` (default) or `stdout` |
| `report_path` | no | File path for the report (defaults to `.tenet/reports/<name>.xml` or `.json`) |
| `setup` | no | Commands run before `run` (for example `npm ci` or `pip install -r requirements.txt`) |

One example per built-in preset:

```yaml
# Vitest (junit)
checks:
  test:
    setup: ["npm ci"]
    run: "npx vitest run --reporter=default --reporter=junit --outputFile.junit=.tenet/reports/test.xml"
    report: junit
    report_from: file
    report_path: .tenet/reports/test.xml
```

```yaml
# Jest (jest-json)
checks:
  test:
    setup: ["npm ci"]
    run: "npx jest --ci --json --outputFile=.tenet/reports/test.json"
    report: jest-json
    report_from: file
    report_path: .tenet/reports/test.json
```

```yaml
# Node test runner (`node:test`, junit)
checks:
  test:
    setup: ["npm ci"]
    run: "node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=.tenet/reports/test.xml"
    report: junit
    report_from: file
    report_path: .tenet/reports/test.xml
```

For Python, `tenet init` reads `pyproject.toml`. If it declares a `test` extra, the setup is `pip install -e ".[test]"`, so list pytest in that extra; without one, the setup is `pip install -e . pytest`. With a `uv.lock`, the setup is `pip install uv && uv sync --all-extras --all-groups` and the test command starts with `uv run --no-sync`, so list pytest among the project's dependencies.

```yaml
# Pytest (junit)
checks:
  test:
    setup: ["pip install -r requirements.txt"]
    run: "python -m pytest --junitxml=.tenet/reports/test.xml"
    report: junit
    report_from: file
    report_path: .tenet/reports/test.xml
```

```yaml
# Go (go-test-json)
checks:
  test:
    setup: ["go mod download"]
    run: "go test -json ./..."
    report: go-test-json
    report_from: stdout
```

```yaml
# CTRF (ctrf)
checks:
  test:
    setup: ["npm ci"]
    run: "npm test"
    report: ctrf
    report_from: file
    report_path: .tenet/reports/test.json
```

Use `report: none` when a check exits 0 or non-zero without producing a machine-readable report. Use `report: sarif` for [health findings from security scans](health.md#indicator-inputs); it is a health format, not a generic test report.

To keep folders out of onboarding inventory, add an `onboard.exclude` list to `tenet.yaml`:

~~~yaml
onboard:
  exclude:
    - "archive/**"
    - "vendor/**"
~~~

## Start a new project

Run these commands inside an empty project folder. If you already created the Git repository, continue with `tenet init`.

~~~sh
git init -b main
tenet init
git add -A
git commit -m "Set up Tenet"
~~~

During init, answer what the project is for and choose a project kind. Tenet creates a draft in `tenet/intent.md` using the purpose you provide, and leaves undecided sections for you and your agent to fill in. Make the first commit before running onboarding. If you want GitHub Actions for this project, create the GitHub repository and set its remote before running init.

## Draft and review

On GitHub, do this work on a branch so you can open a setup pull request. You can also do it locally and review the files in your working tree.

1. Ask your coding agent to run `tenet onboard`, open `.tenet/onboard/assignment.json` and follow the installed `tenet-draft-specs` skill. Tell it to ask you about unclear intent and cite the sources it uses. Your agent or its provider may receive project content.
2. Read the drafts and commit the setup and draft files. Run `tenet onboard --card` to check that citations resolve and print the onboarding summary. Commit the files it lists. If you have opened a setup pull request, rerun with `--pr <number>` and paste the card into its description.
3. Run `tenet bless` in your terminal. Review the vision first, then bless the requirements in the PRD or the Requirements section of `tenet/intent.md`. Link each vision item to a requirement or include it in a section called `Not yet in scope` and bless that section. Review design, experience and plan after the requirements. Open conflicts and questions block only the sections they apply to. Answer a question, mark it as not a blocker, or skip its section and come back later. Run `tenet check` and `tenet board` to see structural issues and what still needs review. Board history and fetch options are available in 0.2.0 and later releases. Use `tenet level <target>` and `tenet rules` after the approved policy decision required for stricter rule modes. Commit the blessing changes. On GitHub, push your changes and merge the setup pull request after review.

For the setup pull request, keep the acceptance block independent of any implementation:

~~~markdown
## Acceptance
Implements: none
- [ ] Setup checks run
- [ ] No tagged tests are expected yet
~~~

For a small repository the assignment can select `tenet/intent.md`. For a larger repository it can select separate documents. Follow the paths in the assignment.

## Use Tenet on the next change

Ask your agent to run `tenet context` with the paths or requirement IDs involved. A compatible agent can get the same context through the local MCP server. The default MCP entries generated by init may use npx to launch Tenet. Configure your host to launch an installed `tenet mcp` if registry access is unavailable. If you use Claude Code, `tenet build --target claude-code` also installs the Tenet agents and a guard for protected files ([details](claude-code.md)).

On GitHub, merge setup before opening the next pull request. Tenet skips its own checks on the setup pull request and on the first push after you merge it, because the code they compare with has no Tenet setup yet; the first results come with the next pull request. If the first push that creates the default branch already contains the setup, its check stops with "Invalid target revision", because there is no earlier commit to compare with; the next push or pull request is checked as usual. Ask your agent to include acceptance items and tag the tests that show them. Review the proof card when the configured workflows complete. Check which commit was tested, which requirements it touches, what evidence was missing and whether an advise or enforce rule mode would block or blocked the change. Use `tenet board` for work, decisions, reviews, runs, friction and specification debt. Repository branch protection remains under your control.

## Maintain the setup

Use `tenet doctor` to diagnose tools, the lock and workflows. After installing a new package version, run `tenet upgrade` from your repository and review the changes. Use `tenet remove` to remove managed setup and generated working state while keeping your specifications and records.
