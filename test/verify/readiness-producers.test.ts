import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { run } from "../../dist/cli.js";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { loadPolicy } from "../../dist/policy/index.js";
import { loadKit } from "../../dist/policy/kit.js";
import { healthScopeDigest } from "../../dist/verify/health.js";
import { GitHubForge } from "../../dist/verify/forge.js";
import { fakeTty } from "../helpers/fakeTty.ts";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const repository = "fixture/checkout";
const at = "2026-12-24T23:00:00Z";
const h = (bytes: string) => "sha256:" + sha256(bytes);

function archive(files: Array<[string, Buffer]>): Buffer {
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

test("the protected recorder supplies local doctor with area health for the exact target", async (t) => {
  const repo = await tmpRepo("readiness-producer");
  const remote = await tmpRepo("readiness-store");
  t.after(async () => { await repo.cleanup(); await remote.cleanup(); });
  const fixture = JSON.parse(await readFile(new URL("../../pkg/conformance/health/p08-native-enforce/input.json", import.meta.url), "utf8"));
  const health = JSON.parse(await readFile(new URL("../../pkg/conformance/health/n26-one-line-regression/report.json", import.meta.url), "utf8"));
  const policy = fixture.policy;
  policy.paths = { records: "tenet" };
  policy.readiness = { areas: { payments: { max_run_minutes: 2 } } };
  policy.checks.unit = { run: "node --test", report: "junit", report_from: "stdout" };
  const check = policy.checks["check-payments"];
  check.run = "node -e \"process.exit(77)\"";
  const indicator = policy.health.indicators["payment-health"];
  const scope = healthScopeDigest(indicator, { ...policy.areas.payments, source: "tenet.yaml" });
  health.scope_digest = scope;
  const { rule_id, file, symbol, snippet_hash } = health.entries[0].findings[0];
  const floor = fixture.baseline;
  floor.entries["payments::payment-health"].scope_digest = scope;
  floor.entries["payments::payment-health"].allowed_counts = { [h(jcs({ rule_id, file, symbol, snippet_hash }))]: 2 };
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(floor));
  const kit = await loadKit(await loadPolicy({ cwd: repo.path }));
  await repo.write("tenet.lock", JSON.stringify({ schema_version: 1, package: "@vedprakash-m/tenet",
    version: packageVersion, integrity: "sha512-" + "A".repeat(86) + "==", kit_sha256: kit.sha256 }));
  await repo.write("src/payments/a.ts", "before\n");
  await repo.write(".github/workflows/tenet-tests.yml", "name: Tenet tests\n");
  repo.git(["branch", "-M", "main"]);
  const commit = (message: string) => {
    repo.git(["add", "-A"]);
    repo.git(["commit", "-qm", message, "--allow-empty"]);
    return repo.git(["rev-parse", "HEAD"]).trim();
  };
  const base = commit("base with reviewed health policy");
  await repo.write("src/payments/a.ts", "after\n");
  const head = commit("protected change");
  const upstream = path.join(remote.path, "remote.git");
  remote.git(["clone", "--bare", "--quiet", repo.path, upstream]);
  const forgeUrl = "https://forge.invalid/" + repository + ".git";
  repo.git(["remote", "add", "origin", forgeUrl]);
  repo.git(["config", "url." + upstream.replaceAll("\\", "/") + ".insteadOf", forgeUrl]);
  repo.git(["update-ref", "refs/remotes/origin/main", head]);
  repo.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);

  const bytes = Buffer.from(JSON.stringify(health));
  const junit = Buffer.from('<testsuite><testcase name="unit passes"/></testsuite>');
  const artifact = archive([["bundle.json", Buffer.from(JSON.stringify({
    schema_version: 1, "x-repository": repository,
    run: { id: "42", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { commit: head, head, base, kind: "head" },
    checks: [{ name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 1, report: "health.json",
      inputs: check.inputs, report_sha256: sha256(bytes) },
    { name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml",
      inputs: [], report_sha256: sha256(junit) }],
  }))], ["health.json", bytes], ["unit.xml", junit]]);
  const historical = (id: number, attempt: number, status: string, updated: string, conclusion: string | null) => ({
    id, workflow_id: 17, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml",
    run_attempt: attempt, status, conclusion, head_sha: head, head_branch: "main",
    repository: { full_name: repository }, head_repository: { full_name: repository },
    created_at: "2026-11-18T21:00:00Z", updated_at: `2026-12-24T22:${updated}:00Z`,
  });
  const history = [
    historical(44, 2, "in_progress", "45", null),
    historical(42, 2, "completed", "40", "success"),
    historical(40, 1, "completed", "30", "success"),
    historical(39, 1, "completed", "25", "success"),
  ];
  const jobFacts: Record<string, [string, string]> = {
    "39/1": ["20", "success"], "40/1": ["25", "success"],
    "42/1": ["30", "failure"], "42/2": ["35", "success"], "44/1": ["40", "failure"],
  };
  let listings = 0;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const route = url.pathname.replace("/repos/" + repository, "");
    calls.push(route);
    if (route === "/commits/" + head + "/pulls") return Response.json([]);
    if (route === "/actions/runs") {
      assert.equal(url.searchParams.get("branch"), "main");
      assert.equal(url.searchParams.get("status"), null);
      assert.ok((url.searchParams.get("created") ?? "").split("..")[0]! < history[0]!.created_at);
      listings += 1;
      return Response.json({ total_count: history.length, workflow_runs: history });
    }
    const job = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(route);
    if (job) {
      const facts = jobFacts[`${job[1]}/${job[2]}`];
      assert.ok(facts, "only finished attempts request job metadata");
      const [minute, conclusion] = facts;
      return Response.json({ total_count: 1, jobs: [{ id: 1, run_id: Number(job[1]), head_sha: head,
        status: "completed", conclusion, started_at: `2026-12-24T22:${minute}:00Z`,
        completed_at: `2026-12-24T22:${minute}:10Z` }] });
    }
    if (route === "/actions/runs/42/artifacts") return Response.json({ artifacts: [{ id: 2, name: "tenet-bundle-test-0", size_in_bytes: artifact.length }] });
    if (route === "/actions/artifacts/2/zip") return new Response(new Uint8Array(artifact));
    throw new Error("unexpected forge request " + route);
  });
  const key = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const event = path.join(remote.path, "event.json");
  await remote.write("event.json", JSON.stringify({ action: "completed", repository: { full_name: repository, default_branch: "main" },
    workflow_run: { id: 42, run_attempt: 1, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml",
      head_sha: head, head_branch: "main", run_started_at: at, event: "push", status: "completed", conclusion: "success",
      repository: { full_name: repository, default_branch: "main" }, pull_requests: [] } }));
  for (const [name, value] of Object.entries({
    GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: repository, GITHUB_API_URL: "https://forge.invalid",
    TENET_GITHUB_TOKEN: "test-token", TENET_SIGNING_KEY: key, TENET_SIGNING_KEY_ID: "fixture", TENET_RECORDS_ONLY: "1",
  })) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  async function invoke(args: string[]) {
    const io = fakeTty();
    const code = await run(["--json", ...args], { cwd: repo.path, now: () => new Date(at), ...io, checkEnvironment: false });
    return { code, output: JSON.parse(io.stdout.text) };
  }
  const recorded = await invoke(["verify", "--record"]);
  assert.equal(recorded.output.result?.wrote, true, JSON.stringify(recorded));
  repo.git(["fetch", "--quiet", "origin", "refs/tenet/evidence:refs/tenet/evidence"]);
  const observed = repo.git(["ls-tree", "-r", "--name-only", "refs/tenet/evidence"]).split("\n").filter(Boolean)
    .map((path) => JSON.parse(repo.git(["show", `refs/tenet/evidence:${path}`])).receipt);
  const card = observed.find((receipt) => receipt.card)?.card;
  const proof = observed.find((receipt) => receipt["x-readiness-health"]);
  const diagnostics = JSON.stringify({ health: card?.health, why: card?.why, degraded: card?.degraded });
  assert.ok(proof, diagnostics);
  assert.equal(proof["x-readiness-health"].areas.payments, "ready", diagnostics);
  const count = calls.length;
  const readiness = async () => {
    const result = await invoke(["--offline", "doctor", "--readiness"]);
    assert.equal(result.code, 0, JSON.stringify(result));
    return result.output.result.areas.find(({ name }: { name: string }) => name === "payments");
  };
  const area = await readiness();
  assert.equal(area.criteria["checks-speed-stability"], "missing", JSON.stringify(area));
  assert.equal(area.evidence.runs, 5);
  assert.equal(area.evidence.successful_runs, 3);
  assert.equal(listings, 2, "the recorder verifies the same run inventory after reading its jobs");
  assert.ok(!calls.includes("/actions/runs/44/attempts/2/jobs"), "the active attempt has no completed result");
  assert.equal(area.criteria.health, "met", JSON.stringify(area));
  assert.equal(area.criteria.environment, "not-claimed", "a health receipt cannot prove the run environment");
  process.env.TENET_SIGNING_KEY = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  try {
    assert.equal((await readiness()).criteria.health, "unknown", "a receipt signed by another key is not health evidence");
  } finally {
    process.env.TENET_SIGNING_KEY = key;
  }
  const newer = commit("new target with no recorded result");
  repo.git(["update-ref", "refs/remotes/origin/main", newer]);
  assert.equal((await readiness()).criteria.health, "unknown");
  assert.equal(calls.length, count, "offline doctor must not call the forge");
});

