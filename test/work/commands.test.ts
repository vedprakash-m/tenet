import assert from "node:assert/strict";
import { cp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { run } from "../../dist/cli.js";
import { jcs, sha256 } from "../../dist/core/hash.js";
import { latestAcceptedResult, recordPinTests, workAssign, workResult } from "../../dist/work/assignments.js";
import {
  recordRun,
  taskDone,
  workClose,
  workDecide,
  workEscalate,
  workLease,
  workNew,
  workNext,
  workRelease,
  workResume,
  workStatus,
} from "../../dist/work/operations.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const now = () => new Date("2026-12-11T10:00:00Z");

async function repository(lane = "quick", station = "build") {
  const repo = await tmpRepo("work-commands");
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    "kit_path: kit",
    "level: observe",
    "paths: {records: tenet}",
    "owners: [{id: owner, name: Owner, roles: [owner]}]",
    "stop: {failing_evaluations: 3}",
    "checks: {}",
    "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
    "id: CP-1234",
    'title: "Test work"',
    "type: feature",
    `lane: ${lane}`,
    `stage: ${station}`,
    "status: active",
    "history:",
    '  - {at: 2026-12-01T00:00Z, to: intake, by: Owner}',
    `  - {at: 2026-12-01T00:01Z, from: intake, to: ${station}, by: Owner}`,
    "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/definition.md", [
    "---",
    "allowed_paths: [src/**, test/**]",
    "---",
    "# Definition",
    "",
    "- AB-1 A test result is accepted.",
    "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/tasks.yaml", "tasks:\n  - {id: T-1, text: Implement result acceptance}\n");
  await repo.write("tenet/packets/CP-1234-test/criteria.json", JSON.stringify({
    schema_version: 1,
    work: "CP-1234",
    implements: ["R-1"],
    acceptance: [{ id: "AB-1", text: "Result accepted", class: "scope-bound", methods: ["check"], pass_rule: "binary", test_ids: ["tenet_AB_1"] }],
  }, null, 2) + "\n");
  await repo.write("src/feature.ts", "export const feature = 0;\n");
  repo.git(["add", "."]);
  repo.git(["commit", "--quiet", "-m", "fixture"]);
  return repo;
}

test("new refuses dirty work and creates a branch without committing", async () => {
  const repo = await tmpRepo("work-new");
  try {
    await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\n");
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "base"]);
    const base = (repo.git(["branch", "--show-current"])).trim();
    const created = await workNew({
      title: "Host bindings",
      type: "feature",
      workType: "feature",
      lane: "careful",
      base,
    }, { cwd: repo.path, now, actor: "Owner" });
    assert.match(created.result.branch, /^tenet\/CP-\d{4}-host-bindings$/);
    assert.equal(repo.git(["branch", "--show-current"]).trim(), created.result.branch);
    assert.equal(repo.git(["status", "--short", "--untracked-files=no"]).trim(), "");
    const packet = parse(await readFile(path.join(
      repo.path,
      "tenet",
      "packets",
      created.result.branch.slice("tenet/".length),
      "packet.yaml",
    ), "utf8")) as Record<string, unknown>;
    assert.equal(packet["x-work-type"], "feature");
    assert.match(String(packet["x-ulid"]), /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);

    repo.git(["switch", base]);
    await repo.write("dirty.txt", "dirty\n");
    await assert.rejects(
      workNew({ title: "Another", type: "feature", workType: "feature", base }, { cwd: repo.path, now }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
  } finally {
    await repo.cleanup();
  }
});

test("new resumes a matching creation intent without treating it as foreign dirt", async () => {
  const repo = await tmpRepo("work-new-resume");
  try {
    await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\n");
    repo.git(["add", "."]);
    repo.git(["commit", "--quiet", "-m", "base"]);
    const base = repo.git(["branch", "--show-current"]).trim();
    const commit = repo.git(["rev-parse", "HEAD"]).trim();
    const id = "01JDF000000000000000000099";
    const branch = "tenet/CP-0001-resumed-work";
    await repo.write(`.tenet/runs/new/${id}.json`, JSON.stringify({
      ulid: id,
      alias: "CP-0001",
      slug: "resumed-work",
      title: "Resumed work",
      type: "feature",
      work_type: "feature",
      lane: "careful",
      base,
      base_commit: commit,
      branch,
    }, null, 2) + "\n");
    repo.git(["switch", "-c", branch]);

    const recovered = await workNew({
      title: "Resumed work",
      type: "feature",
      workType: "feature",
      lane: "careful",
      base,
    }, { cwd: repo.path, now, actor: "Owner" });
    assert.equal(recovered.result.branch, branch);
    assert.equal(recovered.result.work?.id, id);
    assert.equal(repo.git(["branch", "--show-current"]).trim(), branch);
    assert.equal(await readFile(path.join(repo.path, ".tenet/runs/new", `${id}.json`), "utf8").catch(() => null), null);
  } finally {
    await repo.cleanup();
  }
});

test("task, lease, run, status and next commands are idempotent projections", async () => {
  const repo = await repository();
  try {
    const task = await taskDone("CP-1234", "T-1", { cwd: repo.path, now, actor: "Builder" });
    assert.equal(task.result.events.length, 1);
    const repeated = await taskDone("CP-1234", "T-1", { cwd: repo.path, now, actor: "Builder" });
    assert.deepEqual(repeated.result.events, []);
    assert.equal(repeated.findings[0]?.code, "TN-WORK-DUPLICATE");

    const lease = await workLease("CP-1234", { minutes: 10, paths: ["src/**"] }, {
      cwd: repo.path, now, actor: "Builder",
    });
    assert.equal(lease.result.lease.id.length, 26);
    await workRelease("CP-1234", lease.result.lease.id, {
      cwd: repo.path, now, actor: "Builder",
    });
    const held = await workLease("CP-1234", { minutes: 10 }, {
      cwd: repo.path, now: () => new Date("2026-12-11T10:00:01Z"), actor: "Other",
    });
    await assert.rejects(
      workAssign("CP-1234", { step: "work" }, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:00:02Z"),
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-ATTEMPT",
    );
    await workRelease("CP-1234", held.result.lease.id, {
      cwd: repo.path, now: () => new Date("2026-12-11T10:00:03Z"), actor: "Other",
    });

    await repo.write("run.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "CP-1234",
      by: "Builder",
      run_id: "run-1",
      seq: 1,
      data: { environment: "test" },
    }));
    const run = await recordRun("CP-1234", "run.json", { cwd: repo.path, now, actor: "Builder" });
    const duplicateRun = await recordRun("CP-1234", "run.json", { cwd: repo.path, now, actor: "Builder" });
    assert.equal(run.result.events.length, 1);
    assert.equal(duplicateRun.findings[0]?.code, "TN-WORK-DUPLICATE");
    await repo.write("run-transcript.json", JSON.stringify({
      schema_version: 1,
      type: "run.ended",
      work: "CP-1234",
      by: "Builder",
      run_id: "run-2",
      seq: 2,
      data: { transcript: "secret" },
    }));
    await assert.rejects(
      recordRun("CP-1234", "run-transcript.json", { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );

    const status = await workStatus("CP-1234", { cwd: repo.path, now });
    assert.equal(status.work.alias, "CP-1234");
    assert.equal(status.open_requests.length, 0);
    assert.equal(status.leases.length, 0);
    const next = await workNext("CP-1234", { cwd: repo.path, now });
    assert.equal(next.work.station, "build");
    assert.ok(next.next_actions[0]?.command);
  } finally {
    await repo.cleanup();
  }
});

test("decisions and escalations are idempotent and route to the Owner", async () => {
  const repo = await repository("quick");
  try {
    const requestId = "01JDF000000000000000000090";
    await repo.write(`tenet/packets/CP-1234-test/events/${requestId}.json`, JSON.stringify({
      id: requestId,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "Judge",
      data: { name: "accept-findings", options: ["accept", "revise"] },
    }, null, 2) + "\n");
    const decided = await workDecide("CP-1234", requestId, "accept", undefined, {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:01:00Z"),
      actor: "Owner",
    });
    const repeated = await workDecide("CP-1234", requestId, "accept", undefined, {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:02:00Z"),
      actor: "Owner",
    });
    assert.equal(decided.result.events.length, 1);
    assert.deepEqual(repeated.result.events, []);
    assert.equal(repeated.findings[0]?.code, "TN-WORK-DUPLICATE");

    const escalated = await workEscalate(
      "CP-1234",
      "three consecutive failures",
      "failure-threshold",
      { cwd: repo.path, now: () => new Date("2026-12-11T10:03:00Z"), actor: "Builder" },
    );
    assert.equal(escalated.result.work?.status, "blocked");
    assert.equal(escalated.result.events.length, 2);
    assert.match(escalated.result.report, /escalations\/escalation-/);
    const repeatedEscalation = await workEscalate(
      "CP-1234",
      "three consecutive failures",
      "failure-threshold",
      { cwd: repo.path, now: () => new Date("2026-12-11T10:04:00Z"), actor: "Builder" },
    );
    assert.deepEqual(repeatedEscalation.result.events, []);
    assert.equal(repeatedEscalation.findings[0]?.code, "TN-WORK-DUPLICATE");
  } finally {
    await repo.cleanup();
  }
});

test("assign and result bind digests and duplicate results append nothing", async () => {
  const repo = await repository();
  try {
    const assigned = await workAssign("CP-1234", { step: "work" }, {
      cwd: repo.path, now, actor: "Builder",
    });
    assert.equal(assigned.result.assignment.step, "work");
    assert.equal(assigned.result.assignment.attempt, 1);
    assert.ok(assigned.result.assignment.inputs.every((input) => input.hash.startsWith("sha256:")));

    const output = "src/feature.ts";
    const bytes = await readFile(path.join(repo.path, output));
    const result = {
      work: "CP-1234",
      step: "work",
      attempt: 1,
      assignment_digest: assigned.result.digest,
      outputs: [`${output}@sha256:${sha256(bytes)}`],
      evidence: [],
      proposed_events: [{ type: "work.changed", data: { tasks_done: ["T-1"] } }],
    };
    await repo.write("result.json", JSON.stringify(result, null, 2) + "\n");
    const accepted = await workResult("CP-1234", "result.json", {
      cwd: repo.path, now, actor: "Builder",
    });
    assert.equal(accepted.result.accepted, true);
    assert.equal(accepted.result.events.length, 1);

    const repeated = await workResult("CP-1234", "result.json", {
      cwd: repo.path, now, actor: "Builder",
    });
    assert.equal(repeated.findings[0]?.code, "TN-WORK-DUPLICATE");
    assert.deepEqual(repeated.result.events, accepted.result.events);

    const eventDirectory = path.join(repo.path, "tenet/packets/CP-1234-test/events");
    assert.equal((await readdir(eventDirectory)).length, 1);

    const digest = JSON.parse(await readFile(path.join(
      repo.path,
      ".tenet/runs/CP-1234/results/build-work-1.json",
    ), "utf8")) as { digest: string };
    await rm(path.join(
      repo.path,
      ".tenet/runs/CP-1234/results/build-work-1.json",
    ), { force: true });
    await rm(path.join(eventDirectory, `${accepted.result.events[0]}.json`), { force: true });
    const recovered = await workResult("CP-1234", "result.json", {
      cwd: repo.path, now: () => new Date("2026-12-11T10:01:00Z"), actor: "Builder",
    });
    assert.deepEqual(recovered.result.events, accepted.result.events);
    assert.equal((await readdir(eventDirectory)).length, 1);
    const latest = await latestAcceptedResult("CP-1234", { cwd: repo.path });
    assert.equal(latest.digest, digest.digest);

    let stdout = "";
    let stderr = "";
    const exit = await run(
      ["--json", "--offline", "verify", "--local", "--work", "CP-1234"],
      {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:02:00Z"),
        stdout: { write: (text) => { stdout += String(text); } },
        stderr: { write: (text) => { stderr += String(text); } },
      },
    );
    assert.equal(exit, 0, stderr);
    const envelope = JSON.parse(stdout) as {
      ok: boolean;
      result: { written: string[] };
    };
    assert.equal(envelope.ok, true);
    assert.deepEqual(envelope.result.written, [".tenet/runs/CP-1234/card.json"]);
    const card = JSON.parse(await readFile(path.join(repo.path, ".tenet/runs/CP-1234/card.json"), "utf8")) as {
      work: string;
      result: { digest: string };
    };
    assert.equal(card.work, "CP-1234");
    assert.equal(card.result.digest, latest.digest);
  } finally {
    await repo.cleanup();
  }
});

test("careful build refuses a missing or inconclusive independent pin", async () => {
  const repo = await repository("careful");
  try {
    await assert.rejects(
      workAssign("CP-1234", { step: "work" }, { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-PIN",
    );
    await assert.rejects(
      recordPinTests("CP-1234", { cwd: repo.path, now }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-PIN",
    );
  } finally {
    await repo.cleanup();
  }
});

test("close computes an endpoint and resume never invokes a host", async () => {
  const repo = await repository("quick", "verify");
  try {
    await assert.rejects(
      workClose("CP-1234", {}, { cwd: repo.path, now, actor: "Owner" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    const gateId = "01JDF000000000000000000041";
    await repo.write(`tenet/packets/CP-1234-test/events/${gateId}.json`, JSON.stringify({
      id: gateId,
      prev: [],
      type: "gate",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "verification",
      data: { station: "verify", verdict: "advance" },
    }));
    const closed = await workClose("CP-1234", {}, { cwd: repo.path, now, actor: "Owner" });
    assert.equal(closed.result.work?.endpoint, "checked");
    assert.equal(closed.result.work?.station, "close");
    const resumed = await workResume("CP-1234", { cwd: repo.path, now });
    assert.ok(resumed.result.actions.some((action) =>
      action.effect === "host" && action.action === "none"));
  } finally {
    await repo.cleanup();
  }
});

