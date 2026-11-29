// Alpha.1 backtest: run the Tenet gate over the frozen 100-PR cohort (kernel.md section 4).
//
// Usage (after `npm run build` of a revision that exports evaluateGate):
//   node pkg/evals/backtest/gate-replay.mjs --clones <dir> --out <manifest.json>
//        [--dist <dist dir>] [--report <report.json>]
//
// The recorded run used integration/alpha1 at 2ea09a45253074d809b146937477188349118e8d.
// A --dist build reads the kit/ folder beside it, so build and run in one checkout.
// <dir> holds full clones named tenet-copilot and BotFramework-WebChat (see replay.mjs).
// The script only reads the cohort, the records, the diffs and the clones.
//
// Primary replay: the policy in force at each decision point. A case gets no claims
// when neither its base nor its head tree holds any Tenet policy or record.
//
// Exploratory replay (report only, never written to the manifest): what the gate
// would do if the `protect` level defaults had been in force, limited to the two
// rules whose inputs the frozen history can supply. This policy was not frozen
// before the data was seen, so it supports no threshold claim.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import picomatch from "picomatch";
import { parse } from "yaml";

const here = path.dirname(fileURLToPath(import.meta.url));

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const clones = option("clones");
const out = option("out");
const reportPath = option("report");
const dist = path.resolve(option("dist", path.join(here, "../../../dist")));
if (!clones || !out) throw new Error("usage: gate-replay.mjs --clones <dir> --out <manifest.json>");

const load = (file) => import(pathToFileURL(path.join(dist, file)).href);
const { evaluateGate, jcs } = await load("sdk.js");
const { weakening } = await load("reports/weakening.js");

const digest = (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const canonical = (value) => {
  const text = jcs(value);
  return digest(typeof text === "string" ? text : Buffer.from(text));
};
const seconds = (value) => new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
const git = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });

// Paths whose presence would mean a Tenet policy or Tenet records existed.
const tenetPaths = ["tenet.yaml", "tenet.lock", ".tenet", "tenet"];

// Default protected paths: tech-spec.md section 6.1 and src/verify/record.ts.
const protectedPaths = [
  "tenet.yaml", "tenet.lock", "CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS",
  ".github/workflows/tenet.yml", ".github/workflows/tenet-tests.yml",
  ".github/workflows/tenet-decision-capture.yml", ".gitattributes", ".tenet/health-baseline.json",
];

// The policy in force: none. `observe` is the gate's weakest level; with no claims
// the level cannot change the result.
const recordedPolicy = { level: "observe" };
const recordedRevision = canonical({ tenet_policy: null, gate_policy: recordedPolicy, claims: [] });

const exploratoryClaims = [
  {
    id: "protected-surfaces",
    type: "approve-change-policy",
    class: "approval",
    methods: ["decision"],
    pass_rule: "binary",
    rule: "protected-surfaces",
    selector: { paths: protectedPaths },
  },
  {
    id: "tests-not-weakened",
    type: "test-integrity",
    class: "evidence",
    methods: ["alg-09"],
    pass_rule: "binary",
    rule: "tests-not-weakened",
    selector: {},
  },
];
const exploratoryBase = { standard: "0.1.0", level: "protect" };
const exploratoryRevision = canonical({ ...exploratoryBase, claims: exploratoryClaims });

const cohort = parse(readFileSync(path.join(here, "cohort.yaml"), "utf8"));
const cases = cohort.cohort_cases;
if (cases.length !== 100 || new Set(cases.map((c) => `${c.repo}#${c.number}`)).size !== 100) {
  throw new Error("cohort.yaml must list 100 distinct cases");
}

