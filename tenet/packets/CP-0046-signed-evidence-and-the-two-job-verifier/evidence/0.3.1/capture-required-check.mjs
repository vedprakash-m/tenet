import { api, options, positiveInteger, save } from "./forge-evidence.mjs";

const args = options(["pr", "head", "run", "conclusion"],
  "Capture one neutral or failure delivery after the workflow finishes. Repeat with a new output file for the retry.");
const prNumber = positiveInteger(args.pr, "pr");
const runId = positiveInteger(args.run, "run");
if (!/^[0-9a-f]{40}$/.test(args.head ?? "")) throw new Error("Supply the original 40-character PR --head.");
if (!["neutral", "failure"].includes(args.conclusion)) throw new Error("Use --conclusion neutral or failure.");
const { repo, head, conclusion } = args;
const pr = api(`repos/${repo}/pulls/${prNumber}`,
  "{url:.html_url, head:.head.sha, branch:.base.ref, mergeable, mergeable_state}");
if (pr.head !== head) throw new Error("The given PR moved. Keep both stages on the original head.");
const run = api(`repos/${repo}/actions/runs/${runId}`,
  "{id, url:.html_url, path, event, status, conclusion, run_attempt}");
if (run.path.split("@")[0] !== ".github/workflows/tenet-replay-check.yml" ||
    run.event !== "workflow_dispatch" || run.status !== "completed") {
  throw new Error("Supply the completed replay-check dispatch run.");
}
const rule = api(`repos/${repo}/branches/${encodeURIComponent(pr.branch)}/protection`,
  "{required_status_checks,enforce_admins}");
const checks = api(`repos/${repo}/commits/${head}/check-runs?check_name=Tenet%20replay&filter=latest`,
  "[.check_runs[] | {id,name,status,conclusion,head_sha,details_url}]");
await save(args.output, { status: "captured", observed_at: new Date().toISOString(),
  expected_conclusion: conclusion, pr, run, rule, checks,
  remaining: "Compare the same-head conclusions and merge states, and confirm no bypass with the Owner's rule snapshot.",
});
