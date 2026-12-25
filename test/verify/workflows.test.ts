import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const get = (name: string) => readFileSync(`kit/workflows/${name}.yml`, "utf8");

test("workflow templates keep the producer read-only, record from the default branch, and install by the target digest", () => {
  const producer = parse(get("tenet-tests"));
  const recorder = parse(get("tenet"));
  const existing = parse(get("existing-ci-step"));
  assert.deepEqual(producer.permissions, { contents: "read" });
  assert.deepEqual(recorder.permissions, {
    contents: "write",
    checks: "write",
    issues: "write",
    "pull-requests": "read",
    actions: "read",
  });
  assert.deepEqual(producer.on.merge_group.types, ["checks_requested"]);
  assert.equal(recorder.jobs.record.steps[0].with.ref, `\${{ github.event.repository.default_branch }}`);
  assert.deepEqual(recorder.on.pull_request_target.types, ["edited", "ready_for_review", "converted_to_draft", "closed"]);
  const seal = producer.jobs.test.steps.find((step: { name?: string }) => step.name === "Run contracted checks");
  assert.equal(seal.env.TENET_SEALED, "1");
  const record = recorder.jobs.record.steps.find((step: { name?: string }) => step.name === "Record CI proof");
  assert.ok(record.env.TENET_SIGNING_KEY);
  assert.ok(record.env.TENET_SIGNING_BACKEND);
  assert.equal(existing[2].env.TENET_TEST_OUTCOME, `\${{ steps.<id>.outcome }}`);
  assert.match(existing.at(-1).with.name, /strategy\.job-index/);
  for (const steps of [producer.jobs.test.steps, recorder.jobs.record.steps, existing]) {
    for (const step of steps) {
      if (step.uses) assert.match(step.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/);
      if (step.run) assert.ok(!step.run.includes("${{ github.event."));
    }
    const installer = steps.find((step: { name?: string }) => step.name === "Install Tenet from the target lock").run;
    assert.match(installer, /createHash\("sha512"\)/);
    assert.match(installer, /actual !== lock.integrity/);
    assert.ok(installer.indexOf("actual !== lock.integrity") < installer.indexOf('npm("install"'));
    const code = installer.split("\n").slice(1, -2).join("\n");
    const checked = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: code, encoding: "utf8" });
    assert.equal(checked.status, 0, checked.stderr);
  }
});

