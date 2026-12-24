import path from "node:path";
import { pathToFileURL } from "node:url";
import { check } from "../dist/specs/check.js";
import { deltas } from "../dist/specs/deltas.js";
import { parseDoc } from "../dist/specs/parse.js";
import { sectionDigest } from "../dist/specs/sections.js";
import { touched } from "../dist/specs/touched.js";
import { version } from "../dist/core/output.js";
import {
  backfillPullRequest,
  repositoryForBackfill,
} from "../dist/verify/backfill.js";
import { GitHubForge, githubRequest } from "../dist/verify/forge.js";
import { GitRecords } from "../dist/verify/records.js";

const deps = { check, touched, deltas, parseDoc, sectionDigest };

export function parsePullRequests(value) {
  const parts = value
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length || parts.some((part) => !/^[1-9]\d*$/.test(part))) {
    throw new Error("TENET_BACKFILL_PULL_REQUESTS must contain positive pull request numbers");
  }
  const numbers = [...new Set(parts.map(Number))];
  if (numbers.some((number) => !Number.isSafeInteger(number))) {
    throw new Error("pull request number is too large");
  }
  return numbers;
}

export function parseDryRun(value) {
  if (value === undefined || value === "true") return true;
  if (value === "false") return false;
  throw new Error("TENET_BACKFILL_DRY_RUN must be true or false");
}

function requireTrustedMain(env) {
  if (env.GITHUB_ACTIONS !== "true") return;
  const expected = env.TENET_TRUSTED_REF;
  if (!expected || env.GITHUB_REF !== expected) {
    throw new Error(`historical backfill must run on trusted main (${expected ?? "ref unavailable"})`);
  }
}

export async function runBackfill(env = process.env, cwd = process.cwd()) {
  requireTrustedMain(env);
  const repository = await repositoryForBackfill(cwd, env);
  const token = env.TENET_GITHUB_TOKEN ?? env.GITHUB_TOKEN;
  if (!token) throw new Error("TENET_GITHUB_TOKEN or GITHUB_TOKEN is required");
  const numbers = parsePullRequests(env.TENET_BACKFILL_PULL_REQUESTS ?? "");
  const dryRun = parseDryRun(env.TENET_BACKFILL_DRY_RUN);
  const workflow = env.TENET_BACKFILL_WORKFLOW ?? "CI";
  if (!workflow.trim()) throw new Error("TENET_BACKFILL_WORKFLOW cannot be empty");
  const forge = new GitHubForge(
    repository,
    githubRequest(token, env.GITHUB_API_URL),
  );
  const records = new GitRecords(cwd);
  const results = [];
  for (const number of numbers) {
    results.push(await backfillPullRequest(repository, number, deps, {
      cwd,
      forge,
      records,
      version,
      dryRun,
      workflow,
    }));
  }
  return results;
}

async function main() {
  const results = await runBackfill();
  process.stdout.write(`${JSON.stringify(results)}\n`);
}

const entry = process.argv[1];
if (entry && pathToFileURL(path.resolve(entry)).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