const rows = [];
const report = [];
for (const item of cases) {
  const stem = `${item.repo.replace("/", "__")}__${item.number}`;
  const record = JSON.parse(readFileSync(path.join(here, "prs", `${stem}.json`), "utf8"));
  const diff = gunzipSync(readFileSync(path.join(here, "diffs", `${stem}.diff.gz`)));
  if (digest(diff) !== `sha256:${record.diff_sha256}`) throw new Error(`${stem}: frozen diff digest differs`);

  const clone = path.join(clones, item.repo.split("/")[1]);
  const mergeBase = git(clone, ["merge-base", record.base_sha, record.head_sha]).trim();
  const present = [...new Set([record.base_sha, record.head_sha].flatMap((revision) =>
    git(clone, ["ls-tree", "--name-only", revision, "--", ...tenetPaths]).split("\n").filter(Boolean)))];
  if (present.length) throw new Error(`${stem}: Tenet paths exist (${present.join(", ")}); replay needs their policy`);

  const decidedAt = seconds(record.merged_at);
  const atDecision = (value) => value && Date.parse(value) <= Date.parse(record.merged_at);
  const checks = record.check_runs.filter((check) => atDecision(check.completed_at));
  const facts = {
    checks_completed: checks.length,
    checks_failed: checks.filter((check) => check.conclusion === "failure").length,
    checks_completed_later: record.check_runs.length - checks.length,
    approvals: record.reviews.filter((review) => review.state === "APPROVED" && atDecision(review.submitted_at)).length,
  };
  const subject = { repository: item.repo, commit: record.head_sha };
  const work = {
    id: `${item.repo}#${item.number}`,
    station: "integrate",
    paths: record.files.flatMap((file) => [file.path, file.previous_path].filter(Boolean)),
    author_of_change: record.author.login,
  };

  const gate = evaluateGate({
    evaluated_at: decidedAt, work, subject, policy: recordedPolicy, claims: [], evidence: [], decisions: [],
  });
  const enforced = gate.disposition === "blocks";
  const prompts = gate.reasons?.length ?? 0;
  if (enforced || prompts || gate.verdict !== "advance") {
    throw new Error(`${stem}: unexpected finding in the recorded-policy replay; adjudicate it by hand`);
  }
  rows.push({
    repository: item.repo,
    pr: item.number,
    head_sha: record.head_sha,
    decided_at: decidedAt,
    policy_revision: recordedRevision,
    rules_triggered: [],
    enforced_refused: false,
    independent_adjudication: {
      warranted: true,
      reason: "Unassessable. No tenet.yaml, tenet.lock, .tenet or tenet path at base or head, and no target " +
        "policy was frozen with the cohort, so no rule applied and the history cannot test a refusal. " +
        `Gate: advance, records, no reasons. At decision: ${facts.checks_completed} completed checks ` +
        `(${facts.checks_failed} failed), ${facts.approvals} approvals. warranted=true only means no refusal ` +
        "was made. active_minutes 0 is a candidate for the Owner to confirm: the replay raised no prompt or finding.",
    },
    active_minutes: 0,
    incomplete: true,
  });

  // Exploratory replay.
  const weak = await weakening(mergeBase, record.head_sha, { cwd: clone });
  const revision = { policy_digest: exploratoryRevision };
  const trial = evaluateGate({
    evaluated_at: decidedAt,
    work,
    subject,
    policy: { ...exploratoryBase, evaluation_inputs: revision },
    claims: exploratoryClaims,
    evidence: [{
      id: `alg-09:${stem}`,
      subject,
      claims: ["tests-not-weakened"],
      method: "alg-09",
      result: weak.found ? "fail" : "pass",
      producer: { source: "local", policy_revision: exploratoryRevision },
      inputs: revision,
    }],
    decisions: [],
  });
  const isProtected = picomatch(protectedPaths, { dot: true });
  report.push({
    repository: item.repo,
    pr: item.number,
    group: item.group,
    merge_base: mergeBase,
    facts,
    verdict: trial.verdict,
    disposition: trial.disposition,
    rules: trial.claims.filter((claim) => claim.result !== "satisfied").map((claim) => claim.id)
      .filter((id) => id !== "protected-surfaces" || work.paths.some((file) => isProtected(file))),
    weakening: weak,
  });
}

const summary = {
  numerator: rows.filter((row) => row.enforced_refused && !row.independent_adjudication.warranted).length,
  denominator: rows.length,
  coverage: rows.filter((row) => !row.incomplete).length,
  false_block_rate: 0,
  total_active_minutes: rows.reduce((sum, row) => sum + row.active_minutes, 0),
  mean_active_minutes_per_pr: 0,
};
summary.false_block_rate = summary.numerator / summary.denominator;
summary.mean_active_minutes_per_pr = summary.total_active_minutes / summary.denominator;

const manifest = {
  schema_version: 1,
  frozen_at: seconds(cohort.generated_at),
  cohort_size: 100,
  prs: rows,
  summary,
};
mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
if (reportPath) {
  writeFileSync(reportPath, `${JSON.stringify({ recordedRevision, exploratoryRevision, cases: report }, null, 2)}\n`);
}
const blocked = report.filter((entry) => entry.disposition === "blocks");
console.log(`recorded policy: rows=${rows.length} enforced_refusals=0 revision=${recordedRevision}`);
console.log(`exploratory protect: blocks=${blocked.length} revision=${exploratoryRevision}`);
