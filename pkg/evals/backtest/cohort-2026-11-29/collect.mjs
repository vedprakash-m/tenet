// Draw and freeze the 0.2.0 backtest cohort (L-0051 B-4).
//
//   node pkg/evals/backtest/cohort-2026-11-29/collect.mjs --clone <WebChat clone>
//   node pkg/evals/backtest/cohort-2026-11-29/collect.mjs --verify
//
// Collection needs an authenticated GitHub CLI and only reads from GitHub.
// --verify works offline: it re-ranks the recorded candidates, repeats the
// exclusion of the 2026-11-23 cohort and reserves, and checks every digest.
//
// The script never runs the gate and prints no pull request content.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { parse, stringify } from "yaml";

const here = path.dirname(fileURLToPath(import.meta.url));
const prsDir = path.join(here, "prs");
const diffsDir = path.join(here, "diffs");
const cohortPath = path.join(here, "cohort.yaml");
const previousPath = path.join(here, "..", "cohort.yaml");
const repo = "microsoft/BotFramework-WebChat";
const seed = "tenet-backtest-2026-11-29";
const windowStart = "2025-01-01";
const windowEnd = "2026-11-22";
const size = 100;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const rank = (number) => sha256(`${seed}:${number}`);
const stem = (number) => `microsoft__BotFramework-WebChat__${number}`;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr: String(stderr) }));
      else resolve(stdout);
    });
  });
}

