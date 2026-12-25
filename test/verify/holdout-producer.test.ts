import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { run } from "../../dist/cli.js";
import { sha256 } from "../../dist/core/hash.js";
import { verifyReceipt } from "../../dist/core/sign.js";
import { assureReadiness, holdoutStorePath, keepHoldoutObservation } from "../../dist/verify/assure-readiness.js";
import { evidenceFilePath, GitEvidence } from "../../dist/verify/evidence.js";
import { loadPolicy } from "../../dist/policy/index.js";
import { loadKit } from "../../dist/policy/kit.js";
import { fakeTty } from "../helpers/fakeTty.ts";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const repository = "fixture/checkout";
const at = "2026-12-24T23:00:00Z";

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

async function recorderFixture(t: TestContext, merge = false) {
  const repo = await tmpRepo("holdout-producer");
  const remote = await tmpRepo("holdout-store");
  t.after(async () => { await repo.cleanup(); await remote.cleanup(); });
  const policy = {
    standard: "~0.1", level: "assure",
    holdout: { mode: "external", check: "hidden-cases", app: 1234 },
    paths: { records: "tenet" },
    checks: { unit: { run: "node -e 0", report: "junit", report_from: "stdout" } },
  };
  const policyBytes = JSON.stringify(policy);
  await repo.write("tenet.yaml", policyBytes);
  const kit = await loadKit(await loadPolicy({ cwd: repo.path }));
  await repo.write("tenet.lock", JSON.stringify({ schema_version: 1, package: "@vedprakash-m/tenet",
    version: packageVersion, integrity: "sha512-" + "A".repeat(86) + "==", kit_sha256: kit.sha256 }));
  const upstream = path.join(remote.path, "remote.git");
  const full = { full_name: repository, default_branch: "main" };
  const commit = (message: string) => {
    repo.git(["add", "-A"]); repo.git(["commit", "-qm", message]);
    return repo.git(["rev-parse", "HEAD"]).trim();
  };
  await repo.write("README.md", "# Fixture\n");
  repo.git(["branch", "-M", "main"]);
  const base = commit("protected target");
  await repo.write("src/a.ts", "export const value = 1;\n");
  const head = commit("tested change");
  const tested = merge ? repo.git(["commit-tree", `${head}^{tree}`, "-p", base, "-p", head, "-m", "temporary merge"]).trim() : head;
  const forgeUrl = "https://forge.invalid/" + repository + ".git";
  remote.git(["clone", "--bare", "--quiet", repo.path, upstream]);
  remote.git(["--git-dir", upstream, "update-ref", "refs/pull/1/head", head]);
  remote.git(["--git-dir", upstream, "update-ref", "refs/pull/1/merge", tested]);
  repo.git(["remote", "add", "origin", forgeUrl]);
  repo.git(["config", "url." + upstream.replaceAll("\\", "/") + ".insteadOf", forgeUrl]);
  repo.git(["checkout", "-q", "--detach", base]);

  const report = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  let runId = 41;
  const artifact = () => archive([["bundle.json", Buffer.from(JSON.stringify({
    schema_version: 1, "x-repository": repository,
    run: { id: String(runId), attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
    tested: { commit: tested, head, base, kind: merge ? "merge-candidate" : "head" },
    checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", inputs: [],
      report_sha256: sha256(report) }],
  }))], ["unit.xml", report]]);
  const trusted = { id: 73, name: "hidden-cases", head_sha: tested, status: "completed", conclusion: "success",
    completed_at: "2026-12-24T21:00:00Z", app: { id: 1234, slug: "external-checker" } };
  let checks: Array<typeof trusted> = [];
  const reads: URL[] = [];
  const published: Array<{ output: { summary: string } }> = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    const route = url.pathname.replace("/repos/" + repository, "");
    if (route === "/pulls/1") return Response.json({ number: 1, state: "open", head: { sha: head },
      base: { sha: base }, body: "## Acceptance\n- [AB-1] passes\n", user: { login: "contributor" }, created_at: at });
    if (route === "/pulls/1/commits" || route === "/pulls/1/reviews") return Response.json([]);
    if (route === "/actions/runs/" + runId + "/artifacts") return Response.json({ artifacts: [
      { id: 2, name: "tenet-bundle-test-0", size_in_bytes: artifact().length },
    ] });
    if (route === "/actions/artifacts/2/zip") return new Response(new Uint8Array(artifact()));
    if ([head, tested].some((sha) => route === "/commits/" + sha + "/check-runs")) {
      if (url.searchParams.get("check_name") === "Tenet") return Response.json({ check_runs: [] });
      reads.push(url);
      return Response.json({ total_count: checks.length, check_runs: checks });
    }
    if (route === "/check-runs" && options.method === "POST") {
      published.push(JSON.parse(String(options.body)));
      return Response.json({}, { status: 201 });
    }
    throw new Error("unexpected forge request " + route);
  });
  const pair = generateKeyPairSync("ed25519");
  const event = path.join(remote.path, "event.json");
  for (const [name, value] of Object.entries({ GITHUB_EVENT_NAME: "workflow_run", GITHUB_EVENT_PATH: event,
    GITHUB_REPOSITORY: repository, GITHUB_API_URL: "https://forge.invalid", TENET_GITHUB_TOKEN: "test-token",
    TENET_SIGNING_KEY: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), TENET_SIGNING_KEY_ID: "fixture",
    TENET_RECORDS_ONLY: "0",
  })) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  const invoke = async (rows: Array<typeof trusted>) => {
    checks = rows;
    runId += 1;
    await remote.write("event.json", JSON.stringify({ action: "completed", repository: full,
      workflow_run: { id: runId, run_attempt: 1, name: "Tenet tests", path: ".github/workflows/tenet-tests.yml",
        head_sha: head, head_branch: "topic", run_started_at: at, event: "pull_request", status: "completed",
        conclusion: "success", repository: full, pull_requests: [{ number: 1 }] } }));
    const io = fakeTty();
    await run(["--json", "verify", "--record"], { cwd: repo.path, now: () => new Date(at), ...io, checkEnvironment: false });
    const output = JSON.parse(io.stdout.text);
    assert.equal(output.result?.wrote, true, JSON.stringify(output));
  };
  const receipts = () => {
    const names = repo.git(["--git-dir", upstream, "ls-tree", "-r", "--name-only", "refs/tenet/evidence"]).trim().split("\n").filter(Boolean);
    return names.map((name) => JSON.parse(repo.git(["--git-dir", upstream, "show", "refs/tenet/evidence:" + name])))
      .filter((signed) => signed.receipt.observation?.type === "external-holdout");
  };

  return { repo, tested, head, pair, policy, policyBytes, trusted, reads, published, invoke, receipts };
}

