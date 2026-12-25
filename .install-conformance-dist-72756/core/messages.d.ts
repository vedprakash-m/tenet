export type DiagnosticText = {
    message: string;
    fix: string;
};
export type MessageVars = Readonly<Record<string, string | number>>;
export declare const messageTemplates: {
    readonly "TN-USAGE-WORK": {
        readonly message: "No work selected or the work request is invalid: {detail}.";
        readonly fix: "Pass `--work <alias>`, or switch to the work's `tenet/<alias>-<slug>` branch.";
    };
    readonly "TN-WORK-EXISTS": {
        readonly message: "Branch {branch} exists but holds no creation intent or packet for {alias}.";
        readonly fix: "Choose another title, or remove the stray branch.";
    };
    readonly "TN-WORK-EDGE": {
        readonly message: "{from} → {to} is not a legal local move for {work}: {reason}.";
        readonly fix: "{action}.";
    };
    readonly "TN-WORK-STALE": {
        readonly message: "{what} changed since {when}: expected {expected}, found {actual}.";
        readonly fix: "Re-run `tenet assign` (or the named step) on the current state.";
    };
    readonly "TN-WORK-ATTEMPT": {
        readonly message: "Result is for attempt {actual} of {station}/{step}; the newest is {expected}.";
        readonly fix: "Discard this result; the newer attempt owns the step.";
    };
    readonly "TN-WORK-PIN": {
        readonly message: "Independent test pin for {work}: {reason}.";
        readonly fix: "Have the test writer pin again before build, or escalate.";
    };
    readonly "TN-WORK-AUTHORITY": {
        readonly message: "{actor} cannot {action} here: {reason}.";
        readonly fix: "Ask {who} to post {reply}.";
    };
    readonly "TN-WORK-DUPLICATE": {
        readonly message: "Already recorded as {event}; nothing new was written.";
        readonly fix: "None needed.";
    };
    readonly "TN-WORK-LEASE": {
        readonly message: "{owner} holds a lease on {paths} until {expires}.";
        readonly fix: "Coordinate with {owner}, or wait for the lease to end.";
    };
    readonly "TN-DEC-ACTOR": {
        readonly message: "Forge actor {actor} is not eligible to answer this request.";
        readonly fix: "Have an authorized owner from allowed_actors submit the decision.";
    };
    readonly "TN-DEC-AMBIGUOUS": {
        readonly message: "Unqualified reply matches {count} open decision requests.";
        readonly fix: "Specify @<evaluation_id> or target choice on the reply.";
    };
    readonly "TN-DEC-CONFLICT": {
        readonly message: "Competing decision choices ({choices}) leave request {id} unresolved.";
        readonly fix: "Record an authorized resolve decision or issue a fresh request.";
    };
    readonly "TN-DEC-EXPIRED": {
        readonly message: "Decision reply arrived after request {id} expired at {expires_at}.";
        readonly fix: "Open a fresh decision request before replying.";
    };
    readonly "TN-DEC-KEY-REVOKED": {
        readonly message: "Signing key for actor {actor} was revoked at {revoked}.";
        readonly fix: "Sign with an active registered owner key.";
    };
    readonly "TN-DEC-SELF-VERIFY": {
        readonly message: "Actor {actor} cannot approve their own pull request at level {level}.";
        readonly fix: "Have another owner or reviewer submit the decision.";
    };
    readonly "TN-DEC-STALE": {
        readonly message: "Reply targets evaluation {actual}, but current evaluation is {expected}.";
        readonly fix: "Review the latest card and reply against {expected}.";
    };
    readonly "TN-ACC-DUP-ID": {
        readonly message: "Duplicate acceptance item ID {id}.";
        readonly fix: "Renumber or remove the repeated {id} item.";
    };
    readonly "TN-ACC-MISSING-ID": {
        readonly message: "Acceptance item needs an ID.";
        readonly fix: "Prefix the item with [AB-<n>].";
    };
    readonly "TN-ACC-UNPASSED": {
        readonly message: "Acceptance items not passing: {ids}.";
        readonly fix: "Add passing tests tagged with [AB-n] or fix failing tests for {ids}.";
    };
    readonly "TN-BACKTEST-INCOMPLETE": {
        readonly message: "Backtest cohort has incomplete coverage ({coverage} / {cohort_size} PRs).";
        readonly fix: "Complete missing PR records before claiming the 100-PR backtest threshold.";
    };
    readonly "TN-BLESS-INFERRED": {
        readonly message: "Section {slug} still contains inferred statements ({ids}).";
        readonly fix: "Edit or adopt {ids}, then run `tenet bless`.";
    };
    readonly "TN-BLESS-NO-TTY": {
        readonly message: "Interactive terminal required to bless specifications.";
        readonly fix: "Run `tenet bless` in an interactive terminal session.";
    };
    readonly "TN-GATE-SELF-WAIVE": {
        readonly message: "Actor {actor} cannot waive claim {claim} broken by their own change.";
        readonly fix: "Have another authorized decision-maker waive {claim} or satisfy the check.";
    };
    readonly "TN-HEALTH-BASELINE": {
        readonly message: "Committed health baseline entry {key} is missing or incompatible.";
        readonly fix: "Record the initial entry in .tenet/health-baseline.json via a change-policy commit.";
    };
    readonly "TN-HEALTH-CONFIG-CHANGED": {
        readonly message: "Health report for {check} drifted from pinned tool or scope configuration ({detail}).";
        readonly fix: "Update <base> tenet.yaml checks.{check} or restore the pinned analyzer configuration.";
    };
    readonly "TN-HEALTH-INCOMPATIBLE": {
        readonly message: "Indicator {indicator} received conflicting or multiple health reports for {check}.";
        readonly fix: "Bind one authoritative single report per checks.<name> run.";
    };
    readonly "TN-HEALTH-PROVENANCE": {
        readonly message: "Health report for {indicator} lacks required metadata or mismatches target architecture modules ({detail}).";
        readonly fix: "Emit valid tenet-health-json/sarif provenance matching health.architecture.modules, or run as advisory.";
    };
    readonly "TN-HEALTH-REGRESSED": {
        readonly message: "Health indicator {indicator} regressed beyond tolerance ({detail}).";
        readonly fix: "Reduce the regression within tolerance/max_new or record a forge-verified accept-health-regression waiver.";
    };
    readonly "TN-REMOVE-NO-TTY": {
        readonly message: "`tenet remove` needs an interactive terminal to confirm its plan.";
        readonly fix: "Run it in a terminal, or pass `--yes` to accept the plan.";
    };
    readonly "TN-INIT-NO-TTY": {
        readonly message: "`tenet init` needs an interactive terminal to confirm its plan.";
        readonly fix: "Run it in a terminal, or pass `--yes` to accept the plan.";
    };
    readonly "TN-BLESS-OPEN-CONFLICT": {
        readonly message: "Section {slug} has unresolved conflicts or open questions ({ids}).";
        readonly fix: "Resolve {ids} in Conflicts or Open questions, then run `tenet bless`.";
    };
    readonly "TN-BUDGET": {
        readonly message: "File {path} is over its token budget ({tokens} > {limit} tokens).";
        readonly fix: "Trim {path} or run `tenet split` to extract a section into a part.";
    };
    readonly "TN-BUDGET-WARN": {
        readonly message: "File {path} is at or over 90% of its token budget ({tokens} / {limit} tokens).";
        readonly fix: "Trim {path} or run `tenet split` to extract a section into a part.";
    };
    readonly "TN-CITE-FILE": {
        readonly message: "Cited file {path} was not found.";
        readonly fix: "Update the citation path or restore {path}.";
    };
    readonly "TN-CITE-HEADING": {
        readonly message: "Cited heading #{slug} was not found in {path}.";
        readonly fix: "Update the doc: citation to an existing heading slug in {path}.";
    };
    readonly "TN-CITE-RANGE": {
        readonly message: "Citation {cite} has an invalid line range or format.";
        readonly fix: "Fix {cite} to use a valid path:line or path:start-end within file length.";
    };
    readonly "TN-CITE-TEST": {
        readonly message: "Cited test {name} was not found in {file}.";
        readonly fix: "Update the test: citation to match a declared test in {file}.";
    };
    readonly "TN-ENV-GIT": {
        readonly message: "Git {found} is below required version 2.40.";
        readonly fix: "Install Git 2.40 or newer and retry.";
    };
    readonly "TN-ENV-GIT-FAILED": {
        readonly message: "Git command `{command}` failed: {detail}.";
        readonly fix: "Check repository state, permissions, and Git configuration, then retry.";
    };
    readonly "TN-ENV-LINE-ENDINGS": {
        readonly message: "File {path} has line endings that conflict with Git's `.gitattributes` or `core.safecrlf` settings.";
        readonly fix: "Normalize line endings in {path} to match `.gitattributes`, or run `tenet upgrade` and retry.";
    };
    readonly "TN-ENV-NO-COMMIT": {
        readonly message: "Repository has no commits yet.";
        readonly fix: "Make a first commit, then run `tenet onboard`.";
    };
    readonly "TN-ENV-NODE": {
        readonly message: "Node.js {found} is below required version 22.";
        readonly fix: "Install Node.js 22 LTS or newer and retry.";
    };
    readonly "TN-ENV-NOT-GIT": {
        readonly message: "Directory {path} is not a Git repository.";
        readonly fix: "Run `git init` or run from inside a Git repository.";
    };
    readonly "TN-ENV-REGISTRY": {
        readonly message: "Could not reach the npm registry to verify {package}@{version}: {cause}.";
        readonly fix: "Check your network or proxy, or run `tenet {command} --offline` to record local package integrity.";
    };
    readonly "TN-ENV-OFFLINE": {
        readonly message: "Command `tenet {command}` requires network access, which is disabled by `--offline`.";
        readonly fix: "Re-run `tenet {command}` without `--offline`.";
    };
    readonly "TN-EV-DUP": {
        readonly message: "Duplicate event ID {id} has conflicting content.";
        readonly fix: "Keep one canonical event for {id} and remove the conflicting entry.";
    };
    readonly "TN-EV-CYCLE": {
        readonly message: "Event {id} participates in a cycle or self-link.";
        readonly fix: "Remove the cyclic predecessor edge on {id} before reducing.";
    };
    readonly "TN-EV-RESOLVE": {
        readonly message: "Resolution {id} omits one or more active conflict heads.";
        readonly fix: "Record a `resolve` event whose `prev` includes every active conflict head.";
    };
    readonly "TN-EV-ORPHAN": {
        readonly message: "Event {id} references unknown predecessor {prev}.";
        readonly fix: "Include or fetch event {prev} before reducing work item events.";
    };
    readonly "TN-GATE-*": {
        readonly message: "Gate blocked or held by rule {rule}: {reason}.";
        readonly fix: "Resolve {reason} and re-run the gate check.";
    };
    readonly "TN-GATE-APPROVE-NOT-EVIDENCE": {
        readonly message: "Approval cannot satisfy evidence claim {claim}.";
        readonly fix: "Supply required verification evidence for {claim} or request a time-boxed waiver via `tenet decide`.";
    };
    readonly "TN-GATE-CLAIM": {
        readonly message: "Claim {claim} is {state}.";
        readonly fix: "Satisfy {claim}, wait for CI verification, or request a waiver via `tenet decide`.";
    };
    readonly "TN-GATE-CONFLICT": {
        readonly message: "Work item has unresolved event conflicts ({ids}).";
        readonly fix: "Run `tenet resolve` on {ids} before advancing.";
    };
    readonly "TN-GATE-FROZEN": {
        readonly message: "Work item is frozen.";
        readonly fix: "Wait for the Owner to unfreeze the work item before advancing.";
    };
    readonly "TN-GATE-REVIEW": {
        readonly message: "Review is incomplete or requires adjudication ({reason}).";
        readonly fix: "Resolve review findings or record a decision via `tenet decide`.";
    };
    readonly "TN-GATE-STOP": {
        readonly message: "Stop threshold reached: {reason}.";
        readonly fix: "Write an escalation report and run `tenet escalate`.";
    };
    readonly "TN-GATE-TRUST": {
        readonly message: "Protected trust-surface claim {claim} is not satisfied.";
        readonly fix: "Open a change-policy decision request via `tenet decide`.";
    };
    readonly "TN-GATE-UNKNOWN": {
        readonly message: "Policy applicability is unknown because {missing} is missing.";
        readonly fix: "Define {missing} in tenet.yaml or CODEOWNERS and re-run.";
    };
    readonly "TN-INIT-EXISTS": {
        readonly message: "File {path} already exists with different content.";
        readonly fix: "Review {path} or rerun `tenet init --force` to overwrite managed blocks.";
    };
    readonly "TN-INTERNAL": {
        readonly message: "Internal failure: {detail}.";
        readonly fix: "Report this defect with the command and error details.";
    };
    readonly "TN-KIT-EDITED": {
        readonly message: "Vendored kit digest differs from tenet.lock ({actual} != {expected}).";
        readonly fix: "Restore .tenet/kit or run `tenet upgrade` to update tenet.lock.";
    };
    readonly "TN-KIT-INVALID": {
        readonly message: "Kit at {path} is invalid: {detail}.";
        readonly fix: "Restore {path} to regular kit files or run `tenet upgrade`.";
    };
    readonly "TN-KIT-MISSING": {
        readonly message: "Kit directory {path} was not found.";
        readonly fix: "Reinstall @vedprakash-m/tenet or fix kit_path in tenet.yaml.";
    };
    readonly "TN-LOCK-INVALID": {
        readonly message: "Lock file tenet.lock is invalid: {detail}.";
        readonly fix: "Fix tenet.lock or run `tenet init` to regenerate it.";
    };
    readonly "TN-LOCK-MISMATCH": {
        readonly message: "Installed package {installed} differs from tenet.lock ({locked}).";
        readonly fix: "Run `tenet upgrade` or reinstall @vedprakash-m/tenet@{locked}.";
    };
    readonly "TN-LOCK-MISSING": {
        readonly message: "Lock file tenet.lock was not found.";
        readonly fix: "Run `tenet init` to create and pin tenet.lock.";
    };
    readonly "TN-PATH-ESCAPE": {
        readonly message: "Path {path} resolves outside the repository root.";
        readonly fix: "Use a relative path inside the repository without symlink escapes.";
    };
    readonly "TN-POLICY-ALPHA0-CAP": {
        readonly message: "The {rule} rule is capped at advise in alpha.0.";
        readonly fix: "The configured mode will take effect when rule modes are available.";
    };
    readonly "TN-POLICY-BRANCH": {
        readonly message: "Branch modifies protected policy file tenet.yaml.";
        readonly fix: "Revert tenet.yaml on this branch or move policy changes to a separate change.";
    };
    readonly "TN-POLICY-INCOMPATIBLE": {
        readonly message: "Claim requirements for {claim} have no compatible intersection.";
        readonly fix: "Align conflicting claim methods or pass rules across policy layers.";
    };
    readonly "TN-POLICY-LEVEL-UNAVAILABLE": {
        readonly message: "Policy level {level} is not yet available; running as observe.";
        readonly fix: "Set an available level in tenet.yaml or wait for support for {level}.";
    };
    readonly "TN-POLICY-LOOSEN": {
        readonly message: "Policy layer {layer} attempts to loosen {name}.";
        readonly fix: "Remove the loosening override from {layer} so later layers only tighten.";
    };
    readonly "TN-POLICY-MISSING": {
        readonly message: "Policy file tenet.yaml was not found.";
        readonly fix: "Run `tenet init` to create tenet.yaml.";
    };
    readonly "TN-POLICY-RULE": {
        readonly message: "Unknown policy rule or setting {name} in tenet.yaml.";
        readonly fix: "Remove or fix {name} in tenet.yaml against the active pack.";
    };
    readonly "TN-POLICY-RULE-DECISION": {
        readonly message: "Promoting rule {rule} to {mode} requires an approved change-policy decision.";
        readonly fix: "Record an approved `change-policy` decision first, then re-run `tenet rules`.";
    };
    readonly "TN-POLICY-SCHEMA": {
        readonly message: "tenet.yaml does not match the alpha.0 schema: {detail}.";
        readonly fix: "Fix tenet.yaml or remove fields that are not available in alpha.0.";
    };
    readonly "TN-PROTECTED": {
        readonly message: "Change modifies protected path {path}.";
        readonly fix: "Revert edits to {path} or open a change-policy decision request via `tenet decide`.";
    };
    readonly "TN-RECORD-BUNDLE": {
        readonly message: "Recorded CI bundle {run_id} failed verification: {reason}.";
        readonly fix: "Re-run the CI verification workflow and check bundle integrity.";
    };
    readonly "TN-RECORD-NOT-KEPT": {
        readonly message: "Records publication was not retained after its compare-and-swap retries.";
        readonly fix: "Inspect the recorder log and rerun the workflow.";
    };
    readonly "TN-RECORD-STALE-DELIVERY": {
        readonly message: "Workflow run {run_id} tested {head}, but every listed pull request now has a different head.";
        readonly fix: "Wait for verification of the current pull request heads.";
    };
    readonly "TN-RECORD-TIP": {
        readonly message: "Records ref tip drifted from {expected} to {actual} during board read.";
        readonly fix: "Re-run `tenet board --fetch` to read a consistent snapshot.";
    };
    readonly "TN-SEALED-DIRTY": {
        readonly message: "Sealed test job modified tracked files before completing check {check}.";
        readonly fix: "Remove working-tree writes during CI checks and re-run.";
    };
    readonly "TN-REPORT-MALFORMED": {
        readonly message: "Test report {path} is not valid {kind} input.";
        readonly fix: "Fix the {kind} report format, XML entity rules, or size/case limits for {path}.";
    };
    readonly "TN-REPORT-MISSING": {
        readonly message: "Test report {path} was not found.";
        readonly fix: "Run tests to generate {path}, or provide an existing report path.";
    };
    readonly "TN-ONBOARD-REQUIRED": {
        readonly message: "The configured specifications have not been drafted.";
        readonly fix: "Run `tenet onboard` to draft the configured specifications.";
    };
    readonly "TN-SCHEMA": {
        readonly message: "File {path} failed {schema} schema validation at {pointer}.";
        readonly fix: "Update {path} at {pointer} to match the {schema} schema.";
    };
    readonly "TN-SPEC-BLESSED-COPY": {
        readonly message: "Blessed copy for section {slug} is missing or changed on disk.";
        readonly fix: "Run `tenet bless` to restore or re-bless section {slug}.";
    };
    readonly "TN-SPEC-DUP-ID": {
        readonly message: "Duplicate specification ID {id}.";
        readonly fix: "Run `tenet fix` to assign a new ID, or remove the duplicate {id}.";
    };
    readonly "TN-SPEC-DUP-SECTION": {
        readonly message: "Duplicate section slug {slug}.";
        readonly fix: "Rename or merge the repeated {slug} heading.";
    };
    readonly "TN-SPEC-MISSING-ID": {
        readonly message: "Specification line needs an ID.";
        readonly fix: "Run `tenet fix` or prefix the line with an unused ID.";
    };
    readonly "TN-SPEC-NO-FRONT": {
        readonly message: "Specification file has no YAML front matter.";
        readonly fix: "Run `tenet fix` to add the front matter.";
    };
    readonly "TN-SPEC-INFERRED": {
        readonly message: "{n} inferred statement(s) need review before blessing: {ids}.";
        readonly fix: "Review {ids}, then change their origin or keep them labelled inferred.";
    };
    readonly "TN-SPEC-REQ-META": {
        readonly message: "Requirement metadata has an invalid token `{token}`: check closing braces, allowed keys, and origin.";
        readonly fix: "Fix `{token}` in the `{…}` metadata block with allowed keys and valid origin.";
    };
    readonly "TN-SPEC-VISION-WAITS-FOR-PRD": {
        readonly message: "{count} vision {items} for a blessed requirement; bless the PRD next";
        readonly fix: "Run `tenet bless --doc prd` for separate files or `tenet bless --section requirements` for one file.";
    };
    readonly "TN-SPEC-UNCOVERED-VISION": {
        readonly message: "Blessed vision item {id} is not served by a blessed requirement or listed under ## Not yet in scope.";
        readonly fix: "Add serves: {id} to a blessed requirement or list {id} under a blessed ## Not yet in scope section.";
    };
    readonly "TN-SUBJ-DIRTY": {
        readonly message: "Working tree has uncommitted changes.";
        readonly fix: "Commit or stash local changes before running `tenet {command}`.";
    };
    readonly "TN-USAGE-*": {
        readonly message: "Invalid usage for `tenet {command}`: {detail}.";
        readonly fix: "Run `tenet {command} --help` for valid arguments and flags.";
    };
    readonly "TN-USAGE-BUDGET": {
        readonly message: "Context token budget {budget} must be a positive integer.";
        readonly fix: "Pass a positive integer to `--budget-tokens` or `budget_tokens`.";
    };
    readonly "TN-USAGE-REF": {
        readonly message: "The git ref is invalid.";
        readonly fix: "Pass a repository ref.";
    };
    readonly "TN-WAIVER-EXPIRED": {
        readonly message: "Waiver {id} expired at {expiry}.";
        readonly fix: "Fix the underlying regression or obtain a fresh forge-verified waiver.";
    };
    readonly "TN-WEAK-*": {
        readonly message: "Possible test weakening ({finding}) in {file}: {names}.";
        readonly fix: "Restore removed tests or remove skip markers in {file}, or ask for a waiver.";
    };
};
export declare function messageTemplate(code: string): Readonly<DiagnosticText> | undefined;
export declare function message(code: string, vars?: MessageVars): DiagnosticText;
export declare const onboardText: {
    readonly description: "Inspect your project and prepare a specification drafting assignment.";
    readonly read: "Will read: code, configuration, tests, docs, CI, owners";
    readonly skip: "Will skip: .env*, credentials, archive folders, vendored, generated, excluded, binary, and oversized files";
    readonly drafting: "Drafting sends project content to your agent and its model provider.";
    readonly readCounts: (revision: string, read: number, skipped: number) => string;
    readonly firstFindings: (findings: string) => string;
    readonly assignment: "Drafting assignment: .tenet/onboard/assignment.json";
    readonly layoutOverride: (layout: string, override: string, alternate: string) => string;
    readonly layout: (layout: string, reason: string, alternate: string) => string;
    readonly layoutReasonSourceLines: "source lines reached 20,000";
    readonly layoutReasonAreas: "owner areas reached 4";
    readonly layoutReasonDocumentation: "documentation reached 12,000 estimated tokens";
    readonly layoutReasonBelowThresholds: "source lines, owner areas and documentation are below the separate thresholds";
    readonly units: "Units:";
    readonly unit: (id: string, paths: string[]) => string;
    readonly deadPath: (file: string, target: string) => string;
    readonly skippedTests: (count: number, file: string) => string;
    readonly ownersUnmatched: (pattern: string) => string;
    readonly noTestReport: "No machine-readable test report configured";
    readonly invalidLayout: "choose one-file or separate for --layout";
    readonly unexpectedPositionals: "unexpected positional arguments";
};
