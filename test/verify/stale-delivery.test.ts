import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fakeTty } from "../helpers/fakeTty.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

test("verify --record skips a delivery whose listed pull request moved", async (t) => {
  const repo = await tmpRepo("recorder-stale-delivery");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "current head"]);
  const current = repo.git(["rev-parse", "HEAD"]).trim();
  const tested = "a".repeat(40);
  const repository = "fixture/checkout";
  await repo.write("event.json", JSON.stringify({
    action: "completed",
    repository: { full_name: repository },
    workflow_run: {
      id: 42, run_attempt: 1, name: "Tenet tests", head_sha: tested,
      run_started_at: "2026-11-23T10:00:00Z", pull_requests: [{ number: 7 }, { number: 7 }],
    },
  }));
  const environment = {
    GITHUB_API_URL: "https://forge.invalid",
    GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_EVENT_PATH: path.join(repo.path, "event.json"),
    GITHUB_REPOSITORY: repository,
    TENET_GITHUB_TOKEN: "fixture-token",
  };
  for (const [key, value] of Object.entries(environment)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }

  const requests: string[] = [];
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    requests.push(`${options.method} ${url.pathname}`);
    return Response.json({ number: 7, head: { sha: current }, base: { sha: current }, body: "" }, { status });
  });
  const { run } = await import("../../dist/cli.js");
  const runRecorder = async (args: string[]) => {
    const io = fakeTty();
    const exit = await run([...args, "verify", "--record"], { cwd: repo.path, ...io, checkEnvironment: false });
    return { exit, stdout: io.stdout.text, stderr: io.stderr.text };
  };

  const json = await runRecorder(["--json"]);
  assert.equal(json.exit, 0, json.stdout);
  const envelope = JSON.parse(json.stdout);
  assert.equal(envelope.ok, true);
  assert.deepEqual(envelope.result, { evaluation_id: null, conclusion: "neutral", wrote: false });
  assert.equal(envelope.errors.length, 1);
  assert.equal(envelope.errors[0].code, "TN-RECORD-STALE-DELIVERY");
  assert.equal(envelope.errors[0].severity, "warning");
  assert.match(envelope.errors[0].message, new RegExp(`run 42.*${tested}`));

  const human = await runRecorder([]);
  assert.equal(human.exit, 0, human.stderr);
  assert.match(human.stderr, /why: TN-RECORD-STALE-DELIVERY/);
  assert.deepEqual(JSON.parse(human.stdout), envelope.result);
  assert.equal(repo.git(["for-each-ref", "refs/tenet/"]), "");

  status = 503;
  const failed = await runRecorder(["--json"]);
  assert.equal(failed.exit, 1);
  assert.match(JSON.parse(failed.stdout).errors[0].message, /GitHub returned 503/);
  assert.deepEqual(requests, Array(3).fill("GET /repos/fixture/checkout/pulls/7"));
});
