#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packetDirectory = path.dirname(fileURLToPath(import.meta.url));
const evidenceRoot = path.join(packetDirectory, "evidence", "sandbox-replay");
const latestPath = path.join(evidenceRoot, "latest.json");
const defaultRepository = "vedprakash-m/tenet-sandbox";
const expectedCaptureWorkflow = ".github/workflows/tenet-decision-capture.yml";
const expectedRecorderWorkflow = ".github/workflows/tenet.yml";

export const scenarios = [
  {
    id: "native-approval",
    identity: "needs a second identity",
    action: "Submit an approving native pull-request review after the author presents the request.",
  },
  {
    id: "reply-approval",
    identity: "needs a second identity",
    action: "Submit a /tenet approve reply bound to the presented evaluation.",
  },
  {
    id: "stale-edit",
    identity: "needs a second identity",
    action: "Edit the tested revision as the author, then submit a reply to the historical evaluation.",
  },
  {
    id: "ambiguous-reply",
    identity: "needs a second identity",
    action: "Submit an unqualified /tenet approve reply while two requests are eligible.",
  },
  {
    id: "ready",
    identity: "one identity",
    action: "Convert an author-created draft pull request to ready for review.",
  },
  {
    id: "draft",
    identity: "one identity",
    action: "Convert an author-created pull request to draft.",
  },
  {
    id: "close",
    identity: "one identity",
    action: "Close an author-created pull request without merging it.",
  },
];

export const evidenceCategories = [
  "workflow-payloads",
  "trusted-token-evidence",
  "decision-records",
  "check-conclusions",
  "redelivery-results",
];

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const options = {
    repository: defaultRepository,
    identity: "",
    runId: "",
    dryRun: false,
    pollSeconds: 15,
    timeoutSeconds: 1800,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${argument}`);
    if (argument === "--identity") options.identity = value;
    else if (argument === "--repo") options.repository = value;
    else if (argument === "--run-id") options.runId = value;
    else if (argument === "--poll-seconds") options.pollSeconds = Number(value);
    else if (argument === "--timeout-seconds") options.timeoutSeconds = Number(value);
    else fail(`unknown argument: ${argument}`);
    index += 1;
  }
  if (!Number.isInteger(options.pollSeconds) || options.pollSeconds < 1) fail("--poll-seconds must be a positive integer");
  if (!Number.isInteger(options.timeoutSeconds) || options.timeoutSeconds < 1) fail("--timeout-seconds must be a positive integer");
  return options;
}

function help() {
  return [
    "Usage:",
    "  node replay-sandbox.mjs --identity author --repo <owner>/tenet-sandbox [--dry-run]",
    "  node replay-sandbox.mjs --identity approver --repo <owner>/tenet-sandbox [--run-id <id>] [--dry-run]",
    "",
    "The active gh CLI account is used. No token is read, printed, or passed to this script.",
  ].join("\n");
}

export function renderDryRun(options) {
  const repository = options.repository ?? defaultRepository;
  const identity = options.identity || "<author|approver>";
  const lines = [
    "DRY RUN: no gh command will run and no evidence file will be written.",
    `Repository: ${repository}`,
    `Identity phase: ${identity}`,
    "",
    "Replay plan:",
  ];
  for (const scenario of scenarios) lines.push(`- ${scenario.identity}: ${scenario.id} - ${scenario.action}`);
  lines.push(
    "",
    "Evidence categories:",
    ...evidenceCategories.map((category) => `- ${category}`),
    "",
    identity === "author"
      ? "Author phase: create isolated replay branches and pull requests, collect presented evaluations, apply lifecycle events, and save resumable state."
      : identity === "approver"
        ? "Approver phase: submit reviews/replies with the distinct identity, wait for recorder runs, rerun them, and save evidence plus idempotency results."
        : "Run once with --identity author and once with --identity approver using different active gh accounts.",
  );
  return lines.join("\n") + "\n";
}

function command(args, { input, allowFailure = false, cwd } = {}) {
  const executable = process.platform === "win32" ? "gh.exe" : "gh";
  const result = spawnSync(executable, args, {
    cwd,
    encoding: "utf8",
    input,
    shell: false,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    const detail = String(result.stderr || result.stdout || "").trim();
    fail(`gh ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function api(method, resource, body) {
  const args = [
    "api",
    "--method",
    method,
    "-H",
    "Accept: application/vnd.github+json",
    "-H",
    "X-GitHub-Api-Version: 2022-11-28",
  ];
  if (body !== undefined) args.push("--input", "-");
  args.push(resource);
  const result = command(args, body === undefined
    ? {}
    : { input: JSON.stringify(body) });
  if (!result.stdout.trim()) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail(`GitHub returned invalid JSON for ${resource}`);
  }
}