test("the recorder signs only a completed hidden check from the App pinned on the target", async (t) => {
  const { repo, tested, pair, policy, policyBytes, trusted, reads, published, invoke, receipts } = await recorderFixture(t);
  await invoke([{ ...trusted, app: { id: 999, slug: "other-app" } }]);
  assert.equal(receipts().length, 0, "a successful check from another App cannot count");
  await invoke([trusted, { ...trusted, id: 70, conclusion: "failure", completed_at: "2026-12-24T20:00:00Z" }]);
  const [signed] = receipts();
  assert.equal(receipts().length, 1, "the matching protected result must be kept");
  const observation = signed.receipt.observation;
  assert.equal(observation.check_run_id, trusted.id);
  assert.equal(observation.app_id, trusted.app.id);
  assert.equal(observation.isolation, "declared");
  assert.equal(observation.tested_commit, tested);
  assert.equal(observation.policy_digest, "sha256:" + sha256(Buffer.from(policyBytes)));
  assert.equal(verifyReceipt({ ...signed, key: { public_key: pair.publicKey, key_id: "fixture" } }).valid, true);
  assert.equal(reads.length, 2);
  assert.ok(reads.every((url) => url.searchParams.get("check_name") === "hidden-cases" &&
    url.searchParams.get("app_id") === "1234" && url.pathname.endsWith(`/commits/${tested}/check-runs`)));
  const checks = [trusted, { ...trusted, id: 79, conclusion: "failure", completed_at: "2026-12-24T22:00:00Z" }];
  await invoke(checks);
  const failed = receipts().find(({ receipt }) => receipt.observation.check_run_id === 79);
  assert.equal(failed?.receipt.observation.passed, false, "the newer completed failure is retained");
  assert.match(published.at(-1)?.output.summary ?? "", /signed observation of the external holdout check/);

  checks.push({ ...trusted, id: 80, completed_at: "2026-12-24T22:10:00Z" });
  await invoke(checks);
  assert.equal(receipts().find(({ receipt }) => receipt.observation.check_run_id === 80)?.receipt.observation.passed,
    true, "a new successful check supersedes the failure");
  assert.doesNotMatch(published.at(-1)?.output.summary ?? "", /signed observation of the external holdout check/);

  checks.push({ ...trusted, id: 81, status: "in_progress" });
  await invoke(checks);
  assert.match(published.at(-1)?.output.summary ?? "", /signed observation of the external holdout check/);
  assert.equal(receipts().some(({ receipt }) => receipt.observation.check_run_id === 81), false);

  const binding = { repository, tested_commit: tested, policy_digest: observation.policy_digest, check: trusted.name };
  const evidence = new GitEvidence(repo.path);
  const key = { key_id: "fixture", private_key: pair.privateKey };
  const keep = (id: number, passed: boolean) =>
    keepHoldoutObservation(binding, trusted.app.id, { id, passed }, evidence, key, async () => {});
  assert.deepEqual(await Promise.all([keep(82, false), keep(83, true)]), [true, true]);
  assert.deepEqual(receipts().map(({ receipt }) => receipt.observation.check_run_id).sort(), [73, 79, 80, 82, 83]);

  const assess = () => assureReadiness({ ...binding, policy, owners: [], bots: [], vision_digest: null, files: {},
    evidence, verifyKey: { key_id: "fixture", public_key: pair.publicKey } });
  assert.ok(!(await assess()).missing.some((item) => item.includes("external holdout check")));
  const damaged = evidenceFilePath(holdoutStorePath(binding, 84));
  assert.equal(await evidence.write(await evidence.read([damaged]), { [damaged]: "damaged" }, "fixture"), true);
  assert.ok((await assess()).missing.some((item) => item.includes("external holdout check")),
    "an unreadable newest receipt cannot uncover an older success");
});

test("a check on the PR head gives no credit for GitHub's temporary merge", async (t) => {
  const { tested, head, trusted, reads, published, invoke, receipts } = await recorderFixture(t, true);
  assert.notEqual(tested, head);
  await invoke([{ ...trusted, head_sha: head }]);
  assert.equal(receipts().length, 0, "a successful check on the head cannot count for the temporary merge");
  assert.match(published.at(-1)?.output.summary ?? "", /signed observation of the external holdout check/);
  await invoke([trusted]);
  assert.equal(receipts().length, 1, "the same pinned App can report success on the tested merge");
  assert.equal(receipts()[0].receipt.observation.tested_commit, tested);
  assert.equal(reads.length, 2);
  assert.ok(reads.every((url) => url.pathname.endsWith(`/commits/${tested}/check-runs`)));
});
