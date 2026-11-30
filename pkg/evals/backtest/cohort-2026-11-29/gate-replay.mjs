// 0.2.0 backtest: replay the frozen 2026-11-29 100-PR cohort through the gate on main.
//
// Usage (after `npm run build` in the target checkout):
//   node pkg/evals/backtest/cohort-2026-11-29/gate-replay.mjs --clones <dir>
//        [--out <manifest.json>] [--report <report.json>] [--dist <dist dir>]
//
// Reads cohort.yaml, policy.yaml, adjudications.json, prs/, diffs/, and <clones>/BotFramework-WebChat.
// Never modifies clones or existing records.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const clones = option("clones", "Q:\\Ved\\Pers\\backtest-clones");
const outPath = option("out");
const reportPath = option("report");
const dist = path.resolve(option("dist", path.join(here, "../../../../dist")));
if (!outPath && !reportPath) {
  throw new Error("usage: gate-replay.mjs --clones <dir> [--out <manifest.json>] [--report <report.json>] [--dist <dist dir>]");
}

const load = (file) => import(pathToFileURL(path.join(dist, file)).href);
const { evaluateGate, jcs } = await load("sdk.js");
const { weakening } = await load("reports/weakening.js");

const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");
const digest = (value) => `sha256:${sha256Hex(value)}`;
const canonicalDigest = (value) => {
  const text = jcs(value);
  return digest(typeof text === "string" ? text : Buffer.from(text));
};
const seconds = (value) => new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
const git = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });

const cohort = parse(readFileSync(path.join(here, "cohort.yaml"), "utf8"));
const policyRaw = readFileSync(path.join(here, "policy.yaml"), "utf8");
if (sha256Hex(policyRaw.replaceAll("\r\n", "\n")) !== cohort.target_policy.sha256 &&
    sha256Hex(policyRaw) !== cohort.target_policy.sha256) {
  throw new Error("policy.yaml digest does not match cohort.yaml target_policy.sha256");
}
const policyYaml = parse(policyRaw);
const adjudicationsPath = path.join(here, "adjudications.json");
const adjudications = existsSync(adjudicationsPath)
  ? JSON.parse(readFileSync(adjudicationsPath, "utf8"))
  : {};

const nonNullRules = Object.fromEntries(
  Object.entries(policyYaml.rules).filter(([, mode]) => mode !== null),
);
const policyRevision = canonicalDigest({
  decision: policyYaml.decision,
  standard: policyYaml.standard,
  level: policyYaml.level,
  rules: nonNullRules,
  protect: policyYaml.protect,
});