test("this repository publishes successful main CI to the records ref with an approval gate", () => {
  const records = parse(readFileSync(".github/workflows/tenet.yml", "utf8"));
  const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const policy = parse(readFileSync("tenet.yaml", "utf8"));
  assert.deepEqual(records.on.workflow_run, {
    workflows: ["CI"],
    types: ["completed"],
  });
  assert.deepEqual(records.permissions, {
    contents: "write",
    actions: "read",
    "pull-requests": "read",
  });
  assert.match(records.jobs.record.if, /head_repository\.full_name == github\.repository/);
  assert.match(records.jobs.record.if, /conclusion == 'success'/);
  assert.match(records.jobs.record.if, /workflow_run\.event == 'push'/);
  assert.match(records.jobs.record.if, /head_branch == github\.event\.repository\.default_branch/);
  assert.match(records.concurrency.group, /workflow_run\.id/);
  assert.equal(records.concurrency["cancel-in-progress"], false);
  const checkout = records.jobs.record.steps.find((step: { uses?: string }) =>
    step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, `\${{ github.event.workflow_run.head_sha }}`);
  assert.equal(checkout.with["fetch-depth"], 0);
  const writer = records.jobs.record.steps.find((step: { name?: string }) =>
    step.name === "Record CI proof");
  assert.equal(writer.run, "node dist/cli.js verify --record");
  assert.equal(writer["continue-on-error"], undefined);
  assert.equal(writer.env.TENET_GITHUB_TOKEN, `\${{ github.token }}`);
  assert.equal(writer.env.TENET_RECORDS_ONLY, "1");
  assert.ok(writer.env.TENET_SIGNING_BACKEND);
  assert.ok(writer.env.TENET_SIGNING_KEY);
  assert.ok(writer.env.TENET_SIGNING_KEY_ID);
  for (const step of records.jobs.record.steps) {
    if (step.uses) assert.match(step.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/);
  }
  const producer = ci.jobs.verify.steps.find((step: { name?: string }) =>
    step.name === "Generate Tenet verification bundle");
  const bundle = ci.jobs.verify.steps.find((step: { name?: string }) =>
    step.name === "Upload Tenet verification bundle");
  assert.match(producer.if, /github\.event_name == 'pull_request'/);
  assert.match(producer.if, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(producer.if, /github\.event_name == 'push'/);
  assert.equal(producer.run, "node dist/cli.js verify --run-checks");
  assert.equal(producer.env.TENET_SEALED, "1");
  assert.equal(producer["continue-on-error"], undefined);
  assert.equal(bundle["continue-on-error"], undefined);
  assert.match(bundle.if, /success\(\)/);
  assert.match(bundle.if, /steps\.tenet-bundle\.outcome == 'success'/);
  assert.equal(bundle.with.name, "tenet-bundle-verify-0");
  assert.equal(bundle.with.path, "tenet-bundle/");
  assert.equal(policy.ci.test_workflow, ".github/workflows/ci.yml");
});

test("historical backfill is dispatch-only, trusted-main, and dry-run by default", () => {
  const workflow = parse(readFileSync(".github/workflows/tenet-backfill.yml", "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.default, true);
  assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.type, "boolean");
  assert.equal(workflow.on.workflow_dispatch.inputs.test_workflow.default, "CI");
  assert.deepEqual(workflow.permissions, {
    contents: "write",
    actions: "read",
    "pull-requests": "read",
  });
  assert.match(workflow.jobs.backfill.if, /github\.ref == format\('refs\/heads\/\{0\}'/);
  assert.equal(workflow.concurrency.group, "tenet-records");
  assert.equal(workflow.concurrency["cancel-in-progress"], false);
  const checkout = workflow.jobs.backfill.steps.find((step: { uses?: string }) =>
    step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, `\${{ github.event.repository.default_branch }}`);
  const run = workflow.jobs.backfill.steps.find((step: { name?: string }) =>
    step.name === "Validate or write historical proof");
  assert.equal(run.run, "node scripts/backfill-records.mjs");
  assert.equal(run.env.TENET_GITHUB_TOKEN, `\${{ github.token }}`);
  assert.equal(run.env.TENET_BACKFILL_DRY_RUN, `\${{ inputs.dry_run }}`);
  assert.equal(run.env.TENET_BACKFILL_WORKFLOW, `\${{ inputs.test_workflow }}`);
  assert.equal(run.env.TENET_TRUSTED_REF, "refs/heads/${{ github.event.repository.default_branch }}");
  for (const step of workflow.jobs.backfill.steps) {
    if (step.uses) assert.match(step.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/);
  }
});

test("verify is registered with mutually exclusive flags and reads only the CI event for recorder input", async () => {
  const { run } = await import("../../dist/cli.js");
  const { recorderEvent } = await import("../../dist/commands/verify.js");
  const writes: string[] = [];
  const exit = await run(["--json", "verify", "--bundle", "--record"], {
    stdout: { write: (chunk: string) => writes.push(chunk) }, checkEnvironment: false,
  });
  assert.equal(exit, 2);
  assert.match(JSON.parse(writes.join("")).errors[0].message, /choose exactly one/);
  assert.deepEqual(recorderEvent({ action: "edited", repository: { full_name: "fixture/project" }, number: 3 },
    { GITHUB_REPOSITORY: "fixture/project", GITHUB_EVENT_NAME: "pull_request_target" }),
  { kind: "edited", repository: "fixture/project", number: 3 });
  const completed = recorderEvent({ action: "completed",
    repository: { full_name: "fixture/project", default_branch: "main" },
    workflow_run: { id: 42, run_attempt: 1, name: "CI", event: "push", head_sha: "a".repeat(40),
      head_branch: "main", run_started_at: "2026-12-11T12:00:00Z",
      repository: { full_name: "fixture/project", default_branch: "main" },
      pull_requests: [] } },
    { GITHUB_REPOSITORY: "fixture/project", GITHUB_EVENT_NAME: "workflow_run" });
  assert.equal(completed.kind === "workflow_run" && completed.run.branch, "main");
  assert.equal(completed.kind === "workflow_run" && completed.run.default_branch, "main");
  assert.equal(completed.kind === "workflow_run" && completed.run.event, "push");
  assert.throws(() => recorderEvent({ action: "completed",
    repository: { full_name: "fixture/project", default_branch: "main" },
    workflow_run: { id: 43, run_attempt: 1, name: "CI", event: "workflow_dispatch", head_sha: "a".repeat(40),
      head_branch: "main", run_started_at: "2026-12-11T12:00:00Z",
      repository: { full_name: "fixture/project", default_branch: "main" }, pull_requests: [] } },
    { GITHUB_REPOSITORY: "fixture/project", GITHUB_EVENT_NAME: "workflow_run" }),
  /pull request or push/);
  assert.throws(() => recorderEvent({ repository: { full_name: "elsewhere/project" } },
    { GITHUB_REPOSITORY: "fixture/project" }), /repository differs/);
});

test("producer binds pull-request merge commits and merge-group candidates separately", async (t) => {
  const { tmpRepo } = await import("../helpers/tmpRepo.ts");
  const { producerOptions } = await import("../../dist/commands/verify.js");
  const repo = await tmpRepo("producer-candidates");
  t.after(repo.cleanup);
  await repo.write("base.txt", "base\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("head.txt", "head\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "pull-request head"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("candidate.txt", "candidate\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "merge candidate"]);
  const candidate = repo.git(["rev-parse", "HEAD"]).trim();
  const common = {
    GITHUB_REPOSITORY: "fixture/project",
    GITHUB_SHA: candidate,
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_WORKFLOW: "Tenet tests",
    GITHUB_JOB: "test",
  };
  const pull = await producerOptions({
    repository: { full_name: "fixture/project" },
    number: 7,
    pull_request: { head: { sha: head }, base: { sha: base } },
  }, { ...common, GITHUB_EVENT_NAME: "pull_request" }, repo.path);
  assert.deepEqual(pull.tested, { commit: candidate, kind: "merge-candidate", head, base });
  assert.equal(pull.candidate_ref, undefined);

  const group = await producerOptions({
    repository: { full_name: "fixture/project" },
    merge_group: {
      head_sha: candidate,
      base_sha: base,
      head_ref: "refs/heads/gh-readonly-queue/main/pr-7",
      member_work: ["pr-7"],
    },
  }, { ...common, GITHUB_EVENT_NAME: "merge_group" }, repo.path);
  assert.equal(group.tested.kind, "merge-candidate");
  assert.equal(group.candidate_ref, "refs/heads/gh-readonly-queue/main/pr-7");
  assert.deepEqual(group.member_work, ["pr-7"]);
  assert.ok(group.candidate_id);
});

test("workflow bootstrap reads merge-group target locks from base_sha", () => {
  const producer = get("tenet-tests");
  const existing = get("existing-ci-step");
  assert.match(producer, /event\.merge_group\?\.base_sha/);
  assert.match(existing, /event\.merge_group\?\.base_sha/);
});

test("[CP-0019] decision capture is read-only and recorder consumes only its named artifact", () => {
  const capture = parse(get("tenet-decision-capture"));
  const recorder = parse(get("tenet"));
  assert.deepEqual(capture.permissions, { contents: "read" });
  assert.deepEqual(capture.on.pull_request_review.types, ["submitted", "edited", "dismissed"]);
  assert.deepEqual(capture.on.issue_comment.types, ["created", "edited"]);
  assert.deepEqual(capture.jobs.capture.steps.map((step) => step.name ?? step.uses.split("@")[0]), [
    "Copy the forge event", "actions/upload-artifact",
  ]);
  assert.ok(recorder.on.workflow_run.workflows.includes("Tenet decision capture"));
  const download = recorder.jobs.record.steps.find((step) => step.name === "Read the decision capture");
  assert.match(download.uses, /^actions\/download-artifact@[a-f0-9]{40}$/);
  assert.match(download.if, /Tenet decision capture/);
  assert.equal(download.with.name, "tenet-decision-event");
});

test("[CP-0019] GitHub init installs and tracks the capture and recorder workflows", async (t) => {
  const { tmpRepo } = await import("../helpers/tmpRepo.ts");
  const { init } = await import("../../dist/install/init.js");
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const repo = await tmpRepo("decision-install");
  t.after(repo.cleanup);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/decision-install.git"]);
  repo.git(["commit", "--allow-empty", "-qm", "base"]);
  const result = await init({
    cwd: repo.path, yes: true,
    environment: { registry: { package: "@vedprakash-m/tenet", releases: {
      [version]: { integrity: "sha512-" + "A".repeat(86) + "==" },
    } } },
  });
  const capturePath = ".github/workflows/tenet-decision-capture.yml";
  assert.ok(result.wrote.created.includes(capturePath));
  assert.equal(readFileSync(repo.path + "/" + capturePath, "utf8"), get("tenet-decision-capture").replaceAll("\r\n", "\n"));
  const manifest = JSON.parse(readFileSync(repo.path + "/.tenet/manifest.json", "utf8"));
  assert.ok(manifest.created.some(({ path }) => path === capturePath));
  const recorder = parse(readFileSync(repo.path + "/.github/workflows/tenet.yml", "utf8"));
  assert.ok(recorder.on.workflow_run.workflows.includes("Tenet decision capture"));
});

test("repository CI never cancels a default-branch run, so records can publish after every merge", () => {
  const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  assert.equal(ci.concurrency.group, "ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}");
  assert.equal(ci.concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}");
});

test("sealed Ubuntu CI fetches history before producing advisory health reports", () => {
  const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const steps = ci.jobs.verify.steps;
  const checkout = steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/checkout@"));
  const producer = steps.find((step: { name?: string }) => step.name === "Generate Tenet verification bundle");
  const uploader = steps.find((step: { name?: string }) => step.name === "Upload Tenet verification bundle");
  assert.equal(checkout.with["fetch-depth"], 0);
  assert.ok(steps.indexOf(checkout) < steps.indexOf(producer));
  assert.ok(steps.indexOf(producer) < steps.indexOf(uploader));
  assert.equal(producer.env.TENET_SEALED, "1");
  assert.equal(producer["continue-on-error"], undefined);
  const policy = parse(readFileSync("tenet.yaml", "utf8"));
  for (const name of ["coverage", "complexity", "architecture"]) {
    assert.equal(policy.checks[name].report_path, `.tenet/health/${name}-report.json`);
    assert.equal(policy.checks[name].report, "tenet-health-json");
  }
  for (const indicator of Object.values(policy.health.indicators) as Array<{ mode: string }>) {
    assert.equal(indicator.mode, "advise");
  }
});