function get(resource) {
  return api("GET", resource);
}

function post(resource, body) {
  return api("POST", resource, body ?? {});
}

function put(resource, body) {
  return api("PUT", resource, body);
}

function page(resource) {
  return `${resource}${resource.includes("?") ? "&" : "?"}per_page=100`;
}

function activeLogin() {
  const result = command(["api", "user", "--jq", ".login"]);
  const login = result.stdout.trim();
  if (!login) fail("the active gh CLI identity could not be determined");
  return login;
}

function validateOptions(options) {
  if (options.identity !== "author" && options.identity !== "approver") fail("--identity must be author or approver");
  if (!/^[A-Za-z0-9_.-]+\/tenet-sandbox$/u.test(options.repository)) {
    fail("--repo must name an <owner>/tenet-sandbox repository");
  }
}

function nowStamp() {
  return new Date().toISOString().replaceAll(":", "").replace(/\.\d{3}Z$/u, "Z");
}

function makeRunId() {
  return `cp19-${nowStamp()}-${randomBytes(3).toString("hex")}`;
}

function runDirectory(runId) {
  if (!/^cp19-[A-Za-z0-9-]+$/u.test(runId)) fail("run ID contains unsupported characters");
  return path.join(evidenceRoot, runId);
}

function statePath(runId) {
  return path.join(runDirectory(runId), "state.json");
}

