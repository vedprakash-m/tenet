import { api, github, options, positiveInteger, save } from "./forge-evidence.mjs";

const args = options(["pr", "run"], "Capture a fork PR, one test attempt, its bundles and exact-head Tenet checks.");
const prNumber = positiveInteger(args.pr, "pr");
const runId = positiveInteger(args.run, "run");
const { repo } = args;
const pr = api(`repos/${repo}/pulls/${prNumber}`,
  "{url:.html_url, author:.user.login, fork:.head.repo.full_name, head:.head.sha, base:.base.sha, target:.base.repo.full_name}");
if (!pr.fork || pr.fork === pr.target) throw new Error("The PR must come from a distinct fork.");
const run = api(`repos/${repo}/actions/runs/${runId}`,
  "{id, url:.html_url, name, event, status, conclusion, head_sha, head_repository:.head_repository.full_name, run_attempt}");
if (run.name !== "Tenet tests" || run.event !== "pull_request" || run.head_sha !== pr.head ||
    run.head_repository !== pr.fork || run.status !== "completed") {
  throw new Error("The supplied run must be a completed Tenet tests run on the current fork head.");
}
const checks = github(["api", `repos/${repo}/commits/${pr.head}/check-runs?check_name=Tenet&filter=all&per_page=100`,
  "--jq", "[.check_runs[] | {id,name,status,conclusion,head_sha,details_url}]"]);
const artifacts = api(`repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`,
  '[.artifacts[] | select(.name | startswith("tenet-bundle-")) | {id,name,expired}]');
await save(args.output, {
  status: "captured",
  observed_at: new Date().toISOString(),
  pr, run, artifacts, checks,
  remaining: "Bind the downloaded bundle, recorder run, proof and receipt. Compare a second captured attempt.",
});
