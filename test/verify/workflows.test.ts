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
    "pull-requests": "read",
    actions: "read",
    "id-token": "write",
    attestations: "write",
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
  assert.throws(() => recorderEvent({ repository: { full_name: "elsewhere/project" } },
    { GITHUB_REPOSITORY: "fixture/project" }), /repository differs/);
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