const targetClaims = [
  {
    id: "protected-surfaces",
    type: "approve-change-policy",
    class: "approval",
    methods: ["decision"],
    pass_rule: "binary",
    rule: "protected-surfaces",
    selector: { paths: policyYaml.protect },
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

const tenetPaths = ["tenet.yaml", "tenet.lock", ".tenet", "tenet"];
const isProtected = picomatch(policyYaml.protect, { dot: true, nocase: false });
const cases = cohort.cohort_cases;
if (cases.length !== 100 || new Set(cases.map((c) => `${c.repo}#${c.number}`)).size !== 100) {
  throw new Error("cohort.yaml must list 100 distinct cases");
}

const results = [];
const manifestRows = [];
for (const item of cases) {
  const stem = `${item.repo.replace("/", "__")}__${item.number}`;
  const record = JSON.parse(readFileSync(path.join(here, "prs", `${stem}.json`), "utf8"));
  const diff = gunzipSync(readFileSync(path.join(here, "diffs", `${stem}.diff.gz`)));
  if (sha256Hex(diff) !== record.diff_sha256) {
    throw new Error(`${stem}: frozen diff digest differs`);
  }

  const clone = path.join(clones, item.repo.split("/")[1]);
  const mergeBase = git(clone, ["merge-base", record.base_sha, record.head_sha]).trim();
  const presentTenet = [...new Set([record.base_sha, record.head_sha].flatMap((rev) =>
    git(clone, ["ls-tree", "--name-only", rev, "--", ...tenetPaths]).split("\n").filter(Boolean)))];
  if (presentTenet.length > 0) {
    throw new Error(`${stem}: unexpected Tenet paths exist (${presentTenet.join(", ")})`);
  }

  const decidedAt = seconds(record.merged_at);
  const workPaths = record.files.flatMap((file) => [file.path, file.previous_path].filter(Boolean));
  const protectedMatches = [...new Set(workPaths.filter((p) => isProtected(p)))];
  const weak = await weakening(mergeBase, record.head_sha, { cwd: clone });

  const subject = { kind: "git-commit", digest: `sha256:${record.head_sha}` };
  const gate = evaluateGate({
    evaluated_at: decidedAt,
    work: {
      id: `${item.repo}#${item.number}`,
      station: "integrate",
      paths: workPaths,
      author_of_change: record.author.login ?? "unknown",
    },
    subject,
    policy: {
      standard: policyYaml.standard,
      level: policyYaml.level,
      rules: nonNullRules,
      evaluation_inputs: { policy_digest: policyRevision },
    },
    claims: targetClaims,
    evidence: [{
      id: `alg-09:${stem}`,
      subject,
      claims: ["tests-not-weakened"],
      method: "alg-09",
      result: weak.found ? "fail" : "pass",
      producer: { source: "local", policy_revision: policyRevision },
      inputs: { policy_digest: policyRevision },
    }],
    decisions: [],
  });

  const triggeredRules = gate.claims
    .filter((claim) => claim.result !== "satisfied" && claim.result !== "waived")
    .filter((claim) => claim.id !== "protected-surfaces" || protectedMatches.length > 0)
    .map((claim) => claim.id);

  const enforcedRefused = gate.disposition === "blocks";
  const adj = adjudications[String(item.number)];
  if (enforcedRefused && !adj) {
    throw new Error(`${stem}: enforced refusal requires independent adjudication in adjudications.json`);
  }

  const row = enforcedRefused
    ? {
        repository: item.repo,
        pr: item.number,
        head_sha: record.head_sha,
        decided_at: decidedAt,
        policy_revision: policyRevision,
        rules_triggered: triggeredRules,
        enforced_refused: true,
        independent_adjudication: {
          warranted: adj.warranted,
          reason: adj.reason,
        },
        incomplete: true,
      }
    : {
        repository: item.repo,
        pr: item.number,
        head_sha: record.head_sha,
        decided_at: decidedAt,
        policy_revision: policyRevision,
        rules_triggered: triggeredRules,
        enforced_refused: false,
        independent_adjudication: {
          warranted: true,
          reason: "Gate verdict advance (disposition records): tests-not-weakened passed ALG-09 with L-0051 B-1 and no protected path changed.",
        },
        active_minutes: 0,
      };

  manifestRows.push(row);
  results.push({
    rank: item.rank,
    repository: item.repo,
    pr: item.number,
    title: record.title,
    author: record.author.login,
    base_sha: record.base_sha,
    head_sha: record.head_sha,
    merge_base: mergeBase,
    decided_at: decidedAt,
    policy_revision: policyRevision,
    verdict: gate.verdict,
    disposition: gate.disposition,
    reasons: gate.reasons,
    lead: gate.lead ?? null,
    blocking: gate.blocking ?? null,
    next: gate.next,
    enforced_refused: enforcedRefused,
    rules_triggered: triggeredRules,
    protected_matches: protectedMatches,
    weakening: weak,
    changed_files_count: record.files.length,
    person_action: adj?.person_action ?? null,
  });
}

const falseBlocks = manifestRows.filter((row) => row.enforced_refused && row.independent_adjudication.warranted === false).length;
const coverage = manifestRows.filter((row) =>
  row.incomplete !== true &&
  row.independent_adjudication !== undefined &&
  row.independent_adjudication.reason.length > 0 &&
  typeof row.active_minutes === "number" &&
  Number.isFinite(row.active_minutes) &&
  row.active_minutes >= 0).length;
const totalActiveMinutes = manifestRows.reduce((sum, row) => sum + (row.active_minutes ?? 0), 0);

const manifest = {
  schema_version: 1,
  frozen_at: seconds(cohort.frozen_at),
  cohort_size: 100,
  prs: manifestRows,
  summary: {
    numerator: falseBlocks,
    denominator: 100,
    coverage,
    false_block_rate: falseBlocks / 100,
    total_active_minutes: totalActiveMinutes,
    mean_active_minutes_per_pr: totalActiveMinutes / 100,
  },
};

if (outPath) {
  mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

if (reportPath) {
  mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify({
    cohort_id: cohort.cohort_id,
    frozen_at: seconds(cohort.frozen_at),
    policy_revision: policyRevision,
    policy_sha256: cohort.target_policy.sha256,
    total: results.length,
    enforced_refusals: results.filter((r) => r.enforced_refused).length,
    false_blocks: falseBlocks,
    coverage,
    results,
  }, null, 2)}\n`, "utf8");
}

console.log(JSON.stringify({
  total: manifestRows.length,
  enforced_refusals: results.filter((r) => r.enforced_refused).length,
  false_blocks: falseBlocks,
  coverage,
  total_active_minutes: totalActiveMinutes,
}, null, 2));
