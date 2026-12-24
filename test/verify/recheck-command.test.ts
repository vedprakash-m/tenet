import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { chmod, readFile, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fakeTty } from "../helpers/fakeTty.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { packageVersion } from "../helpers/packageVersion.ts";

const repository = "fixture/checkout";
const at = "2026-12-24T09:00:00Z";

/** A ZIP with stored entries, as an artifact download gives one. */
function zip(files: Array<[string, Buffer]>): Buffer {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of files) {
    const filename = Buffer.from(name);
    const entry = Buffer.alloc(30);
    entry.writeUInt32LE(0x04034b50);
    entry.writeUInt32LE(bytes.length, 18);
    entry.writeUInt32LE(bytes.length, 22);
    entry.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    local.push(entry, filename, bytes);
    directory.push(central, filename);
    offset += entry.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, end]);
}

test("[CP-0032] a definition approval at verify is evaluated again with the recorder's signing key", async (t) => {
  const { sha256 } = await import("../../dist/core/hash.js");
  const { GitRecords, retainDecisionPresentation, retainDecisionRequest } = await import("../../dist/verify/records.js");
  const { makeRequest } = await import("../../dist/verify/decisions.js");
  const origin = await tmpRepo("recheck-origin");
  const repo = await tmpRepo("recheck-checkout");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["remote", "add", "origin", path.join(origin.path, "remote.git")]);
  await repo.write("tenet.yaml", ["standard: 0.1.1", "level: verify", "owners: [{id: ann, name: Ann, forge_accounts: [ann]}]",
    "paths: {records: tenet}", "specs: {id_prefix: R}", "checks:", "  unit: {run: 'node -e 0', report: junit, report_from: stdout}", ""].join("\n"));
  const { loadKit } = await import("../../dist/policy/kit.js");
  const { loadPolicy } = await import("../../dist/policy/index.js");
  const kit = await loadKit(await loadPolicy({ cwd: repo.path }));
  await repo.write("tenet.lock", ["schema_version: 1", "package: '@vedprakash-m/tenet'", `version: ${packageVersion}`,
    `integrity: sha512-${"A".repeat(86)}==`, `kit_sha256: ${kit.sha256}`, ""].join("\n"));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("services/a.ts", "export const value = 1;\n");
  // Everything the pull request could ask a computer to run writes this file.
  const ran = path.join(origin.path, "ran");
  const mark = `node -e "require('fs').writeFileSync('${ran.replaceAll("\\", "/")}','')"`;
  await repo.write("tenet.yaml", (await readFile(path.join(repo.path, "tenet.yaml"), "utf8"))
    .replace("run: 'node -e 0'", `setup: [${JSON.stringify(mark)}], run: ${JSON.stringify(mark)}`));
  await repo.write("package.json", JSON.stringify({ scripts: { preinstall: mark, postinstall: mark, prepare: mark } }));
  await repo.write(".githooks/post-checkout", `#!/bin/sh\n${mark}\n`);
  await repo.write(".gitattributes", "*.ts filter=mark\n");
  repo.git(["add", "services", "tenet.yaml", "package.json", ".githooks", ".gitattributes"]);
  repo.git(["commit", "-qm", "change"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["push", "--quiet", "origin", `${base}:refs/heads/main`, `${head}:refs/pull/1/head`, `${head}:refs/pull/1/merge`]);
  repo.git(["checkout", "-q", "--detach", base]);
  // A hook of the recorder's own checkout must not run for the tested revision either.
  await repo.write(".git/hooks/post-checkout", `#!/bin/sh\n${mark}\n`);
  await chmod(path.join(repo.path, ".git/hooks/post-checkout"), 0o755);

  const report = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const artifact = zip([["bundle.json", Buffer.from(JSON.stringify({ schema_version: 1, "x-repository": repository,
    run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { commit: head, head, base, kind: "head" },
    checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", inputs: [], report_sha256: sha256(report) }] }))],
    ["unit.xml", report]]);
  const full = { full_name: repository };
  const testRun = { id: 42, run_attempt: 1, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml", head_sha: head,
    run_started_at: at, event: "pull_request", conclusion: "success", repository: full, pull_requests: [{ number: 1 }] };
  const captureRun = { id: 77, run_attempt: 1, name: "Tenet decision capture", path: ".github/workflows/tenet-decision-capture.yml",
    head_sha: base, run_started_at: "2026-12-24T09:30:00Z", event: "issue_comment", conclusion: "success", repository: full,
    actor: { login: "ann" }, pull_requests: [] };
  let comment: Record<string, unknown> = {};
  const published: Array<{ conclusion: string; output: { summary: string } }> = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    const route = url.pathname.replace(`/repos/${repository}`, "");
    if (route === "/pulls/1") return Response.json({ number: 1, head: { sha: head }, base: { sha: base }, state: "open",
      body: "## Acceptance\n- [AB-1] passes\n", user: { login: "someone" }, created_at: at });
    if (route === "/pulls/1/commits") return Response.json([{ author: { login: "someone" }, committer: { login: "someone" } }]);
    if (route === "/pulls/1/reviews") return Response.json([]);
    if (route === "/actions/runs/77") return Response.json(captureRun);
    if (route === "/actions/runs") return Response.json({ workflow_runs: [testRun] });
    if (route === "/actions/runs/42/artifacts") return Response.json({ artifacts: [{ id: 2, name: "tenet-bundle-test-0",
      size_in_bytes: artifact.length, expired: false, created_at: at }] });
    if (route === "/actions/artifacts/2/zip") return new Response(new Uint8Array(artifact));
    if (route === "/issues/comments/9") return Response.json(comment);
    if (route === "/issues/1/comments") return Response.json({ id: 5, created_at: at }, { status: 201 });
    if (route.endsWith("/check-runs") && options.method === "GET") return Response.json({ check_runs: [] });
    if (route === "/check-runs") { published.push(JSON.parse(String(options.body))); return Response.json({}, { status: 201 }); }
    return Response.json({}, { status: 404 });
  });
  const key = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const environment: Record<string, string> = { GITHUB_API_URL: "https://forge.invalid", GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_REPOSITORY: repository, TENET_GITHUB_TOKEN: "fixture-token", TENET_SIGNING_KEY: key, TENET_SIGNING_KEY_ID: "fixture",
    GITHUB_EVENT_PATH: path.join(repo.path, "event.json"), TENET_DECISION_CAPTURE_PATH: path.join(repo.path, "capture.json") };
  for (const [name, value] of Object.entries(environment)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  const { run } = await import("../../dist/cli.js");
  const recorder = async (workflow: unknown) => {
    await repo.write("event.json", JSON.stringify({ action: "completed", repository: full, workflow_run: workflow }));
    const io = fakeTty();
    const exit = await run(["--json", "verify", "--record"], { cwd: repo.path, ...io, checkEnvironment: false });
    return { exit, stdout: io.stdout.text };
  };

  const first = await recorder(testRun);
  assert.equal(published.length, 1, first.stdout);
  const evaluation = JSON.parse(first.stdout).result.evaluation_id as string;
  assert.doesNotMatch(published[0]!.output.summary, /unsigned/u);
  assert.doesNotMatch(published[0]!.output.summary, /unavailable|report missing/u);

  const store = new GitRecords(repo.path);
  const request = makeRequest({ repository, work: "pr-1", target: "CP-1234", subject: { kind: "change", digest: "sha256:" + "d".repeat(64) },
    decision_kind: "approve", decision_name: "approve-definition", definition_digest: "sha256:" + "d".repeat(64),
    criteria_digest: "sha256:" + "c".repeat(64), question: "Approve?", choices: [{ id: "3", label: "Approve" }],
    evaluation_id: evaluation, policy_revision: "sha1:" + base, allowed_actors: ["ann"], expires_at: "2030-01-01T00:00:00Z" });
  assert.equal(await retainDecisionRequest(store, request, async () => {}), true);
  assert.equal(await retainDecisionPresentation(store, request, { request_id: request.request_id, repository, work: "pr-1",
    evaluation_id: evaluation, commit: head, presented_at: at, visible_source_id: "4",
    proof: { owners: [{ id: "ann", forge_accounts: ["ann"] }], level: "verify", pr_author: "someone", minimum_strength: "forge-verified" },
  }, async () => {}), true);
  const body = `/tenet approve @${evaluation}`;
  comment = { id: 9, user: { login: "ann" }, created_at: "2026-12-24T09:30:00Z", updated_at: "2026-12-24T09:30:00Z", body,
    issue_url: `https://forge.invalid/repos/${repository}/issues/1` };
  await repo.write("capture.json", JSON.stringify({ action: "created", repository: full,
    issue: { number: 1, pull_request: {} }, comment }));
  const answered = await recorder(captureRun);
  assert.equal(JSON.parse(answered.stdout).result?.decision?.kind, "approve", answered.stdout);
  assert.equal(published.length, 2);
  assert.doesNotMatch(published[1]!.output.summary, /unsigned|not kept/u);
  // The job that holds the signing key read the pull request and ran none of it.
  await assert.rejects(stat(ran), { code: "ENOENT" });
});