function writeJson(filename, value) {
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJson(filename) {
  try {
    return JSON.parse(readFileSync(filename, "utf8"));
  } catch (error) {
    if (error && error.code === "ENOENT") fail(`required state file is missing: ${filename}`);
    throw error;
  }
}

function latestRunId() {
  const pointer = readJson(latestPath);
  if (!pointer.run_id) fail("latest.json does not name a replay");
  return pointer.run_id;
}

function saveState(state) {
  writeJson(statePath(state.run_id), state);
  writeJson(latestPath, {
    schema_version: 1,
    run_id: state.run_id,
    repository: state.repository,
    updated_at: new Date().toISOString(),
  });
}

function loadState(options) {
  const runId = options.runId || latestRunId();
  const state = readJson(statePath(runId));
  if (state.repository !== options.repository) fail("the replay state belongs to a different repository");
  return state;
}

function sleep(milliseconds) {
  return Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

async function waitFor(label, callback, options) {
  const started = Date.now();
  const timeout = options.timeoutSeconds * 1000;
  for (;;) {
    const value = await callback();
    if (value) return value;
    if (Date.now() - started >= timeout) fail(`timed out waiting for ${label}`);
    sleep(options.pollSeconds * 1000);
  }
}

function repositoryMetadata(repository) {
  const metadata = get(`/repos/${repository}`);
  if (typeof metadata?.default_branch !== "string") fail("the sandbox default branch could not be determined");
  return metadata;
}

function encodedPath(filename) {
  return filename.split("/").map(encodeURIComponent).join("/");
}

function contentFile(repository, filename, ref) {
  return get(`/repos/${repository}/contents/${encodedPath(filename)}?ref=${encodeURIComponent(ref)}`);
}

function replayMarker(runId, scenario, revision) {
  return `\n<!-- CP-0019 sandbox replay: ${runId} / ${scenario} / ${revision} -->\n`;
}

function changeDefinition(repository, branch, runId, scenario, revision) {
  const filename = "tenet/packets/CP-0019-decisions/definition.md";
  const source = contentFile(repository, filename, branch);
  if (typeof source?.content !== "string" || typeof source.sha !== "string") {
    fail(`${filename} is not present in the sandbox branch ${branch}`);
  }
  const before = Buffer.from(source.content.replaceAll("\n", ""), "base64").toString("utf8");
  const after = before + replayMarker(runId, scenario, revision);
  const committed = put(`/repos/${repository}/contents/${encodedPath(filename)}`, {
    message: `test: CP-0019 sandbox ${scenario} ${revision}`,
    content: Buffer.from(after, "utf8").toString("base64"),
    sha: source.sha,
    branch,
  });
  const head = committed?.commit?.sha;
  if (!/^[0-9a-f]{40,64}$/u.test(head ?? "")) fail(`the ${scenario} replay commit was not returned`);
  return head;
}

function createBranch(repository, base, branch) {
  const source = get(`/repos/${repository}/git/ref/heads/${encodeURIComponent(base)}`);
  if (!/^[0-9a-f]{40,64}$/u.test(source?.object?.sha ?? "")) fail(`could not resolve base branch ${base}`);
  post(`/repos/${repository}/git/refs`, { ref: `refs/heads/${branch}`, sha: source.object.sha });
}

function createReplayPull(repository, base, branch, scenario, runId) {
  const draft = scenario === "ready";
  const pull = post(`/repos/${repository}/pulls`, {
    title: `CP-0019 replay ${runId}: ${scenario}`,
    body: [
      "## CP-0019 sandbox replay",
      "",
      `Scenario: \`${scenario}\``,
      `Run: \`${runId}\``,
      "",
      "Generated by the CP-0019 packet replay driver. Do not merge.",
    ].join("\n"),
    head: branch,
    base,
    draft,
  });
  if (!Number.isSafeInteger(pull?.number)) fail(`the ${scenario} pull request was not returned`);
  return pull;
}

function issueComments(repository, number) {
  return get(page(`/repos/${repository}/issues/${number}/comments`));
}

function presentedRequests(repository, number) {
  const comments = issueComments(repository, number);
  if (!Array.isArray(comments)) fail(`comments for pull request ${number} were not returned as a list`);
  return comments.flatMap((comment) => {
    const body = typeof comment.body === "string" ? comment.body : "";
    const evaluation = /\/tenet approve @([^\s`]+)|\/tenet pick <n> @([^\s`]+)/u.exec(body);
    if (!/^### Tenet decision\b/mu.test(body) || !evaluation) return [];
    return [{
      id: comment.id,
      evaluation_id: evaluation[1] ?? evaluation[2],
      created_at: comment.created_at,
      url: comment.html_url,
      body,
    }];
  });
}

function requestNeeds(number, minimum = 1, sameEvaluation = false) {
  return {
    minimum,
    number,
    sameEvaluation,
  };
}

async function waitForRequests(repository, need, state, options, excluded = new Set()) {
  return waitFor(`at least ${need.minimum} presented decision request(s) on #${need.number}`,
    async () => {
      const requests = presentedRequests(repository, need.number).filter((request) =>
        Date.parse(request.created_at) >= Date.parse(state.started_at) && !excluded.has(String(request.id)));
      if (need.sameEvaluation) {
        const groups = new Map();
        for (const request of requests) {
          const group = groups.get(request.evaluation_id) ?? [];
          group.push(request);
          groups.set(request.evaluation_id, group);
        }
        return [...groups.values()].find((group) => group.length >= need.minimum) ?? null;
      }
      return requests.length >= need.minimum ? requests : null;
    }, options);
}

function scenarioState(state, scenario) {
  const entry = state.pull_requests[scenario];
  if (!entry?.number || !entry?.head_sha) fail(`state is missing ${scenario} pull-request data`);
  return entry;
}

function scenarioRun(record, scenario) {
  const filename = `tenet/packets/CP-0019-decisions/definition.md`;
  return {
    scenario,
    filename,
    number: record.number,
    url: record.html_url,
    branch: record.head.ref,
    head_sha: record.head.sha,
  };
}

function transitionPull(repository, number, action) {
  if (action === "ready") {
    return command(["pr", "ready", String(number), "--repo", repository]);
  }
  if (action === "draft") {
    return command(["pr", "ready", String(number), "--undo", "--repo", repository]);
  }
  if (action === "close") {
    return command(["pr", "close", String(number), "--repo", repository]);
  }
  fail(`unsupported lifecycle action: ${action}`);
}

async function runAuthor(options) {
  const repository = options.repository;
  const login = activeLogin();
  const metadata = repositoryMetadata(repository);
  const base = metadata.default_branch;
  const runId = options.runId || makeRunId();
  const state = {
    schema_version: 1,
    run_id: runId,
    repository,
    base_branch: base,
    started_at: new Date().toISOString(),
    author_login: login,
    approver_login: null,
    pull_requests: {},
    completed_phases: [],
  };
  mkdirSync(runDirectory(runId), { recursive: true });
  saveState(state);

  for (const scenario of scenarios) {
    const branch = `cp-0019-sandbox-replay/${runId}/${scenario.id}`;
    createBranch(repository, base, branch);
    const head = changeDefinition(repository, branch, runId, scenario.id, "initial");
    const pull = createReplayPull(repository, base, branch, scenario.id, runId);
    state.pull_requests[scenario.id] = { ...scenarioRun(pull, scenario.id), head_sha: head };
    saveState(state);
  }

  for (const id of ["native-approval", "reply-approval"]) {
    const entry = scenarioState(state, id);
    entry.requests = await waitForRequests(repository, requestNeeds(entry.number), state, options);
    saveState(state);
  }

  {
    const entry = scenarioState(state, "stale-edit");
    const historical = await waitForRequests(repository, requestNeeds(entry.number), state, options);
    entry.requests = historical;
    entry.historical_evaluation_id = historical.at(-1).evaluation_id;
    entry.historical_head_sha = entry.head_sha;
    saveState(state);
    const newHead = changeDefinition(repository, entry.branch, runId, "stale-edit", "edited");
    entry.head_sha = newHead;
    const excluded = new Set(historical.map(({ id }) => String(id)));
    const current = await waitForRequests(repository, requestNeeds(entry.number), state, options, excluded);
    entry.requests_after_edit = current;
    entry.current_evaluation_id = current.at(-1).evaluation_id;
    if (entry.current_evaluation_id === entry.historical_evaluation_id) {
      fail("the stale-edit scenario did not produce a new evaluation ID");
    }
    saveState(state);
  }

  {
    const entry = scenarioState(state, "ambiguous-reply");
    entry.requests = await waitForRequests(repository, requestNeeds(entry.number, 2, true), state, options);
    saveState(state);
  }

  for (const id of ["ready", "draft", "close"]) {
    const entry = scenarioState(state, id);
    const before = get(`/repos/${repository}/pulls/${entry.number}`);
    const response = transitionPull(repository, entry.number, id);
    entry.lifecycle_observation = {
      requested_at: new Date().toISOString(),
      action: id,
      before,
      command_output: response.stdout.trim(),
    };
    entry.lifecycle_observation.after = get(`/repos/${repository}/pulls/${entry.number}`);
    saveState(state);
  }
  state.completed_phases.push("author");
  saveState(state);
  process.stdout.write(`Author phase complete for ${repository}. Run ID: ${runId}\n`);
}

function workflowRuns(repository, since) {
  const result = get(page(`/repos/${repository}/actions/runs?created=${encodeURIComponent(">=" + since)}`));
  if (!Array.isArray(result?.workflow_runs)) fail("GitHub did not return workflow runs");
  return result.workflow_runs.filter((run) => Date.parse(run.created_at) >= Date.parse(since));
}

function fullRun(repository, id) {
  const run = get(`/repos/${repository}/actions/runs/${id}`);
  if (!run || !run.id) fail(`workflow run ${id} was not returned`);
  return run;
}

function downloadDecisionPayload(repository, run) {
  const directory = mkdtempSync(path.join(tmpdir(), "tenet-cp19-artifact-"));
  try {
    command([
      "run",
      "download",
      String(run.id),
      "--repo",
      repository,
      "--name",
      "tenet-decision-event",
      "--dir",
      directory,
    ]);
    const find = (current) => {
      for (const name of readdirSync(current, { withFileTypes: true })) {
        const filename = path.join(current, name.name);
        if (name.isDirectory()) {
          const nested = find(filename);
          if (nested) return nested;
        } else if (name.name === "tenet-decision-event.json") return filename;
      }
      return null;
    };
    const payload = find(directory);
    if (!payload) fail(`workflow run ${run.id} did not contain tenet-decision-event.json`);
    return JSON.parse(readFileSync(payload, "utf8"));
  } finally {
    rmSync(directory, { recursive: true });
  }
}

function payloadPullNumber(payload) {
  if (Number.isSafeInteger(payload?.pull_request?.number)) return payload.pull_request.number;
  if (Number.isSafeInteger(payload?.issue?.number)) return payload.issue.number;
  return null;
}

async function locateWorkflowRuns(repository, state, options) {
  const decisionNumbers = Object.fromEntries([
    "native-approval",
    "reply-approval",
    "stale-edit",
    "ambiguous-reply",
  ].map((id) => [scenarioState(state, id).number, id]));
  return waitFor("all seven workflow deliveries", async () => {
    const runs = workflowRuns(repository, state.started_at).filter((run) => run.status === "completed");
    const decision = [];
    for (const run of runs.filter((candidate) =>
      candidate.name === "Tenet decision capture" && candidate.conclusion === "success" &&
      (candidate.event === "pull_request_review" || candidate.event === "issue_comment"))) {
      let payload;
      try {
        payload = downloadDecisionPayload(repository, run);
      } catch {
        continue;
      }
      const scenario = decisionNumbers[payloadPullNumber(payload)];
      if (scenario) decision.push({ scenario, run, payload });
    }
    const selectedDecision = new Map();
    for (const id of Object.keys(decisionNumbers).map((number) => decisionNumbers[number])) {
      const matches = decision.filter((entry) => entry.scenario === id)
        .sort((left, right) => Date.parse(right.run.created_at) - Date.parse(left.run.created_at));
      if (matches.length) selectedDecision.set(id, matches[0]);
    }
    const lifecycle = new Map();
    for (const id of ["ready", "draft", "close"]) {
      const entry = scenarioState(state, id);
      const match = runs.filter((run) =>
        run.name === "Tenet recorder" && run.event === "pull_request_target" && run.head_sha === entry.head_sha)
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))[0];
      if (match) lifecycle.set(id, match);
    }
    const completedRecorders = runs.filter((run) =>
      run.name === "Tenet recorder" && run.event === "workflow_run" && run.status === "completed");
    return selectedDecision.size === 4 && lifecycle.size === 3 && completedRecorders.length >= 4
      ? { decision: selectedDecision, lifecycle, all: runs }
      : null;
  }, options);
}

function recordsSnapshot(repository, state) {
  const ref = get(`/repos/${repository}/git/ref/tenet/records`);
  if (!/^[0-9a-f]{40,64}$/u.test(ref?.object?.sha ?? "")) fail("refs/tenet/records is missing");
  const tip = ref.object.sha;
  const tree = get(`/repos/${repository}/git/trees/${tip}?recursive=1`);
  if (!Array.isArray(tree?.tree) || tree.truncated === true) fail("the records tree is unavailable or truncated");
  const wantedPrefixes = scenarios.flatMap(({ id }) => {
    const entry = scenarioState(state, id);
    return [`observations/pr-${entry.number}/`, `proof/pr-${entry.number}/`, `works/pr-${entry.number}/`];
  }).concat(["decisions/"]);
  const files = {};
  for (const item of tree.tree) {
    if (item.type !== "blob" || !wantedPrefixes.some((prefix) => item.path.startsWith(prefix))) continue;
    const blob = get(`/repos/${repository}/git/blobs/${item.sha}`);
    if (blob.encoding !== "base64" || typeof blob.content !== "string") fail(`record blob ${item.path} is invalid`);
    files[item.path] = Buffer.from(blob.content.replaceAll("\n", ""), "base64").toString("utf8");
  }
  return { tip, files };
}

function stableRecordFiles(snapshot) {
  return Object.fromEntries(Object.entries(snapshot.files).filter(([filename]) =>
    filename.startsWith("decisions/") ||
    filename.startsWith("observations/pr-") ||
    filename.startsWith("works/pr-")));
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function trustEvidence(run, expectedPath, state) {
  const checks = {
    repository_matches: run.repository?.full_name === state.repository,
    workflow_path_matches: run.path === expectedPath,
    successful: run.conclusion === "success",
    positive_attempt: Number.isInteger(run.run_attempt) && run.run_attempt >= 1,
    head_present: /^[0-9a-f]{40,64}$/u.test(run.head_sha ?? ""),
  };
  return {
    schema_version: 1,
    kind: "trusted-token-evidence",
    run_id: String(run.id),
    run_attempt: run.run_attempt,
    run_number: run.run_number,
    event: run.event,
    workflow: run.name,
    path: run.path,
    actor: run.actor?.login ?? null,
    head_sha: run.head_sha,
    repository: run.repository?.full_name ?? null,
    conclusion: run.conclusion,
    checks,
    credential_material_captured: false,
    note: "This proves the trusted workflow delivery metadata; token bytes are intentionally not captured.",
  };
}

function assertTrustedRun(evidence) {
  const failed = Object.entries(evidence.checks).filter(([, value]) => value !== true).map(([name]) => name);
  if (failed.length) fail(`workflow run ${evidence.run_id} failed trusted delivery checks: ${failed.join(", ")}`);
}

function checkConclusions(repository, state) {
  const result = {};
  for (const scenario of scenarios) {
    const entry = scenarioState(state, scenario.id);
    const heads = [...new Set([entry.historical_head_sha, entry.head_sha].filter(Boolean))];
    const checkRuns = heads.map((head) => {
      const checks = get(page(`/repos/${repository}/commits/${head}/check-runs?filter=all`));
      return {
        head_sha: head,
        historical: head === entry.historical_head_sha,
        total_count: checks?.total_count ?? null,
        check_runs: Array.isArray(checks?.check_runs) ? checks.check_runs : [],
      };
    });
    result[scenario.id] = {
      number: entry.number,
      heads: checkRuns,
    };
  }
  return result;
}

function saveRunEvidence(directory, workflowEvidence, state) {
  const payloadDirectory = path.join(directory, "workflow-payloads");
  const tokenDirectory = path.join(directory, "trusted-token-evidence");
  for (const [id, selected] of workflowEvidence.decision) {
    writeJson(path.join(payloadDirectory, `${id}.json`), {
      schema_version: 1,
      source: "tenet-decision-capture-artifact",
      payload: selected.payload,
      workflow_run: fullRun(state.repository, selected.run.id),
    });
    const trust = trustEvidence(fullRun(state.repository, selected.run.id), expectedCaptureWorkflow, state);
    writeJson(path.join(tokenDirectory, `${id}.json`), trust);
    assertTrustedRun(trust);
  }
  for (const [id, run] of workflowEvidence.lifecycle) {
    const entry = scenarioState(state, id);
    writeJson(path.join(payloadDirectory, `${id}.json`), {
      schema_version: 1,
      source: "pull-request-target-run-metadata-and-snapshot",
      workflow_run: fullRun(state.repository, run.id),
      lifecycle_observation: entry.lifecycle_observation,
      pull_request: get(`/repos/${state.repository}/pulls/${entry.number}`),
    });
    const trust = trustEvidence(fullRun(state.repository, run.id), expectedRecorderWorkflow, state);
    writeJson(path.join(tokenDirectory, `${id}.json`), trust);
    assertTrustedRun(trust);
  }
  const recorderRuns = workflowEvidence.all.filter((run) =>
    run.name === "Tenet recorder" && run.status === "completed").map((run) =>
    trustEvidence(fullRun(state.repository, run.id), expectedRecorderWorkflow, state));
  writeJson(path.join(tokenDirectory, "recorder-runs.json"), {
    schema_version: 1,
    runs: recorderRuns,
  });
  for (const trust of recorderRuns) assertTrustedRun(trust);
}

function saveRecordEvidence(directory, snapshot, state, label) {
  const recordDirectory = path.join(directory, "decision-records", label);
  writeJson(path.join(recordDirectory, "index.json"), {
    schema_version: 1,
    tip: snapshot.tip,
    files: Object.keys(snapshot.files).sort(),
    pull_requests: Object.fromEntries(scenarios.map(({ id }) => [id, scenarioState(state, id).number])),
  });
  for (const [filename, content] of Object.entries(snapshot.files)) {
    const target = path.join(recordDirectory, filename.replaceAll("/", path.sep));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
}

function saveCheckEvidence(directory, conclusions) {
  writeJson(path.join(directory, "check-conclusions", "check-runs.json"), conclusions);
}

function rerun(repository, runId) {
  post(`/repos/${repository}/actions/runs/${runId}/rerun`, {});
}

async function waitForAttempts(repository, runs, options) {
  await waitFor("workflow reruns to complete", async () => {
    const current = runs.map(({ id, attempt }) => fullRun(repository, id, attempt));
    return current.every((run, index) =>
      run.status === "completed" && run.run_attempt > runs[index].attempt) ? current : null;
  }, options);
}

async function waitForRecorderRedeliveries(repository, state, baselineIds, expected, options) {
  return waitFor(`${expected} recorder redeliveries`, async () => {
    const runs = workflowRuns(repository, state.started_at).filter((run) =>
      run.name === "Tenet recorder" && run.event === "workflow_run" && run.status === "completed");
    const newRuns = runs.filter((run) => !baselineIds.has(run.id));
    return newRuns.length >= expected ? newRuns : null;
  }, options);
}

function compareSnapshots(before, after) {
  const left = stableRecordFiles(before);
  const right = stableRecordFiles(after);
  const names = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
  const added = names.filter((name) => !(name in left) && name in right);
  const removed = names.filter((name) => name in left && !(name in right));
  const changed = names.filter((name) => name in left && name in right && hash(left[name]) !== hash(right[name]));
  return {
    before_tip: before.tip,
    after_tip: after.tip,
    same_relevant_records: added.length === 0 && removed.length === 0 && changed.length === 0,
    added_paths: added,
    removed_paths: removed,
    changed_paths: changed,
  };
}

async function runApprover(options) {
  const state = loadState(options);
  const login = activeLogin();
  if (login === state.author_login) {
    fail(`the approver must differ from the author (${login}); use a second gh identity`);
  }
  state.approver_login = login;
  state.approver_started_at = new Date().toISOString();
  saveState(state);

  const native = scenarioState(state, "native-approval");
  const nativeReview = post(`/repos/${state.repository}/pulls/${native.number}/reviews`, {
    event: "APPROVE",
    commit_id: native.head_sha,
    body: `CP-0019 native-approval replay (${state.run_id}).`,
  });
  native.answer_source = { kind: "pull_request_review", id: nativeReview.id, submitted_at: nativeReview.submitted_at };

  const reply = scenarioState(state, "reply-approval");
  const replyComment = post(`/repos/${state.repository}/issues/${reply.number}/comments`, {
    body: `/tenet approve @${reply.requests.at(-1).evaluation_id}`,
  });
  reply.answer_source = { kind: "issue_comment", id: replyComment.id, created_at: replyComment.created_at };

  const stale = scenarioState(state, "stale-edit");
  const staleComment = post(`/repos/${state.repository}/issues/${stale.number}/comments`, {
    body: `/tenet approve @${stale.historical_evaluation_id}`,
  });
  stale.answer_source = { kind: "issue_comment", id: staleComment.id, created_at: staleComment.created_at };

  const ambiguous = scenarioState(state, "ambiguous-reply");
  const ambiguousComment = post(`/repos/${state.repository}/issues/${ambiguous.number}/comments`, {
    body: "/tenet approve",
  });
  ambiguous.answer_source = { kind: "issue_comment", id: ambiguousComment.id, created_at: ambiguousComment.created_at };
  saveState(state);

  const workflowEvidence = await locateWorkflowRuns(state.repository, state, options);
  const directory = runDirectory(state.run_id);
  saveRunEvidence(directory, workflowEvidence, state);
  const before = recordsSnapshot(state.repository, state);
  saveRecordEvidence(directory, before, state, "before-redelivery");
  const conclusions = checkConclusions(state.repository, state);
  saveCheckEvidence(directory, conclusions);

  const initialRuns = [
    ...[...workflowEvidence.decision.values()].map(({ run }) => fullRun(state.repository, run.id)),
    ...[...workflowEvidence.lifecycle.values()].map((run) => fullRun(state.repository, run.id)),
  ];
  const recorderBaseline = new Set(workflowRuns(state.repository, state.started_at).filter((run) =>
    run.name === "Tenet recorder" && run.event === "workflow_run" && run.status === "completed").map(({ id }) => id));
  for (const run of initialRuns) rerun(state.repository, run.id);
  await waitForAttempts(state.repository, initialRuns.map((run) => ({ id: run.id, attempt: run.run_attempt })), options);
  const recorderRedeliveries = await waitForRecorderRedeliveries(
    state.repository, state, recorderBaseline, 4, options,
  );

  const after = recordsSnapshot(state.repository, state);
  saveRecordEvidence(directory, after, state, "after-redelivery");
  const comparison = compareSnapshots(before, after);
  const redelivery = {
    schema_version: 1,
    rerun_workflows: initialRuns.map((run) => ({
      scenario: [...workflowEvidence.decision].find(([, value]) => value.run.id === run.id)?.[0] ??
        [...workflowEvidence.lifecycle].find(([, value]) => value.id === run.id)?.[0] ?? null,
      run_id: String(run.id),
      initial_attempt: run.run_attempt,
      observed_attempt: fullRun(state.repository, run.id).run_attempt,
      trusted_token: trustEvidence(
        fullRun(state.repository, run.id),
        [...workflowEvidence.decision.values()].some((value) => value.run.id === run.id)
          ? expectedCaptureWorkflow
          : expectedRecorderWorkflow,
        state,
      ),
    })),
    recorder_redeliveries: recorderRedeliveries.map((run) =>
      trustEvidence(fullRun(state.repository, run.id), expectedRecorderWorkflow, state)),
    records: comparison,
  };
  writeJson(path.join(directory, "redelivery-results", "result.json"), redelivery);
  state.completed_phases.push("approver");
  state.evidence = {
    saved_at: new Date().toISOString(),
    categories: evidenceCategories,
    records_tip_before: before.tip,
    records_tip_after: after.tip,
    exact_redelivery: comparison.same_relevant_records,
  };
  saveState(state);
  if (!comparison.same_relevant_records) {
    fail(`redelivery changed relevant records: ${[...comparison.added_paths, ...comparison.changed_paths,
      ...comparison.removed_paths].join(", ")}`);
  }
  process.stdout.write(
    `Approver phase complete for ${state.repository}. Evidence: ${directory}\n` +
    `Exact decision/lifecycle redelivery: ${comparison.same_relevant_records ? "yes" : "no"}\n`,
  );
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(help() + "\n");
    return;
  }
  if (options.dryRun) {
    process.stdout.write(renderDryRun(options));
    return;
  }
  validateOptions(options);
  if (options.identity === "author") await runAuthor(options);
  else await runApprover(options);
}

const invoked = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invoked) {
  main().catch((error) => {
    process.stderr.write(`CP-0019 replay failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