test("the forge keeps a covered window with more than 50 runs and refuses a changing inventory", async () => {
  const commit = "a".repeat(40);
  const repo = { full_name: repository };
  const time = (minute: number, seconds = "00") =>
    `2026-12-24T22:${String(minute).padStart(2, "0")}:${seconds}Z`;
  const listed = Array.from({ length: 52 }, (_, index) => {
    const id = index + 1;
    return {
      id, workflow_id: 17, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml",
      run_attempt: 1, status: "completed", conclusion: "success", head_sha: commit, head_branch: "main",
      repository: repo, head_repository: repo, created_at: "2026-12-24T21:00:00Z", updated_at: time(id),
    };
  });
  const jobsRead: number[] = [];
  let listings = 0;
  let changes = false;
  const forge = new GitHubForge(repository, async (method, resource) => {
    assert.equal(method, "GET");
    const url = new URL(resource, "https://forge.invalid");
    if (url.pathname.endsWith("/actions/runs")) {
      listings += 1;
      const workflow_runs = changes && listings === 2
        ? listed.map((row) => row.id === 52 ? { ...row, run_attempt: 2, status: "in_progress" } : row)
        : listed;
      return { status: 200, data: { total_count: workflow_runs.length, workflow_runs } };
    }
    const path = /\/actions\/runs\/(\d+)\/attempts\/1\/jobs$/.exec(url.pathname);
    assert.ok(path);
    const id = Number(path[1]);
    jobsRead.push(id);
    return { status: 200, data: { total_count: 1, jobs: [{
      id, run_id: id, head_sha: commit, status: "completed", conclusion: "success",
      started_at: time(id - 1), completed_at: time(id - 1, "10"),
    }] } };
  });

  const covered = await forge.defaultBranchTestRuns("main", ".github/workflows/tenet-tests.yml", new Date(at));
  assert.equal(covered.complete, true);
  assert.equal(covered.window.from, time(2, "01"));
  assert.equal(covered.runs.length, 50);
  assert.deepEqual(jobsRead, Array.from({ length: 50 }, (_, i) => 52 - i));
  assert.equal(listings, 2);

  listings = 0;
  changes = true;
  const changed = await forge.defaultBranchTestRuns("main", ".github/workflows/tenet-tests.yml", new Date(at));
  assert.equal(changed.complete, false);
});