// Every API failure is retried and then stops the run, so that a failed request
// can never silently change which pull requests are selected or what is recorded.
async function gh(args) {
  const delays = [1000, 2000, 4000, 8000, 16000];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run("gh", args, { encoding: "utf8" });
    } catch (error) {
      if (attempt === delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}
const api = async (endpoint) => JSON.parse(await gh(["api", endpoint]));
const pages = async (endpoint) => JSON.parse(await gh(["api", endpoint, "--paginate", "--slurp"])).flat();

async function previousNumbers() {
  const text = await readFile(previousPath, "utf8");
  const previous = parse(text);
  const numbers = [...previous.cohort_cases, ...previous.reserve_cases]
    .filter((item) => item.repo === repo)
    .map((item) => item.number);
  return { digest: sha256(text.replaceAll("\r\n", "\n")), numbers: [...new Set(numbers)].sort((a, b) => a - b) };
}

const ranked = (numbers) => [...numbers].sort((a, b) => rank(a).localeCompare(rank(b)) || a - b);

async function collectRecord(number, git) {
  const pr = await api(`repos/${repo}/pulls/${number}`);
  if (!pr.merged || !pr.merge_commit_sha) return { reason: "not_merged" };
  const files = await pages(`repos/${repo}/pulls/${number}/files?per_page=100`);
  if (files.length === 0) return { reason: "no_changed_files" };
  const [commits, reviews, timeline] = await Promise.all([
    pages(`repos/${repo}/pulls/${number}/commits?per_page=100`),
    pages(`repos/${repo}/pulls/${number}/reviews?per_page=100`),
    pages(`repos/${repo}/issues/${number}/timeline?per_page=100`),
  ]);
  const checkPages = JSON.parse(await gh(["api", `repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`,
    "--paginate", "--slurp"]));

  // Both histories must still be retrievable for the replay.
  try {
    await git(["fetch", "--quiet", "--force", "origin", `refs/pull/${number}/head:refs/remotes/origin/pr/${number}`]);
  } catch {
    return { reason: "data_unretrievable", detail: "pull request head ref" };
  }
  for (const sha of [pr.base.sha, pr.head.sha, pr.merge_commit_sha]) {
    try {
      await git(["cat-file", "-e", `${sha}^{commit}`]);
    } catch {
      try {
        await git(["fetch", "--quiet", "origin", sha]);
        await git(["cat-file", "-e", `${sha}^{commit}`]);
      } catch {
        return { reason: "data_unretrievable", detail: `commit ${sha}` };
      }
    }
  }
  const range = `${pr.base.sha}...${pr.head.sha}`;
  let diff;
  let numstat;
  try {
    diff = await git(["diff", "-U0", range], { encoding: "buffer" });
    numstat = await git(["diff", "--numstat", range]);
  } catch {
    return { reason: "data_unretrievable", detail: "diff" };
  }
  const binary = numstat.split(/\r?\n/).filter((line) => line.startsWith("-\t-\t"))
    .map((line) => line.split("\t").slice(2).join("\t"));

  // Recorded for parity with the 2026-11-23 records; it does not affect eligibility.
  let applies = false;
  const scratch = await mkdtemp(path.join(tmpdir(), "backtest-apply-"));
  try {
    const patch = path.join(scratch, "case.diff");
    await writeFile(patch, diff);
    const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
    await git(["read-tree", pr.base.sha], { env });
    await git(["apply", "--cached", "--check", "--unidiff-zero",
      ...binary.map((file) => `--exclude=${file}`), patch], { env }).then(() => { applies = true; }, () => {});
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  const record = {
    repo,
    number,
    title: pr.title,
    body: pr.body,
    author: {
      login: pr.user?.login || null,
      type: pr.user?.type === "Bot" ? "Bot" : "User",
      copilot_coding_agent: pr.user?.login === "Copilot" && pr.user?.type === "Bot",
    },
    created_at: pr.created_at,
    merged_at: pr.merged_at,
    base_ref: pr.base.ref,
    base: pr.base.ref,
    head_ref: pr.head.ref,
    head: pr.head.ref,
    base_sha: pr.base.sha,
    head_sha: pr.head.sha,
    merge_sha: pr.merge_commit_sha,
    diff_sha256: sha256(diff),
    shas_resolved: true,
    applies_at_base: applies,
    binary_paths: binary,
    labels: (pr.labels || []).map((label) => label.name).filter(Boolean),
    draft_history: timeline
      .filter((event) => ["converted_to_draft", "ready_for_review"].includes(event.event))
      .map((event) => ({ event: event.event, at: event.created_at || null }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at))),
    commits: commits.map((commit) => ({
      sha: commit.sha,
      message: String(commit.commit?.message ?? "").split(/\r?\n/, 1)[0],
      author: commit.author?.login || commit.commit?.author?.name || null,
    })),
    files: files.map((file) => ({
      path: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      previous_path: file.previous_filename || null,
    })),
    reviews: reviews.filter((review) => review.state && review.submitted_at)
      .map((review) => ({ state: review.state, author: review.user?.login || null, submitted_at: review.submitted_at })),
    check_runs: checkPages.flatMap((page) => page.check_runs ?? [])
      .map((check) => ({ name: check.name, conclusion: check.conclusion, completed_at: check.completed_at })),
  };
  return { record, diff };
}

async function collect(clone) {
  await mkdir(prsDir, { recursive: true });
  await mkdir(diffsDir, { recursive: true });
  if ((await readdir(prsDir)).length) throw new Error("prs/ is not empty: the cohort is already drawn");
  const git = (args, options = {}) => run("git", args, { cwd: clone, encoding: "utf8", ...options });
  const previous = await previousNumbers();
  const started = new Date().toISOString();

  const listing = await gh(["api", `repos/${repo}/pulls?state=closed&base=main&per_page=100&sort=created&direction=asc`,
    "--paginate", "--jq", ".[] | select(.merged_at != null) | [.number, .merged_at] | @tsv"]);
  const inWindow = listing.split(/\r?\n/).filter(Boolean).map((line) => line.split("\t"))
    .filter(([, mergedAt]) => mergedAt.slice(0, 10) >= windowStart && mergedAt.slice(0, 10) <= windowEnd)
    .map(([number]) => Number(number)).sort((a, b) => a - b);
  const excluded = new Set(previous.numbers);
  const candidates = inWindow.filter((number) => !excluded.has(number));

  const cases = [];
  const ineligible = [];
  for (const number of ranked(candidates)) {
    if (cases.length === size) break;
    const result = await collectRecord(number, git);
    if (!result.record) {
      ineligible.push({ number, reason: result.reason, ...(result.detail ? { detail: result.detail } : {}) });
      continue;
    }
    const text = `${JSON.stringify(result.record, null, 2)}\n`;
    await writeFile(path.join(prsDir, `${stem(number)}.json`), text, "utf8");
    await writeFile(path.join(diffsDir, `${stem(number)}.diff.gz`), gzipSync(result.diff));
    cases.push({
      repo,
      number,
      rank_sha256: rank(number),
      base_sha: result.record.base_sha,
      head_sha: result.record.head_sha,
      merge_sha: result.record.merge_sha,
      record_sha256: sha256(text),
      diff_sha256: result.record.diff_sha256,
    });
    if (cases.length % 10 === 0) console.log(`collected=${cases.length}`);
  }
  if (cases.length !== size) throw new Error(`only ${cases.length} eligible pull requests`);

  const policy = (await readFile(path.join(here, "policy.yaml"), "utf8")).replaceAll("\r\n", "\n");
  const manifest = {
    cohort_id: seed,
    decision: "L-0051 B-4",
    frozen_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    collection_started_at: started,
    source: { repo, merged_into: "main", window: { from: windowStart, through: windowEnd, field: "merged_at (UTC date)" } },
    eligibility: [
      "merged",
      "at least one changed file",
      "data still retrievable, including base, head and merge commits",
    ],
    ranking: { algorithm: `sha256("${seed}:" + number)`, direction: "ascending", take: size },
    target_policy: { file: "policy.yaml", sha256: sha256(policy) },
    replay_rules: {
      decision_instant: "merged_at",
      facts: "check runs completed and reviews submitted at or before the decision instant",
      reserves: "none; L-0051 names none",
    },
    excluded_previous_cohort: {
      file: "../cohort.yaml",
      sha256: previous.digest,
      count: previous.numbers.length,
      numbers: previous.numbers,
    },
    counts: { merged_in_window: inWindow.length, candidates: candidates.length, ineligible: ineligible.length, cohort: cases.length },
    ineligible,
    cohort_cases: cases,
    candidates,
  };
  await writeFile(cohortPath, stringify(manifest, { lineWidth: 0 }), "utf8");
  console.log(JSON.stringify(manifest.counts));
}

async function verify() {
  const manifest = parse(await readFile(cohortPath, "utf8"));
  const previous = await previousNumbers();
  const fail = (message) => { throw new Error(message); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (previous.digest !== manifest.excluded_previous_cohort.sha256) fail("2026-11-23 cohort file changed");
  if (!same(previous.numbers, manifest.excluded_previous_cohort.numbers)) fail("exclusion list differs");
  if (manifest.candidates.some((number) => previous.numbers.includes(number))) fail("a candidate was in the old cohort");
  const policy = (await readFile(path.join(here, "policy.yaml"), "utf8")).replaceAll("\r\n", "\n");
  if (sha256(policy) !== manifest.target_policy.sha256) fail("policy.yaml differs from the frozen digest");

  const skipped = new Set(manifest.ineligible.map((item) => item.number));
  const expected = ranked(manifest.candidates).filter((number) => !skipped.has(number)).slice(0, size);
  const actual = manifest.cohort_cases.map((item) => item.number);
  if (new Set(actual).size !== size || !same(expected, actual)) fail("cohort is not the first 100 by rank");

  for (const item of manifest.cohort_cases) {
    const text = (await readFile(path.join(prsDir, `${stem(item.number)}.json`), "utf8")).replaceAll("\r\n", "\n");
    const diff = gunzipSync(await readFile(path.join(diffsDir, `${stem(item.number)}.diff.gz`)));
    const record = JSON.parse(text);
    if (sha256(text) !== item.record_sha256) fail(`record digest: ${item.number}`);
    if (sha256(diff) !== item.diff_sha256 || record.diff_sha256 !== item.diff_sha256) fail(`diff digest: ${item.number}`);
    if (item.rank_sha256 !== rank(item.number)) fail(`rank digest: ${item.number}`);
    const day = record.merged_at.slice(0, 10);
    if (record.base_ref !== "main" || day < windowStart || day > windowEnd || !record.files.length) {
      fail(`eligibility: ${item.number}`);
    }
  }
  for (const directory of [prsDir, diffsDir]) {
    if ((await readdir(directory)).length !== size) fail(`${path.basename(directory)} does not hold exactly ${size} files`);
  }
  console.log(`verified cohort=${size} candidates=${manifest.candidates.length} excluded=${previous.numbers.length}`);
}

const clone = process.argv[process.argv.indexOf("--clone") + 1];
if (process.argv.includes("--verify")) await verify();
else if (process.argv.includes("--clone")) await collect(clone);
else throw new Error("usage: collect.mjs --clone <dir> | --verify");
