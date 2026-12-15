import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const decisions = "tenet/packets/CP-0019-decisions";
const plan = "tenet/specs/plan/0.3.1.md";
const read = (filename) => readFile(path.join(root, filename), "utf8");

function runNode(script, args) {
  return execFileSync(process.execPath, [script, ...args], {
    cwd: root, encoding: "utf8", timeout: 30_000, windowsHide: true,
  });
}

async function workflowExample(filename, workflowName) {
  const source = (await read(filename)).replaceAll("\r\n", "\n");
  for (const [, block] of source.matchAll(/^[ \t]*```yaml\n([\s\S]*?)^[ \t]*```/gm)) {
    const lines = block.trimEnd().split("\n");
    const indent = lines[0].match(/^ */)[0].length;
    const workflow = parse(lines.map((line) => line.slice(indent)).join("\n"));
    if (workflow?.name === workflowName) return workflow;
  }
  throw new Error(`Missing ${workflowName} in ${filename}`);
}

for (const identity of ["author", "approver"]) {
  const output = runNode(`${decisions}/replay-sandbox.mjs`, [
    "--identity", identity, "--repo", "vedprakash-m/tenet-sandbox", "--dry-run",
  ]);
  assert.match(output, /DRY RUN: no gh command/);
  assert.ok(output.includes(`Identity phase: ${identity}`));
}
console.log("Gate 1: both decision drivers passed the dry run.");

const tests = parse(await read("kit/workflows/tenet-tests.yml"));
const recorder = parse(await read("kit/workflows/tenet.yml"));
assert.ok(tests.on.pull_request.types.includes("opened"));
assert.ok(recorder.on.workflow_run.types.includes("completed"));
assert.ok(recorder.on.workflow_run.workflows.includes("<test workflow name>"));
console.log("Gate 2: fork test and recorder delivery entry points are present.");

const replay = await workflowExample(`${decisions}/sandbox-replay-runbook.md`, "Force Tenet replay check");
assert.deepEqual(replay.on.workflow_dispatch.inputs.conclusion.options, ["neutral", "failure"]);
assert.equal(replay.on.workflow_dispatch.inputs.head_sha.required, true);
assert.equal(replay.permissions.checks, "write");
assert.match(replay.jobs["replay-check"].steps[0].run, /name='Tenet replay'/);
console.log("Gate 3: the required-check workflow declares both results for an explicit head.");

const sigstore = await workflowExample(plan, "Tenet Sigstore probe");
assert.deepEqual(sigstore.permissions, { contents: "read", "id-token": "write", attestations: "write" });
assert.ok(sigstore.jobs.probe.steps.some((step) => step.with?.["subject-path"] === "sigstore-receipt.json"));
const temp = await mkdtemp(path.join(os.tmpdir(), "tenet-preflight-031-"));
try {
  const receiptPath = path.join(temp, "receipt.json");
  const repository = "example/synthetic";
  const commit = "a".repeat(40);
  const runId = "dry-run";
  runNode(fileURLToPath(new URL("./sigstore-probe.mjs", import.meta.url)), [
    "build", "--repo", repository, "--commit", commit, "--run-id", runId, "--output", receiptPath,
  ]);
  const digest = createHash("sha256").update(JSON.stringify({ commit, repository, run_id: runId })).digest("hex");
  const receipt = { commit, id: `sigstore-probe-${commit}`, repository, run_id: runId,
    schema_version: 1, subject_digest: `sha256:${digest}` };
  assert.equal(await readFile(receiptPath, "utf8"), `${JSON.stringify(receipt)}\n`);
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log("Gate 4: the sandbox workflow and synthetic canonical receipt passed local checks.");

assert.ok(tests.on.merge_group.types.includes("checks_requested"));
console.log("Gate 5: the shipped test workflow accepts candidate deliveries.");
console.log("No live forge request ran. All five observations remain pending provisioning and live evidence.");
