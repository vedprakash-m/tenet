import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fakeTty } from "../helpers/fakeTty.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const repository = "fixture/checkout";
const at = "2026-12-24T09:00:00Z";

test("[AB-1] the capture workflow cannot claim merge-group results", async () => {
  const { recorderEvent } = await import("../../dist/commands/verify.js");
  const event = { action: "completed", repository: { full_name: repository }, workflow_run: {
    id: 42, run_attempt: 1, name: "Tenet decision capture", head_sha: "a".repeat(40), run_started_at: at, event: "merge_group",
  } };
  assert.throws(() => recorderEvent(event, { GITHUB_EVENT_NAME: "workflow_run", GITHUB_REPOSITORY: repository }),
    /expected a pull request or push workflow run/);
});

function zip(files: Array<[string, Buffer]>): Buffer {
  const local: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [name, bytes] of files) {
    const filename = Buffer.from(name);
    const entry = Buffer.alloc(30);
    entry.writeUInt32LE(0x04034b50); entry.writeUInt32LE(bytes.length, 18); entry.writeUInt32LE(bytes.length, 22);
    entry.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    local.push(entry, filename, bytes); directory.push(central, filename);
    offset += entry.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, end]);
}

test("[AB-1] a real merge_group recorder command binds and publishes the candidate and keeps merge safety", async (t) => {
  const { sha256 } = await import("../../dist/core/hash.js");
  const { GitRecords } = await import("../../dist/verify/records.js");
  const { mergeGroupWork } = await import("../../dist/verify/merge-group.js");
  const { loadKit } = await import("../../dist/policy/kit.js");
  const { loadPolicy } = await import("../../dist/policy/index.js");
  const { run } = await import("../../dist/cli.js");
  const origin = await tmpRepo("merge-group-origin");
  const repo = await tmpRepo("merge-group-command");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["remote", "add", "origin", path.join(origin.path, "remote.git")]);
  await repo.write("tenet.yaml", JSON.stringify({
    standard: "0.1.1", level: "observe", paths: { records: "tenet" }, specs: { id_prefix: "R" },
    checks: { unit: { run: "fixture", report: "junit" } }, health: { indicators: {} },
    rules: { "health-ratchet": "enforce" },
  }));
  const kit = await loadKit(await loadPolicy({ cwd: repo.path }));
  await repo.write("tenet.lock", JSON.stringify({ schema_version: 1, package: "@vedprakash-m/tenet", version: "0.4.6",
    integrity: "sha512-" + "A".repeat(86) + "==", kit_sha256: kit.sha256 }));
  await repo.write(".tenet/health-baseline.json", JSON.stringify({ schema_version: 1, entries: {} }));
  await repo.write("src/a.ts", "before\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/a.ts", "after\n");
  await repo.write("test/feature.test.ts", 'test("[AB-1] passes", () => {});\n');
  repo.git(["add", "."]); repo.git(["commit", "-qm", "candidate"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const candidateRef = "refs/heads/queue/main/candidate-63";
  repo.git(["push", "-q", "origin", `${base}:refs/heads/main`, `${head}:${candidateRef}`, `${head}:refs/pull/7/head`]);
  const store = new GitRecords(repo.path);
  const sentinel = JSON.stringify({ id: "1", attempt: 1, startedAt: at, evaluation_id: "old" }) + "\n";
  assert.equal(await store.write({ tip: null, files: {} }, { "proof/main/latest": sentinel, "proof/pr-7/latest": sentinel }, "sentinels"), true);
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const manifest = { schema_version: 1, "x-repository": repository,
    run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { commit: head, head, base, kind: "merge-candidate" },
    "x-candidate-id": "candidate-63", "x-candidate-ref": candidateRef, "x-member-work": ["pr-7"],
    checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", inputs: [], report_sha256: sha256(xml) }] };
  const artifact = zip([
    ["bundle.json", Buffer.from(JSON.stringify(manifest))],
    ["unit.xml", xml],
  ]);
  let invalid = false;
  const full = { full_name: repository, default_branch: "main" };
  const workflow = { id: 42, run_attempt: 1, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml",
    head_sha: head, head_branch: "gh-readonly-queue/main/pr-7-abc", run_started_at: at, event: "merge_group",
    conclusion: "success", repository: full, pull_requests: [{ number: 7 }] };
  const published: Array<{ head_sha: string; conclusion: string; output: { summary: string } }> = [];
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    const route = url.pathname.replace(`/repos/${repository}`, "");
    calls.push(`${options.method} ${route}`);
    if (route === "/pulls/7") return Response.json({ number: 7, head: { sha: head }, base: { sha: base },
      body: "## Acceptance\n- [AB-1] passes", title: "Member", created_at: at });
    if (route.startsWith("/commits/") && route.endsWith("/pulls")) return Response.json([{ number: 7, head: { sha: head }, base: { sha: base } }]);
    if (route === "/actions/runs") return Response.json({ workflow_runs: [workflow] });
    if (route === "/actions/runs/42/artifacts") return Response.json({ artifacts: [{ id: 2, name: "tenet-bundle-test-0",
      size_in_bytes: artifact.length, expired: false, created_at: at }] });
    if (route === "/actions/artifacts/2/zip") return new Response(new Uint8Array(invalid ? zip([
      ["bundle.json", Buffer.from(JSON.stringify({ ...manifest, tested: { ...manifest.tested, commit: "b".repeat(40) } }))],
      ["unit.xml", xml],
    ]) : artifact));
    if (route.endsWith("/check-runs") && options.method === "GET") return Response.json({ check_runs: [] });
    if (route.endsWith("/check-runs")) { published.push(JSON.parse(String(options.body))); return Response.json({}, { status: 201 }); }
    return Response.json({}, { status: 404 });
  });
  const env = { GITHUB_API_URL: "https://forge.invalid", GITHUB_EVENT_NAME: "workflow_run", GITHUB_REPOSITORY: repository,
    TENET_GITHUB_TOKEN: "fixture-token", GITHUB_EVENT_PATH: path.join(repo.path, "event.json") };
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]; process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  await repo.write("event.json", JSON.stringify({ action: "completed", repository: full, workflow_run: workflow }));
  const { recorderEvent } = await import("../../dist/commands/verify.js");
  const parsed = recorderEvent({ action: "completed", repository: full, workflow_run: workflow }, env);
  assert.equal(parsed.kind === "workflow_run" ? parsed.run.default_branch : null, "main");
  const io = fakeTty();
  const exit = await run(["--json", "verify", "--record"], { cwd: repo.path, ...io, checkEnvironment: false });
  assert.equal(exit, 0, io.stdout.text);
  const result = JSON.parse(io.stdout.text);
  assert.equal(result.result.wrote, true, io.stdout.text);
  assert.equal(published.length, 1);
  assert.equal(published[0]?.head_sha, head);
  assert.equal(calls.filter((call) => call === "GET /pulls/7").length, 1);
  assert.ok(!calls.some((call) => call.endsWith("/pulls") && call.startsWith("GET /commits/")));
  const { readHealthFloor } = await import("../../dist/verify/health-record.js");
  const { remoteCandidateRevision } = await import("../../dist/verify/health-merge-record.js");
  assert.ok(await readHealthFloor(base, repo.path), "missing floor");
  assert.equal(await remoteCandidateRevision(candidateRef, repo.path), head);
  const proof = `proof/${mergeGroupWork("candidate-63")}/${result.result.evaluation_id}/42-1.json`;
  const candidate = `candidates/candidate-63/${head}.json`;
  const snapshot = await store.read([proof, candidate, "proof/main/latest", "proof/pr-7/latest"]);
  assert.ok(snapshot.files[proof]);
  assert.equal(JSON.parse(snapshot.files[candidate] ?? "").candidate_revision, head);
  assert.equal(snapshot.files["proof/main/latest"], sentinel);
  assert.equal(snapshot.files["proof/pr-7/latest"], sentinel);
  assert.match(published[0]?.output.summary ?? "", /merge safety: (detected|refused).*refresh before merging/i, calls.join("\n"));
  assert.ok(calls.includes("GET /actions/runs"), calls.join("\n"));
  const moved = repo.git(["commit-tree", `${base}^{tree}`, "-p", base, "-m", "main moved"]).trim();
  repo.git(["push", "-q", "origin", `${moved}:refs/heads/main`]);
  const again = fakeTty();
  assert.equal(await run(["--json", "verify", "--record"], { cwd: repo.path, ...again, checkEnvironment: false }), 0, again.stdout.text);
  assert.equal(published.length, 2);
  assert.equal(published[1]?.head_sha, head);
  assert.match(published[1]?.output.summary ?? "", /merge safety: re-evaluate \(basis_changed\).*refresh before merging/i);
  const latest = await store.read(["proof/main/latest", "proof/pr-7/latest", `proof/${mergeGroupWork("candidate-63")}/latest`]);
  assert.equal(latest.files["proof/main/latest"], sentinel);
  assert.equal(latest.files["proof/pr-7/latest"], sentinel);
  assert.ok(latest.files[`proof/${mergeGroupWork("candidate-63")}/latest`]);
  invalid = true;
  const refused = fakeTty();
  assert.equal(await run(["--json", "verify", "--record"], { cwd: repo.path, ...refused, checkEnvironment: false }), 2, refused.stdout.text);
  assert.match(refused.stdout.text, /merge-queue candidate revision does not match the workflow run/);
  assert.equal(published.length, 2);
  const untouched = await store.read(["proof/main/latest", "proof/pr-7/latest"]);
  assert.equal(untouched.files["proof/main/latest"], sentinel);
  assert.equal(untouched.files["proof/pr-7/latest"], sentinel);
});
