export const messageTemplates = {
    "TN-USAGE-WORK": {
        message: "No work selected or the work request is invalid: {detail}.",
        fix: "Pass `--work <alias>`, or switch to the work's `tenet/<alias>-<slug>` branch.",
    },
    "TN-WORK-EXISTS": {
        message: "Branch {branch} exists but holds no creation intent or packet for {alias}.",
        fix: "Choose another title, or remove the stray branch.",
    },
    "TN-WORK-EDGE": {
        message: "{from} → {to} is not a legal local move for {work}: {reason}.",
        fix: "{action}.",
    },
    "TN-WORK-STALE": {
        message: "{what} changed since {when}: expected {expected}, found {actual}.",
        fix: "Re-run `tenet assign` (or the named step) on the current state.",
    },
    "TN-WORK-ATTEMPT": {
        message: "Result is for attempt {actual} of {station}/{step}; the newest is {expected}.",
        fix: "Discard this result; the newer attempt owns the step.",
    },
    "TN-WORK-PIN": {
        message: "Independent test pin for {work}: {reason}.",
        fix: "Have the test writer pin again before build, or escalate.",
    },
    "TN-WORK-AUTHORITY": {
        message: "{actor} cannot {action} here: {reason}.",
        fix: "Ask {who} to post {reply}.",
    },
    "TN-WORK-DUPLICATE": {
        message: "Already recorded as {event}; nothing new was written.",
        fix: "None needed.",
    },
    "TN-WORK-LEASE": {
        message: "{owner} holds a lease on {paths} until {expires}.",
        fix: "Coordinate with {owner}, or wait for the lease to end.",
    },
    "TN-DEC-ACTOR": { message: "Forge actor {actor} is not eligible to answer this request.", fix: "Have an authorized owner from allowed_actors submit the decision." },
    "TN-DEC-AMBIGUOUS": { message: "Unqualified reply matches {count} open decision requests.", fix: "Specify @<evaluation_id> or target choice on the reply." },
    "TN-DEC-CONFLICT": { message: "Competing decision choices ({choices}) leave request {id} unresolved.", fix: "Record an authorized resolve decision or issue a fresh request." },
    "TN-DEC-EXPIRED": { message: "Decision reply arrived after request {id} expired at {expires_at}.", fix: "Open a fresh decision request before replying." },
    "TN-DEC-KEY-REVOKED": { message: "Signing key for actor {actor} was revoked at {revoked}.", fix: "Sign with an active registered owner key." },
    "TN-DEC-SELF-VERIFY": { message: "Actor {actor} cannot approve their own pull request at level {level}.", fix: "Have another owner or reviewer submit the decision." },
    "TN-DEC-STALE": { message: "Reply targets evaluation {actual}, but current evaluation is {expected}.", fix: "Review the latest card and reply against {expected}." },
    "TN-ACC-DUP-ID": {
        "message": "Duplicate acceptance item ID {id}.",
        "fix": "Renumber or remove the repeated {id} item."
    },
    "TN-ACC-MISSING-ID": {
        "message": "Acceptance item needs an ID.",
        "fix": "Prefix the item with [AB-<n>]."
    },
    "TN-ACC-UNPASSED": {
        "message": "Acceptance items not passing: {ids}.",
        "fix": "Add passing tests tagged with [AB-n] or fix failing tests for {ids}."
    },
    "TN-BACKTEST-INCOMPLETE": {
        "message": "Backtest cohort has incomplete coverage ({coverage} / {cohort_size} PRs).",
        "fix": "Complete missing PR records before claiming the 100-PR backtest threshold."
    },
    "TN-BLESS-INFERRED": {
        "message": "Section {slug} still contains inferred statements ({ids}).",
        "fix": "Edit or adopt {ids}, then run `tenet bless`."
    },
    "TN-BLESS-NO-TTY": {
        "message": "Interactive terminal required to bless specifications.",
        "fix": "Run `tenet bless` in an interactive terminal session."
    },
    "TN-GATE-SELF-WAIVE": {
        "message": "Actor {actor} cannot waive claim {claim} broken by their own change.",
        "fix": "Have another authorized decision-maker waive {claim} or satisfy the check."
    },
    "TN-HEALTH-BASELINE": {
        "message": "Committed health baseline entry {key} is missing or incompatible.",
        "fix": "Record the initial entry in .tenet/health-baseline.json via a change-policy commit."
    },
    "TN-HEALTH-CONFIG-CHANGED": {
        "message": "Health report for {check} drifted from pinned tool or scope configuration ({detail}).",
        "fix": "Update <base> tenet.yaml checks.{check} or restore the pinned analyzer configuration."
    },
    "TN-HEALTH-INCOMPATIBLE": {
        "message": "Indicator {indicator} received conflicting or multiple health reports for {check}.",
        "fix": "Bind one authoritative single report per checks.<name> run."
    },
    "TN-HEALTH-PROVENANCE": {
        "message": "Health report for {indicator} lacks required metadata or mismatches target architecture modules ({detail}).",
        "fix": "Emit valid tenet-health-json/sarif provenance matching health.architecture.modules, or run as advisory."
    },
    "TN-HEALTH-REGRESSED": {
        "message": "Health indicator {indicator} regressed beyond tolerance ({detail}).",
        "fix": "Reduce the regression within tolerance/max_new or record a forge-verified accept-health-regression waiver."
    },
    "TN-REMOVE-NO-TTY": {
        message: "`tenet remove` needs an interactive terminal to confirm its plan.",
        fix: "Run it in a terminal, or pass `--yes` to accept the plan.",
    },
    "TN-INIT-NO-TTY": {
        "message": "`tenet init` needs an interactive terminal to confirm its plan.",
        "fix": "Run it in a terminal, or pass `--yes` to accept the plan."
    },
    "TN-BLESS-OPEN-CONFLICT": {
        "message": "Section {slug} has unresolved conflicts or open questions ({ids}).",
        "fix": "Resolve {ids} in Conflicts or Open questions, then run `tenet bless`."
    },
    "TN-BUDGET": {
        "message": "File {path} is over its token budget ({tokens} > {limit} tokens).",
        "fix": "Trim {path} or run `tenet split` to extract a section into a part."
    },
    "TN-BUDGET-WARN": {
        "message": "File {path} is at or over 90% of its token budget ({tokens} / {limit} tokens).",
        "fix": "Trim {path} or run `tenet split` to extract a section into a part."
    },
    "TN-CITE-FILE": {
        "message": "Cited file {path} was not found.",
        "fix": "Update the citation path or restore {path}."
    },
    "TN-CITE-HEADING": {
        "message": "Cited heading #{slug} was not found in {path}.",
        "fix": "Update the doc: citation to an existing heading slug in {path}."
    },
    "TN-CITE-RANGE": {
        "message": "Citation {cite} has an invalid line range or format.",
        "fix": "Fix {cite} to use a valid path:line or path:start-end within file length."
    },
    "TN-CITE-TEST": {
        "message": "Cited test {name} was not found in {file}.",
        "fix": "Update the test: citation to match a declared test in {file}."
    },
    "TN-ENV-GIT": {
        "message": "Git {found} is below required version 2.40.",
        "fix": "Install Git 2.40 or newer and retry."
    },
    "TN-ENV-GIT-FAILED": {
        "message": "Git command `{command}` failed: {detail}.",
        "fix": "Check repository state, permissions, and Git configuration, then retry."
    },
    "TN-ENV-LINE-ENDINGS": {
        "message": "File {path} has line endings that conflict with Git's `.gitattributes` or `core.safecrlf` settings.",
        "fix": "Normalize line endings in {path} to match `.gitattributes`, or run `tenet upgrade` and retry."
    },
    "TN-ENV-NO-COMMIT": {
        "message": "Repository has no commits yet.",
        "fix": "Make a first commit, then run `tenet onboard`."
    },
    "TN-ENV-NODE": {
        "message": "Node.js {found} is below required version 22.",
        "fix": "Install Node.js 22 LTS or newer and retry."
    },
    "TN-ENV-NOT-GIT": {
        "message": "Directory {path} is not a Git repository.",
        "fix": "Run `git init` or run from inside a Git repository."
    },
    "TN-ENV-REGISTRY": {
        "message": "Could not reach the npm registry to verify {package}@{version}: {cause}.",
        "fix": "Check your network or proxy, or run `tenet {command} --offline` to record local package integrity."
    },
    "TN-ENV-OFFLINE": {
        "message": "Command `tenet {command}` requires network access, which is disabled by `--offline`.",
        "fix": "Re-run `tenet {command}` without `--offline`."
    },
    "TN-EV-DUP": {
        "message": "Duplicate event ID {id} has conflicting content.",
        "fix": "Keep one canonical event for {id} and remove the conflicting entry."
    },
    "TN-EV-CYCLE": {
        "message": "Event {id} participates in a cycle or self-link.",
        "fix": "Remove the cyclic predecessor edge on {id} before reducing."
    },
    "TN-EV-RESOLVE": {
        "message": "Resolution {id} omits one or more active conflict heads.",
        "fix": "Record a `resolve` event whose `prev` includes every active conflict head."
    },
    "TN-EV-ORPHAN": {
        "message": "Event {id} references unknown predecessor {prev}.",
        "fix": "Include or fetch event {prev} before reducing work item events."
    },
    "TN-GATE-*": {
        "message": "Gate blocked or held by rule {rule}: {reason}.",
        "fix": "Resolve {reason} and re-run the gate check."
    },
    "TN-GATE-APPROVE-NOT-EVIDENCE": {
        "message": "Approval cannot satisfy evidence claim {claim}.",
        "fix": "Supply required verification evidence for {claim} or request a time-boxed waiver via `tenet decide`."
    },
    "TN-GATE-CLAIM": {
        "message": "Claim {claim} is {state}.",
        "fix": "Satisfy {claim}, wait for CI verification, or request a waiver via `tenet decide`."
    },
    "TN-GATE-CONFLICT": {
        "message": "Work item has unresolved event conflicts ({ids}).",
        "fix": "Run `tenet resolve` on {ids} before advancing."
    },
    "TN-GATE-FROZEN": {
        "message": "Work item is frozen.",
        "fix": "Wait for the Owner to unfreeze the work item before advancing."
    },
    "TN-GATE-REVIEW": {
        "message": "Review is incomplete or requires adjudication ({reason}).",
        "fix": "Resolve review findings or record a decision via `tenet decide`."
    },
    "TN-GATE-STOP": {
        "message": "Stop threshold reached: {reason}.",
        "fix": "Write an escalation report and run `tenet escalate`."
    },
    "TN-GATE-TRUST": {
        "message": "Protected trust-surface claim {claim} is not satisfied.",
        "fix": "Open a change-policy decision request via `tenet decide`."
    },
    "TN-GATE-UNKNOWN": {
        "message": "Policy applicability is unknown because {missing} is missing.",
        "fix": "Define {missing} in tenet.yaml or CODEOWNERS and re-run."
    },
    "TN-INIT-EXISTS": {
        "message": "File {path} already exists with different content.",
        "fix": "Review {path} or rerun `tenet init --force` to overwrite managed blocks."
    },
    "TN-INTERNAL": {
        "message": "Internal failure: {detail}.",
        "fix": "Report this defect with the command and error details."
    },
    "TN-KIT-EDITED": {
        "message": "Vendored kit digest differs from tenet.lock ({actual} != {expected}).",
        "fix": "Restore .tenet/kit or run `tenet upgrade` to update tenet.lock."
    },
    "TN-KIT-INVALID": {
        "message": "Kit at {path} is invalid: {detail}.",
        "fix": "Restore {path} to regular kit files or run `tenet upgrade`."
    },
    "TN-KIT-MISSING": {
        "message": "Kit directory {path} was not found.",
        "fix": "Reinstall @vedprakash-m/tenet or fix kit_path in tenet.yaml."
    },
    "TN-LOCK-INVALID": {
        "message": "Lock file tenet.lock is invalid: {detail}.",
        "fix": "Fix tenet.lock or run `tenet init` to regenerate it."
    },
    "TN-LOCK-MISMATCH": {
        "message": "Installed package {installed} differs from tenet.lock ({locked}).",
        "fix": "Run `tenet upgrade` or reinstall @vedprakash-m/tenet@{locked}."
    },
    "TN-LOCK-MISSING": {
        "message": "Lock file tenet.lock was not found.",
        "fix": "Run `tenet init` to create and pin tenet.lock."
    },
    "TN-PATH-ESCAPE": {
        "message": "Path {path} resolves outside the repository root.",
        "fix": "Use a relative path inside the repository without symlink escapes."
    },
    "TN-POLICY-ALPHA0-CAP": {
        "message": "The {rule} rule is capped at advise in alpha.0.",
        "fix": "The configured mode will take effect when rule modes are available."
    },
    "TN-POLICY-BRANCH": {
        "message": "Branch modifies protected policy file tenet.yaml.",
        "fix": "Revert tenet.yaml on this branch or move policy changes to a separate change."
    },
    "TN-POLICY-INCOMPATIBLE": {
        "message": "Claim requirements for {claim} have no compatible intersection.",
        "fix": "Align conflicting claim methods or pass rules across policy layers."
    },
    "TN-POLICY-LEVEL-UNAVAILABLE": {
        "message": "Policy level {level} is not yet available; running as observe.",
        "fix": "Set an available level in tenet.yaml or wait for support for {level}."
    },
    "TN-POLICY-LOOSEN": {
        "message": "Policy layer {layer} attempts to loosen {name}.",
        "fix": "Remove the loosening override from {layer} so later layers only tighten."
    },
    "TN-POLICY-MISSING": {
        "message": "Policy file tenet.yaml was not found.",
        "fix": "Run `tenet init` to create tenet.yaml."
    },
    "TN-POLICY-RULE": {
        "message": "Unknown policy rule or setting {name} in tenet.yaml.",
        "fix": "Remove or fix {name} in tenet.yaml against the active pack."
    },
    "TN-POLICY-RULE-DECISION": {
        "message": "Promoting rule {rule} to {mode} requires an approved change-policy decision.",
        "fix": "Record an approved `change-policy` decision first, then re-run `tenet rules`."
    },
    "TN-POLICY-SCHEMA": {
        "message": "tenet.yaml does not match the alpha.0 schema: {detail}.",
        "fix": "Fix tenet.yaml or remove fields that are not available in alpha.0."
    },
    "TN-PROTECTED": {
        "message": "Change modifies protected path {path}.",
        "fix": "Revert edits to {path} or open a change-policy decision request via `tenet decide`."
    },
    "TN-RECORD-BUNDLE": {
        "message": "Recorded CI bundle {run_id} failed verification: {reason}.",
        "fix": "Re-run the CI verification workflow and check bundle integrity."
    },
    "TN-RECORD-NOT-KEPT": {
        "message": "Records publication was not retained after its compare-and-swap retries.",
        "fix": "Inspect the recorder log and rerun the workflow."
    },
    "TN-RECORD-STALE-DELIVERY": {
        "message": "Workflow run {run_id} tested {head}, but every listed pull request now has a different head.",
        "fix": "Wait for verification of the current pull request heads."
    },
    "TN-RECORD-TIP": {
        "message": "Records ref tip drifted from {expected} to {actual} during board read.",
        "fix": "Re-run `tenet board --fetch` to read a consistent snapshot."
    },
    "TN-SEALED-DIRTY": {
        "message": "Sealed test job modified tracked files before completing check {check}.",
        "fix": "Remove working-tree writes during CI checks and re-run."
    },
    "TN-REPORT-MALFORMED": {
        "message": "Test report {path} is not valid {kind} input.",
        "fix": "Fix the {kind} report format, XML entity rules, or size/case limits for {path}."
    },
    "TN-REPORT-MISSING": {
        "message": "Test report {path} was not found.",
        "fix": "Run tests to generate {path}, or provide an existing report path."
    },
    "TN-ONBOARD-REQUIRED": {
        "message": "The configured specifications have not been drafted.",
        "fix": "Run `tenet onboard` to draft the configured specifications."
    },
    "TN-SCHEMA": {
        "message": "File {path} failed {schema} schema validation at {pointer}.",
        "fix": "Update {path} at {pointer} to match the {schema} schema."
    },
    "TN-SPEC-BLESSED-COPY": {
        "message": "Blessed copy for section {slug} is missing or changed on disk.",
        "fix": "Run `tenet bless` to restore or re-bless section {slug}."
    },
    "TN-SPEC-DUP-ID": {
        "message": "Duplicate specification ID {id}.",
        "fix": "Run `tenet fix` to assign a new ID, or remove the duplicate {id}."
    },
    "TN-SPEC-DUP-SECTION": {
        "message": "Duplicate section slug {slug}.",
        "fix": "Rename or merge the repeated {slug} heading."
    },
    "TN-SPEC-MISSING-ID": {
        "message": "Specification line needs an ID.",
        "fix": "Run `tenet fix` or prefix the line with an unused ID."
    },
    "TN-SPEC-NO-FRONT": {
        "message": "Specification file has no YAML front matter.",
        "fix": "Run `tenet fix` to add the front matter."
    },
    "TN-SPEC-INFERRED": {
        "message": "{n} inferred statement(s) need review before blessing: {ids}.",
        "fix": "Review {ids}, then change their origin or keep them labelled inferred."
    },
    "TN-SPEC-REQ-META": {
        "message": "Requirement metadata has an invalid token `{token}`: check closing braces, allowed keys, and origin.",
        "fix": "Fix `{token}` in the `{…}` metadata block with allowed keys and valid origin."
    },
    "TN-SPEC-VISION-WAITS-FOR-PRD": {
        "message": "{count} vision {items} for a blessed requirement; bless the PRD next",
        "fix": "Run `tenet bless --doc prd` for separate files or `tenet bless --section requirements` for one file."
    },
    "TN-SPEC-UNCOVERED-VISION": {
        "message": "Blessed vision item {id} is not served by a blessed requirement or listed under ## Not yet in scope.",
        "fix": "Add serves: {id} to a blessed requirement or list {id} under a blessed ## Not yet in scope section."
    },
    "TN-SUBJ-DIRTY": {
        "message": "Working tree has uncommitted changes.",
        "fix": "Commit or stash local changes before running `tenet {command}`."
    },
    "TN-USAGE-*": {
        "message": "Invalid usage for `tenet {command}`: {detail}.",
        "fix": "Run `tenet {command} --help` for valid arguments and flags."
    },
    "TN-USAGE-BUDGET": {
        "message": "Context token budget {budget} must be a positive integer.",
        "fix": "Pass a positive integer to `--budget-tokens` or `budget_tokens`."
    },
    "TN-USAGE-REF": {
        "message": "The git ref is invalid.",
        "fix": "Pass a repository ref."
    },
    "TN-WAIVER-EXPIRED": {
        "message": "Waiver {id} expired at {expiry}.",
        "fix": "Fix the underlying regression or obtain a fresh forge-verified waiver."
    },
    "TN-WEAK-*": {
        "message": "Possible test weakening ({finding}) in {file}: {names}.",
        "fix": "Restore removed tests or remove skip markers in {file}, or ask for a waiver."
    }
};
const wildcardPrefixes = ["TN-GATE-*", "TN-USAGE-*", "TN-WEAK-*"];
// Alpha.1 event templates are specified in messages.md §3.
const eventTemplates = {
    "TN-EV-CROSS-WORK": {
        "message": "Event {id} references predecessor {prev} from another work item.",
        "fix": "Fix predecessor link on {id} to reference an event in the same work item."
    },
    "TN-EV-CYCLE": {
        "message": "Event {id} participates in a cycle or self-link.",
        "fix": "Remove the cyclic predecessor edge on {id} before reducing."
    },
    "TN-EV-NO-CREATE": {
        "message": "Work item {work} has no valid unique creation event.",
        "fix": "Supply or resolve the canonical `work.created` event for {work}."
    },
    "TN-EV-RESOLVE": {
        "message": "Resolution {id} omits one or more active conflict heads.",
        "fix": "Record a `resolve` event whose `prev` includes every active conflict head."
    }
};
const templates = { ...messageTemplates, ...eventTemplates };
export function messageTemplate(code) {
    if (Object.hasOwn(templates, code))
        return templates[code];
    const family = wildcardPrefixes.find((prefix) => code.startsWith(prefix.slice(0, -1)));
    return family === undefined ? undefined : messageTemplates[family];
}
export function message(code, vars = {}) {
    const template = messageTemplate(code);
    if (!template)
        throw new RangeError(`Unknown diagnostic code: ${code}`);
    const substitute = (text) => text.replace(/\{([a-z_][a-z_0-9]*)\}/gi, (_, name) => {
        if (!Object.hasOwn(vars, name))
            throw new TypeError(`Missing diagnostic variable ${name} for ${code}`);
        return String(vars[name]);
    });
    return { message: substitute(template.message), fix: substitute(template.fix) };
}
export const onboardText = {
    description: "Inspect your project and prepare a specification drafting assignment.",
    read: "Will read: code, configuration, tests, docs, CI, owners",
    skip: "Will skip: .env*, credentials, archive folders, vendored, generated, excluded, binary, and oversized files",
    drafting: "Drafting sends project content to your agent and its model provider.",
    readCounts: (revision, read, skipped) => `Read ${read} files at ${revision} and skipped ${skipped}.`,
    firstFindings: (findings) => `First findings: ${findings}`,
    assignment: "Drafting assignment: .tenet/onboard/assignment.json",
    layoutOverride: (layout, override, alternate) => `Layout: ${layout} (because --layout ${override} was requested). Use \`--layout ${alternate}\` to change it.`,
    layout: (layout, reason, alternate) => `Layout: ${layout} (because ${reason}). Use \`--layout ${alternate}\` to change it.`,
    layoutReasonSourceLines: "source lines reached 20,000",
    layoutReasonAreas: "owner areas reached 4",
    layoutReasonDocumentation: "documentation reached 12,000 estimated tokens",
    layoutReasonBelowThresholds: "source lines, owner areas and documentation are below the separate thresholds",
    units: "Units:",
    unit: (id, paths) => `- ${id}: ${paths.join(", ")}`,
    deadPath: (file, target) => `${file} links missing path ${target}`,
    skippedTests: (count, file) => `${count} skipped or focused test(s) in ${file}`,
    ownersUnmatched: (pattern) => `CODEOWNERS pattern ${pattern} matches no tracked files`,
    noTestReport: "No machine-readable test report configured",
    invalidLayout: "choose one-file or separate for --layout",
    unexpectedPositionals: "unexpected positional arguments",
};
