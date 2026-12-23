import assert from "node:assert/strict";
import { cp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { run } from "../../dist/cli.js";
import { jcs, sha256, ulid } from "../../dist/core/hash.js";
import { subject } from "../../dist/kernel/subjects.js";
import { recordRun as sdkRecordRun, workCriteriaBinding as sdkWorkCriteriaBinding, workNext as sdkWorkNext } from "../../dist/sdk.js";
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
  workResolve,
  workResume,
  workStatus,
} from "../../dist/work/operations.js";
import { workMove } from "../../dist/work/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const now = () => new Date("2026-12-11T10:00:00Z");
const runnerRunId = (index: number) =>
  `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

async function workFixture<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(path.join("test", "work", name, "fixture.json"), "utf8")) as T;
}

async function fileSnapshot(root: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  const visit = async (relative = "") => {
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await visit(next);
      } else if (entry.isFile()) {
        snapshot[next] = (await readFile(path.join(root, ...next.split("/")))).toString("base64");
      }
    }
  };
  await visit();
  return snapshot;
}

async function repository(lane = "quick", station = "build", vendoredKit = true) {
  const repo = await tmpRepo("work-commands");
  if (vendoredKit) await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    ...(vendoredKit ? ["kit_path: kit"] : []),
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
    "Implements: R-1",
    "",
    "- AB-1 A test result is accepted.",
    "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/tasks.yaml", [
    "tasks:",
    "  - {id: T-1, text: Implement result acceptance}",
    "  - {id: T-2, text: Keep duplicate recovery deterministic}",
    "  - {id: T-3, text: Preserve accepted event bytes}",
    "",
  ].join("\n"));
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

test("work criteria binding exposes current raw digests and refuses drift", async () => {
  const repo = await repository("careful", "define");
  try {
    const definition = path.join(repo.path, "tenet/packets/CP-1234-test/definition.md");
    const criteria = path.join(repo.path, "tenet/packets/CP-1234-test/criteria.json");
    assert.deepEqual(await sdkWorkCriteriaBinding("CP-1234", { cwd: repo.path }), {
      definition_digest: "sha256:" + sha256(await readFile(definition)),
      criteria_digest: "sha256:" + sha256(await readFile(criteria)),
    });
    const changed = JSON.parse(await readFile(criteria, "utf8")) as { implements: string[] };
    changed.implements = ["R-2"];
    await repo.write("tenet/packets/CP-1234-test/criteria.json", JSON.stringify(changed));
    await assert.rejects(
      sdkWorkCriteriaBinding("CP-1234", { cwd: repo.path }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
  } finally {
    await repo.cleanup();
  }
});

async function approveDefinition(repo: Awaited<ReturnType<typeof tmpRepo>>) {
  const requestId = "01JDF000000000000000000071";
  const definition = await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/definition.md"));
  const criteria = await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/criteria.json"));
  await repo.write(`tenet/packets/CP-1234-test/events/${requestId}.json`, JSON.stringify({
    id: requestId,
    prev: [],
    type: "decision.requested",
    work: "CP-1234",
    time: "2026-12-11T09:59:00Z",
    by: "Test writer",
    data: {
      name: "approve-definition",
      options: ["approve", "revise", "stop"],
      definition_digest: "sha256:" + sha256(definition),
      criteria_digest: "sha256:" + sha256(criteria),
    },
  }, null, 2) + "\n");
  return workDecide("CP-1234", requestId, "approve", undefined, {
    cwd: repo.path,
    now,
    actor: "Owner",
  });
}

async function acceptedResultFixture(
  repo: Awaited<ReturnType<typeof tmpRepo>>,
  relative: string,
  body: Record<string, unknown>,
  acceptedAt: string,
) {
  const digest = "sha256:" + sha256(jcs(body));
  const accepted = { ...body, accepted_at: acceptedAt, digest };
  await repo.write(relative, JSON.stringify(accepted, null, 2) + "\n");
  await repo.write(`.tenet/runs/CP-1234/journal/${sha256(digest)}.json`, JSON.stringify({
    result: accepted,
    result_path: relative,
    events: [],
  }, null, 2) + "\n");
  return { accepted, digest };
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

test("new without origin HEAD refuses and names both base recovery options", async (t) => {
  const repo = await tmpRepo("work-new-no-default-base");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\n");
  repo.git(["add", "."]);
  repo.git(["commit", "--quiet", "-m", "base"]);
  const input = { title: "No default base", type: "feature", workType: "feature", lane: "careful" };
  await assert.rejects(workNew(input, { cwd: repo.path, now }), (error: unknown) => {
    const finding = error as { code?: string; fix?: string; message?: string };
    assert.equal(finding.code, "TN-USAGE-WORK");
    assert.match(finding.message ?? "", /No default base branch/);
    assert.match(finding.fix ?? "", /--base <branch>/);
    assert.match(finding.fix ?? "", /git remote set-head origin --auto/);
    return true;
  });
  const explicit = await workNew({ ...input, base: "HEAD" }, { cwd: repo.path, now });
  assert.match(explicit.result.branch, /^tenet\/CP-\d{4}-no-default-base$/);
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
      by: "runner",
      run_id: runnerRunId(1),
      seq: 0,
      data: {
        actor_chain: ["runner", "copilot-cli", "builder"],
        environment: {
          adapter: "copilot-cli",
          host_version: "1.2.3",
          platform: "win32",
          tested: true,
          allow_untested: false,
          usd_cap: "declared",
        },
      },
    }));
    const run = await recordRun("CP-1234", "run.json", { cwd: repo.path, now, actor: "Builder" });
    const duplicateRun = await recordRun("CP-1234", "run.json", { cwd: repo.path, now, actor: "Builder" });
    assert.equal(run.result.events.length, 1);
    assert.equal(duplicateRun.findings[0]?.code, "TN-WORK-DUPLICATE");
    const runnerDefaultRunId = "runner-default-no-cap";
    await repo.write("run-default-no-cap.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "CP-1234",
      by: "runner",
      run_id: runnerDefaultRunId,
      seq: 0,
      data: {
        actor_chain: ["runner", "copilot-cli", "builder"],
        environment: {
          adapter: "copilot-cli",
          host_version: "1.2.3",
          platform: "win32",
          tested: true,
          allow_untested: false,
          usd_cap: null,
        },
      },
    }));
    const defaultRun = await recordRun(
      "CP-1234",
      "run-default-no-cap.json",
      { cwd: repo.path, now, actor: "Builder" },
    );
    const defaultEvent = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${defaultRun.result.events[0]}.json`,
    ), "utf8")) as { data: { run_id: string; environment: Record<string, unknown> } };
    assert.equal(defaultEvent.data.run_id, runnerDefaultRunId);
    assert.equal(defaultEvent.data.environment.usd_cap, null);

    const persistedRunId = "01JDF000000000000000000099";
    await repo.write("run-approved-defaults.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "CP-1234",
      by: "runner",
      run_id: persistedRunId,
      seq: 0,
      data: {
        actor_chain: ["runner", "command", "builder-card-0000000000000000"],
        environment: {
          adapter: "command",
          host_version: "unknown",
          platform: "win32",
          tested: false,
          allow_untested: true,
          usd_cap: null,
        },
      },
    }));
    const defaultsRun = await recordRun(
      "CP-1234",
      "run-approved-defaults.json",
      { cwd: repo.path, now, actor: "Builder" },
    );
    const defaultsEvent = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${defaultsRun.result.events[0]}.json`,
    ), "utf8")) as { data: Record<string, unknown> };
    assert.deepEqual(defaultsEvent.data, {
      run_id: persistedRunId,
      seq: 0,
      actor_chain: ["runner", "command", "builder-card-0000000000000000"],
      environment: {
        adapter: "command",
        host_version: "unknown",
        platform: "win32",
        tested: false,
        allow_untested: true,
        usd_cap: null,
      },
    });
    await repo.write("run-steered.json", JSON.stringify({
      schema_version: 1,
      type: "run.steered",
      work: "CP-1234",
      by: "runner",
      run_id: persistedRunId,
      seq: 1,
      data: {
        recovery_action: `Retry adapter start for ${persistedRunId} after lease recovery.`,
      },
    }));
    const steeredRun = await recordRun(
      "CP-1234",
      "run-steered.json",
      { cwd: repo.path, now, actor: "Builder" },
    );
    const steeredEvent = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${steeredRun.result.events[0]}.json`,
    ), "utf8")) as { data: Record<string, unknown> };
    assert.deepEqual(steeredEvent.data, {
      run_id: persistedRunId,
      seq: 1,
      recovery_action: `Retry adapter start for ${persistedRunId} after lease recovery.`,
    });
    await repo.write("run-unknown-field.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(2),
      seq: 0,
      data: {
        actor_chain: ["runner", "copilot-cli", "builder"],
        environment: {
          adapter: "copilot-cli",
          host_version: "1.2.3",
          platform: "win32",
          tested: true,
          allow_untested: false,
          usd_cap: "declared",
          api_token: "secret",
        },
      },
    }));
    await assert.rejects(
      recordRun("CP-1234", "run-unknown-field.json", { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    await repo.write("run-transcript.json", JSON.stringify({
      schema_version: 1,
      type: "run.ended",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(3),
      seq: 2,
      data: { transcript: "secret" },
    }));
    await assert.rejects(
      recordRun("CP-1234", "run-transcript.json", { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    await repo.write("run-nested-env.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(4),
      seq: 0,
      data: {
        actor_chain: ["runner", "copilot-cli", "builder"],
        environment: {
          adapter: "copilot-cli",
          host_version: "1.2.3",
          platform: "win32",
          tested: true,
          allow_untested: false,
          usd_cap: 5,
        },
      },
    }));
    await assert.rejects(
      recordRun("CP-1234", "run-nested-env.json", { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    for (const [name, environment] of [
      ["run-null-host-version.json", {
        adapter: "command",
        host_version: null,
        platform: "win32",
        tested: false,
        allow_untested: true,
        usd_cap: null,
      }],
      ["run-invalid-recovery-action.json", {
        recovery_action: "Restart with control\u0085character",
      }],
    ] as const) {
      const isStarted = name.endsWith("host-version.json");
      await repo.write(name, JSON.stringify({
        schema_version: 1,
        type: isStarted ? "run.started" : "run.steered",
        work: "CP-1234",
        by: "runner",
        run_id: runnerRunId(isStarted ? 5 : 6),
        seq: isStarted ? 0 : 1,
        data: isStarted ? {
          actor_chain: ["runner", "command", "builder"],
          environment,
        } : environment,
      }));
      await assert.rejects(
        recordRun("CP-1234", name, { cwd: repo.path, now, actor: "Builder" }),
        (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
      );
    }
    const malformedEnd = {
      state: "done",
      usage: { input_tokens: 4, cost: { amount: 1, unit: "premium-request", status: "known" } },
      cost: { amount: 1, unit: "premium-request", status: "known" },
      subrun_summaries: [{
        step: "work",
        attempt: 1,
        assignment_digest: `sha256:${"a".repeat(64)}`,
      }],
    };
    for (const [index, data] of [
      [0, { ...malformedEnd, subruns: malformedEnd.subrun_summaries }],
      [1, { ...malformedEnd, cost: { value: 1 } }],
      [2, { ...malformedEnd, state: "password=secret" }],
      [3, {
        ...malformedEnd,
        subrun_summaries: [{
          step: "work",
          attempt: 1,
          assignment_digest: "API_TOKEN=secret",
        }],
      }],
      [4, {
        ...malformedEnd,
        usage: { ...malformedEnd.usage, api_token: "secret" },
      }],
      [5, {
        ...malformedEnd,
        actor_chain: ["runner", "copilot-cli", "builder"],
      }],
    ] as const) {
      const file = `run-malformed-${index}.json`;
      await repo.write(file, JSON.stringify({
        schema_version: 1,
        type: "run.ended",
        work: "CP-1234",
        by: "runner",
        run_id: runnerRunId(20 + index),
        seq: 1,
        data,
      }));
      await assert.rejects(
        recordRun("CP-1234", file, { cwd: repo.path, now, actor: "Builder" }),
        (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
      );
    }
    for (const [field, value] of [
      ["by", "API_TOKEN"],
      ["run_id", "API_TOKEN=secret"],
    ] as const) {
      const file = `run-${field}.json`;
      await repo.write(file, JSON.stringify({
        schema_version: 1,
        type: "run.started",
        work: "CP-1234",
        by: "runner",
        run_id: runnerRunId(30),
        seq: 0,
        data: {
          actor_chain: ["runner", "copilot-cli", "builder"],
          environment: {
            adapter: "copilot-cli",
            host_version: "1.2.3",
            platform: "win32",
            tested: true,
            allow_untested: false,
            usd_cap: "declared",
          },
        },
        [field]: value,
      }));
      await assert.rejects(
        recordRun("CP-1234", file, { cwd: repo.path, now, actor: "Builder" }),
        (error: unknown) => (error as { code?: string }).code ===
          (field === "by" ? "TN-SCHEMA" : "TN-WORK-AUTHORITY"),
      );
    }
    await repo.write("run-ended.json", JSON.stringify({
      schema_version: 1,
      type: "run.ended",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(40),
      seq: 1,
      data: {
        state: "done",
        usage: {
          input_tokens: 4,
          output_tokens: 2,
          cost: { amount: 1, unit: "premium-request", status: "known" },
        },
        cost: {
          amount: 0.01,
          unit: "USD",
          status: "estimated",
          basis: "adapter-rates@2026-12-11",
        },
        subrun_summaries: [{
          step: "work",
          attempt: 1,
          assignment_digest: `sha256:${"b".repeat(64)}`,
        }],
      },
    }));
    const ended = await recordRun("CP-1234", "run-ended.json", { cwd: repo.path, now, actor: "Builder" });
    const endedEvent = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${ended.result.events[0]}.json`,
    ), "utf8")) as { data: { cost: unknown; subrun_summaries: unknown } };
    assert.deepEqual(endedEvent.data.cost, {
      amount: 0.01,
      unit: "USD",
      status: "estimated",
      basis: "adapter-rates@2026-12-11",
    });
    assert.deepEqual(endedEvent.data.subrun_summaries, [{
      step: "work",
      attempt: 1,
      assignment_digest: `sha256:${"b".repeat(64)}`,
    }]);
    for (const [name, data] of [
      ["unit", {
        ...malformedEnd,
        cost: { amount: 1, unit: "API_TOKEN=secret", status: "known" },
      }],
      ["basis", {
        ...malformedEnd,
        cost: {
          amount: 0.01,
          unit: "USD",
          status: "estimated",
          basis: "API_TOKEN=secret",
        },
      }],
      ["subruns", {
        ...malformedEnd,
        subrun_summaries: [{
          step: "API_TOKEN=secret",
          attempt: 1,
          assignment_digest: `sha256:${"c".repeat(64)}`,
        }],
      }],
    ] as const) {
      const file = `run-ended-duplicate-${name}.json`;
      await repo.write(file, JSON.stringify({
        schema_version: 1,
        type: "run.ended",
        work: "CP-1234",
        by: "runner",
        run_id: runnerRunId(40),
        seq: 1,
        data,
      }));
      await assert.rejects(
        recordRun("CP-1234", file, { cwd: repo.path, now, actor: "Builder" }),
        (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
      );
    }
    await repo.write("run-ended-e3.json", JSON.stringify({
      schema_version: 1,
      type: "run.ended",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(43),
      seq: 1,
      data: {
        state: "done",
        usage: null,
        cost: { amount: null, unit: null, status: "unknown" },
        subrun_summaries: [],
      },
    }));
    const endedE3 = await recordRun(
      "CP-1234",
      "run-ended-e3.json",
      { cwd: repo.path, now, actor: "Builder" },
    );
    assert.equal(endedE3.result.events.length, 1);
    await repo.write("run-nested-usage.json", JSON.stringify({
      schema_version: 1,
      type: "run.ended",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(41),
      seq: 1,
      data: {
        ...malformedEnd,
        usage: { ...malformedEnd.usage, api_token: "secret" },
      },
    }));
    await assert.rejects(
      recordRun("CP-1234", "run-nested-usage.json", { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    await repo.write("run-sdk.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "CP-1234",
      by: "runner",
      run_id: runnerRunId(42),
      seq: 0,
      data: {
        actor_chain: ["runner", "command", "builder"],
        environment: {
          adapter: "command",
          host_version: "unknown",
          platform: "linux",
          tested: false,
          allow_untested: true,
          usd_cap: "unenforced",
        },
      },
    }));
    const sdkRun = await sdkRecordRun({
      cwd: repo.path,
      now,
      work: "CP-1234",
      file: "run-sdk.json",
      stdin: null,
      stdout: null,
    });
    assert.equal(sdkRun.result.events.length, 1);
    const sdkEvent = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${sdkRun.result.events[0]}.json`,
    ), "utf8")) as { by: string };
    assert.equal(sdkEvent.by, "runner");
    const repeatedSdkRun = await sdkRecordRun({
      cwd: repo.path,
      now,
      work: "CP-1234",
      file: "run-sdk.json",
      stdin: null,
      stdout: null,
    });
    assert.equal(repeatedSdkRun.findings[0]?.code, "TN-WORK-DUPLICATE");

    const status = await workStatus("CP-1234", { cwd: repo.path, now });
    assert.equal(status.work.alias, "CP-1234");
    assert.equal(status.open_requests.length, 0);
    assert.equal(status.leases.length, 0);
    const next = await workNext("CP-1234", { cwd: repo.path, now });
    assert.equal(next.work.station, "build");
    assert.ok(next.next_actions[0]?.command);
    const sdkNext = await sdkWorkNext({
      cwd: repo.path,
      now,
      work: "CP-1234",
      stdin: null,
      stdout: null,
    });
    assert.deepEqual(sdkNext, next);
    assert.deepEqual(await sdkWorkNext({
      cwd: repo.path,
      now,
      work: "CP-1234",
      stdin: null,
      stdout: null,
    }), sdkNext);
    await repo.write(".tenet/runs/CP-1234/card.json", JSON.stringify({
      tested_revision: "f".repeat(40),
      run: "local",
    }) + "\n");
    const stale = await workNext("CP-1234", { cwd: repo.path, now });
    assert.deepEqual(stale.next_actions[0], {
      who: "agent",
      action: "ci/wait-for-evidence",
      command: "tenet verify --run-checks --local --work CP-1234",
    });
  } finally {
    await repo.cleanup();
  }
});

test("installed-kit work commands use no project kit and emit executable assignments", async () => {
  const repo = await repository("quick", "build", false);
  try {
    const expected = "tenet assign --step work --work CP-1234";
    assert.equal(await readFile(path.join(repo.path, "kit/TENET.md"), "utf8").catch(() => null), null);

    const status = await workStatus("CP-1234", { cwd: repo.path, now });
    assert.equal((status.next as Array<{ command: string | null }>)[0]?.command, expected);
    const next = await workNext("CP-1234", { cwd: repo.path, now });
    assert.equal(next.next_actions[0]?.command, expected);
    const resumed = await workResume("CP-1234", { cwd: repo.path, now, actor: "Builder" });
    assert.equal(resumed.result.next?.command, expected);

    const assigned = await workAssign("CP-1234", { step: "work" }, {
      cwd: repo.path,
      now,
      actor: "Builder",
    });
    assert.equal(assigned.result.assignment.card, "builder");
    const escalated = await workEscalate("CP-1234", "release audit", undefined, {
      cwd: repo.path,
      now,
      actor: "Builder",
    });
    assert.match(
      await readFile(path.join(repo.path, escalated.result.report), "utf8"),
      /<!-- tenet:escalation [A-Za-z0-9_-]+ -->/,
    );

    let stderr = "";
    const exit = await run(["assign", "--work", "CP-1234"], {
      cwd: repo.path,
      stderr: { write: (text) => { stderr += String(text); } },
    });
    assert.equal(exit, 2);
    assert.match(stderr, /tenet assign --help/);
    assert.doesNotMatch(stderr, /tenet work --help/);

    stderr = "";
    const repeated = await run([
      "assign",
      "--step",
      "work",
      "--work",
      "CP-1234",
      "--work",
      "CP-1234",
    ], {
      cwd: repo.path,
      stderr: { write: (text) => { stderr += String(text); } },
    });
    assert.equal(repeated, 2);
    assert.match(stderr, /tenet --help/);
    assert.doesNotMatch(stderr, /tenet work --help/);
  } finally {
    await repo.cleanup();
  }
});

test("assign refuses a station with no loop before writing local files", async () => {
  const repo = await repository("quick", "intake", false);
  try {
    await assert.rejects(
      workAssign("CP-1234", { step: "work" }, { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => {
        const finding = error as { code?: string; message?: string };
        assert.equal(finding.code, "TN-USAGE-WORK");
        assert.match(finding.message ?? "", /Station intake has no loop/);
        return true;
      },
    );
    assert.equal(repo.git(["status", "--short"]).trim(), "");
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

    for (const [index, evaluation] of ["a", "b", "c"].entries()) {
      const id = `01JDF00000000000000000006${index + 1}`;
      await repo.write(`tenet/packets/CP-1234-test/events/${id}.json`, JSON.stringify({
        id,
        prev: [],
        type: "gate",
        work: "CP-1234",
        time: `2026-12-11T10:02:0${index}Z`,
        by: "Judge",
        data: {
          station: "build",
          verdict: "refuse",
          disposition: "blocks",
          tested_revision: evaluation,
          policy_revision: "policy-1",
        },
      }, null, 2) + "\n");
    }
    const thresholdGate = "01JDF000000000000000000063";
    const escalated = await workEscalate(
      "CP-1234",
      "three consecutive failures",
      thresholdGate,
      { cwd: repo.path, now: () => new Date("2026-12-11T10:03:00Z"), actor: "Builder" },
    );
    assert.equal(escalated.result.work?.status, "blocked");
    assert.equal(escalated.result.events.length, 2);
    assert.match(escalated.result.report, /escalations\/escalation-/);
    const repeatedEscalation = await workEscalate(
      "CP-1234",
      "three consecutive failures",
      thresholdGate,
      { cwd: repo.path, now: () => new Date("2026-12-11T10:04:00Z"), actor: "Builder" },
    );
    assert.deepEqual(repeatedEscalation.result.events, []);
    assert.equal(repeatedEscalation.findings[0]?.code, "TN-WORK-DUPLICATE");
    for (const id of escalated.result.events) {
      await rm(path.join(repo.path, "tenet/packets/CP-1234-test/events", `${id}.json`));
    }
    const packetPath = path.join(repo.path, "tenet/packets/CP-1234-test/packet.yaml");
    await repo.write(
      "tenet/packets/CP-1234-test/packet.yaml",
      (await readFile(packetPath, "utf8")).replace("status: blocked", "status: active"),
    );
    const resumed = await workResume("CP-1234", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:05:00Z"),
      actor: "Builder",
    });
    assert.equal(resumed.result.events.length, 2);
    assert.ok(resumed.result.actions.some((action) =>
      action.effect === "escalation" && action.action === "finish-appending"));
    assert.equal(
      (parse(await readFile(packetPath, "utf8")) as { status: string }).status,
      "blocked",
    );
    await repo.write(".tenet/runner/works/CP-1234.json", JSON.stringify({
      host: "copilot-cli",
      boot_id: "boot-1",
      attempt: 1,
      fence: "fence-1",
      launched_at: "2026-12-11T10:00:00Z",
    }) + "\n");
    const withReceipt = await workResume("CP-1234", { cwd: repo.path, now });
    assert.ok(withReceipt.result.actions.some((action) =>
      action.effect === "runner" && action.state === "receipt"));
  } finally {
    await repo.cleanup();
  }
});

test("decide accepts only locally authorized owners and preserves the requested kind", async () => {
  const repo = await repository("quick", "define");
  try {
    const fixture = await workFixture<{
      name: string;
      kind: string;
      decision: string;
      route: string;
    }>("declined-definition");
    const approvalRequest = "01JDF000000000000000000111";
    await repo.write(`tenet/packets/CP-1234-test/events/${approvalRequest}.json`, JSON.stringify({
      id: approvalRequest,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "Shaper",
      data: {
        name: fixture.name,
        kind: fixture.kind,
        options: ["approve", "revise", "stop"],
        definition_digest: "sha256:" + sha256(
          await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/definition.md")),
        ),
        criteria_digest: "sha256:" + sha256(
          await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/criteria.json")),
        ),
      },
    }, null, 2) + "\n");
    await assert.rejects(
      workDecide("CP-1234", approvalRequest, fixture.decision, undefined, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:01:00Z"),
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    const declined = await workDecide("CP-1234", approvalRequest, fixture.decision, undefined, {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:02:00Z"),
      actor: "Owner",
    });
    const decision = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${declined.result.events[0]}.json`,
    ), "utf8")) as { data: { kind: string; option: string; proof: { self_accepted: boolean } } };
    assert.equal(decision.data.kind, fixture.kind);
    assert.equal(decision.data.option, fixture.decision);
    assert.equal(decision.data.proof.self_accepted, true);
    const defineLoop = parse(await readFile(path.join(repo.path, "kit/loops/define.yaml"), "utf8")) as {
      steps: Array<{
        id: string;
        options?: Array<{ option: string; goto: string }>;
      }>;
    };
    assert.equal(
      defineLoop.steps.find((step) => step.id === "approve")
        ?.options?.find((option) => option.option === fixture.decision)?.goto,
      fixture.route,
    );

    const escalationRequest = "01JDF000000000000000000112";
    await repo.write(`tenet/packets/CP-1234-test/events/${escalationRequest}.json`, JSON.stringify({
      id: escalationRequest,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:03:00Z",
      by: "Builder",
      data: {
        name: "escalation",
        kind: "choose",
        options: ["stop", "resume", "revise"],
        proof: "forge-verified",
      },
    }, null, 2) + "\n");
    await assert.rejects(
      workDecide("CP-1234", escalationRequest, "resume", undefined, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:04:00Z"),
        actor: "Owner",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    const localRequest = "01JDF000000000000000000113";
    await repo.write(`tenet/packets/CP-1234-test/events/${localRequest}.json`, JSON.stringify({
      id: localRequest,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:05:00Z",
      by: "Builder",
      data: {
        name: "accept-findings",
        kind: "waive",
        options: ["accept"],
        proof: "local",
      },
    }, null, 2) + "\n");
    await assert.rejects(
      workDecide("CP-1234", localRequest, "accept", undefined, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:06:00Z"),
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
  } finally {
    await repo.cleanup();
  }
});

test("failure thresholds count each station and route only its exact threshold gate", async () => {
  const repo = await repository();
  try {
    const threshold = await workFixture<{
      failing_evaluations: number;
      escalations: number;
      next_action: string;
    }>("stop-threshold");
    const advisory = await workFixture<{
      verdict: string;
      disposition: string;
      failure_count_delta: number;
    }>("disposition-routing");
    const addGate = async (
      id: string,
      station: string,
      subject: string,
      verdict = "refuse",
      disposition = "blocks",
    ) => {
      await repo.write(`tenet/packets/CP-1234-test/events/${id}.json`, JSON.stringify({
        id,
        prev: [],
        type: "gate",
        work: "CP-1234",
        time: "2026-12-11T10:00:00Z",
        by: "Judge",
        data: {
          station,
          verdict,
          disposition,
          tested_revision: subject,
          policy_revision: "policy-1",
        },
      }, null, 2) + "\n");
    };
    await addGate("01JDF000000000000000000121", "build", "a");
    await addGate("01JDF000000000000000000122", "build", "b");
    await addGate("01JDF000000000000000000123", "define", "c");
    await assert.rejects(
      workEscalate("CP-1234", "mixed stations", "01JDF000000000000000000122", {
        cwd: repo.path,
        now,
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    await addGate(
      "01JDF000000000000000000124",
      "build",
      "advisory",
      advisory.verdict,
      advisory.disposition,
    );
    assert.equal(advisory.failure_count_delta, 0);
    await assert.rejects(
      workEscalate("CP-1234", "advisory refusal", "01JDF000000000000000000124", {
        cwd: repo.path,
        now,
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    await addGate("01JDF000000000000000000125", "build", "d");
    const openRequest = "01JDF000000000000000000129";
    await repo.write(`tenet/packets/CP-1234-test/events/${openRequest}.json`, JSON.stringify({
      id: openRequest,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "Judge",
      data: {
        name: "accept-findings",
        options: ["stop", "revise", "accept-with-findings"],
        proof: "forge-verified",
      },
    }, null, 2) + "\n");
    const next = await workNext("CP-1234", { cwd: repo.path, now });
    assert.deepEqual(next.next_actions.map((action) => action.action), ["decide"]);
    const escalated = await workEscalate(
      "CP-1234",
      "three consecutive build failures",
      "01JDF000000000000000000125",
      { cwd: repo.path, now, actor: "Builder" },
    );
    const events = await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events"));
    const escalationRequests = await Promise.all(events
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => JSON.parse(await readFile(path.join(
        repo.path,
        "tenet/packets/CP-1234-test/events",
        name,
      ), "utf8")) as { type: string; data?: { key?: string } }));
    assert.equal(
      escalationRequests.filter((event) =>
        event.type === "decision.requested" && event.data?.key?.startsWith("escalation:")).length,
      threshold.escalations,
    );
    assert.equal(escalated.result.events.length, 2);
    await addGate("01JDF000000000000000000126", "build", "e");
    await assert.rejects(
      workEscalate("CP-1234", "after threshold", "01JDF000000000000000000126", {
        cwd: repo.path,
        now,
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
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
      proposed_events: [
        { type: "work.changed", data: { tasks_done: ["T-1"] } },
        { type: "work.changed", data: { tasks_done: ["T-2"] } },
        { type: "work.changed", data: { tasks_done: ["T-3"] } },
      ],
    };
    await repo.write("result.json", JSON.stringify(result, null, 2) + "\n");
    const accepted = await workResult("CP-1234", "result.json", {
      cwd: repo.path, now, actor: "Builder",
    });
    assert.equal(accepted.result.accepted, true);
    assert.equal(accepted.result.events.length, 3);

    const repeated = await workResult("CP-1234", "result.json", {
      cwd: repo.path, now, actor: "Builder",
    });
    assert.equal(repeated.findings[0]?.code, "TN-WORK-DUPLICATE");
    assert.deepEqual(repeated.result.events, accepted.result.events);

    const eventDirectory = path.join(repo.path, "tenet/packets/CP-1234-test/events");
    assert.equal((await readdir(eventDirectory)).length, 3);

    const digest = JSON.parse(await readFile(path.join(
      repo.path,
      ".tenet/runs/CP-1234/results/build-work-1.json",
    ), "utf8")) as { digest: string };
    const resultPath = path.join(
      repo.path,
      ".tenet/runs/CP-1234/results/build-work-1.json",
    );
    const expectedEvents = new Map(await Promise.all(
      accepted.result.events.map(async (id) => [
        id,
        await readFile(path.join(eventDirectory, `${id}.json`), "utf8"),
      ] as const),
    ));
    await rm(resultPath, { force: true });
    await rm(path.join(eventDirectory, `${accepted.result.events[1]}.json`), { force: true });
    await rm(path.join(eventDirectory, `${accepted.result.events[2]}.json`), { force: true });
    const recovered = await workResume("CP-1234", {
      cwd: repo.path, now: () => new Date("2026-12-11T10:01:00Z"), actor: "Builder",
    });
    assert.deepEqual(recovered.result.events, accepted.result.events.slice(1));
    assert.equal((await readdir(eventDirectory)).length, 3);
    for (const [id, expected] of expectedEvents) {
      assert.equal(await readFile(path.join(eventDirectory, `${id}.json`), "utf8"), expected);
    }
    assert.equal(JSON.parse(await readFile(resultPath, "utf8")).digest, digest.digest);
    const latest = await latestAcceptedResult("CP-1234", { cwd: repo.path });
    assert.equal(latest.digest, digest.digest);

    let stdout = "";
    let stderr = "";
    const exit = await run(
      ["--json", "--offline", "verify", "--run-checks", "--local", "--work", "CP-1234"],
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

test("result rejects deletion tombstones even while the output is absent", async () => {
  const repo = await repository();
  try {
    await repo.write("src/parent/child.ts", "remove me\n");
    const assigned = await workAssign("CP-1234", { step: "work" }, {
      cwd: repo.path, now, actor: "Builder",
    });
    const replacement = "replacement\n";
    await rm(path.join(repo.path, "src/parent"), { recursive: true });
    await repo.write("src/parent", replacement);
    const result = {
      work: "CP-1234",
      step: "work",
      attempt: 1,
      assignment_digest: assigned.result.digest,
      outputs: [
        "src/parent/child.ts@deleted",
        `src/parent@sha256:${sha256(replacement)}`,
      ],
      proposed_events: [],
    };
    await repo.write("deleted-result.json", JSON.stringify(result, null, 2) + "\n");
    await assert.rejects(
      workResult("CP-1234", "deleted-result.json", {
        cwd: repo.path, now, actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
  } finally {
    await repo.cleanup();
  }
});

test("result acceptance refuses events outside the task claim and evidence gates", async () => {
  const repo = await repository();
  try {
    const assigned = await workAssign("CP-1234", { step: "work" }, {
      cwd: repo.path, now, actor: "Builder",
    });
    const output = "src/feature.ts";
    const common = {
      work: "CP-1234",
      step: "work",
      attempt: 1,
      assignment_digest: assigned.result.digest,
      outputs: [`${output}@sha256:${sha256(await readFile(path.join(repo.path, output)))}`],
      evidence: [],
    };
    const invalid = [
      { type: "work.changed", data: { tasks_done: ["T-404"] } },
      { type: "claim.stated", data: { claim: { id: "missing-selector" } } },
      { type: "evidence.recorded", data: { kind: "anything", value: "arbitrary" } },
    ];
    for (const [index, proposed] of invalid.entries()) {
      await repo.write(`invalid-result-${index}.json`, JSON.stringify({
        ...common,
        proposed_events: [proposed],
      }, null, 2) + "\n");
      await assert.rejects(
        workResult("CP-1234", `invalid-result-${index}.json`, {
          cwd: repo.path,
          now: () => new Date(now().getTime() + index),
          actor: "Builder",
        }),
        (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
      );
    }
    assert.deepEqual(
      await readdir(path.join(repo.path, ".tenet/runs/CP-1234/journal")).catch(() => []),
      [],
    );
    assert.deepEqual(
      await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events")).catch(() => []),
      [],
    );
  } finally {
    await repo.cleanup();
  }
});

test("result journals resume identically after each partial-append fixture cut", async () => {
  const fixture = await workFixture<{
    submissions: number;
    proposed_events: number;
    recover_after_appends: number[];
  }>("duplicate-result");
  for (const appendCut of fixture.recover_after_appends) {
    const repo = await repository();
    try {
      const assigned = await workAssign("CP-1234", { step: "work" }, {
        cwd: repo.path,
        now,
        actor: "Builder",
      });
      const output = "src/feature.ts";
      const result = {
        work: "CP-1234",
        step: "work",
        attempt: 1,
        assignment_digest: assigned.result.digest,
        outputs: [`${output}@sha256:${sha256(await readFile(path.join(repo.path, output)))}`],
        evidence: [],
        proposed_events: Array.from(
          { length: fixture.proposed_events },
          (_, index) => ({ type: "work.changed", data: { tasks_done: [`T-${index + 1}`] } }),
        ),
      };
      await repo.write("result.json", JSON.stringify(result, null, 2) + "\n");
      const accepted = await workResult("CP-1234", "result.json", {
        cwd: repo.path,
        now,
        actor: "Builder",
      });
      const eventDirectory = path.join(repo.path, "tenet/packets/CP-1234-test/events");
      const expectedEvents = new Map(await Promise.all(accepted.result.events.map(async (id) => [
        id,
        await readFile(path.join(eventDirectory, `${id}.json`), "utf8"),
      ] as const)));
      const resultPath = path.join(
        repo.path,
        ".tenet/runs/CP-1234/results/build-work-1.json",
      );
      const expectedResult = await readFile(resultPath, "utf8");
      await rm(resultPath, { force: true });
      for (const id of accepted.result.events.slice(appendCut)) {
        await rm(path.join(eventDirectory, `${id}.json`), { force: true });
      }

      const recovered = await workResume("CP-1234", {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:01:00Z"),
        actor: "Builder",
      });
      assert.equal(recovered.result.events.length, fixture.proposed_events - appendCut);
      for (const [id, expected] of expectedEvents) {
        assert.equal(await readFile(path.join(eventDirectory, `${id}.json`), "utf8"), expected);
      }
      assert.equal(await readFile(resultPath, "utf8"), expectedResult);
      for (let submission = 1; submission < fixture.submissions; submission += 1) {
        const repeated = await workResult("CP-1234", "result.json", {
          cwd: repo.path,
          now,
          actor: "Builder",
        });
        assert.equal(repeated.findings[0]?.code, "TN-WORK-DUPLICATE");
      }
    } finally {
      await repo.cleanup();
    }
  }
});

test("an expired assignment lease refuses the result before append", async () => {
  const repo = await repository();
  try {
    const fixture = await workFixture<{
      lease_minutes: number;
      result_after_ms: number;
      error: string;
      state: string;
      next: string;
    }>("expired-lease");
    await workLease("CP-1234", { minutes: fixture.lease_minutes }, {
      cwd: repo.path,
      now,
      actor: "Builder",
    });
    const assigned = await workAssign("CP-1234", { step: "work" }, {
      cwd: repo.path,
      now,
      actor: "Builder",
    });
    const output = "src/feature.ts";
    await repo.write("expired-result.json", JSON.stringify({
      work: "CP-1234",
      step: "work",
      attempt: 1,
      assignment_digest: assigned.result.digest,
      outputs: [`${output}@sha256:${sha256(await readFile(path.join(repo.path, output)))}`],
      evidence: [],
      proposed_events: [],
    }, null, 2) + "\n");
    await assert.rejects(
      workResult("CP-1234", "expired-result.json", {
        cwd: repo.path,
        now: () => new Date(now().getTime() + fixture.result_after_ms),
        actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === fixture.error,
    );
    assert.deepEqual(
      await readdir(path.join(repo.path, ".tenet/runs/CP-1234/journal")).catch(() => []),
      [],
    );
    const resumed = await workResume("CP-1234", {
      cwd: repo.path,
      now: () => new Date(now().getTime() + fixture.result_after_ms),
      actor: "Builder",
    });
    assert.ok(resumed.result.actions.some((action) =>
      action.effect === "lease" &&
      action.state === fixture.state &&
      action.action === fixture.next));
  } finally {
    await repo.cleanup();
  }
});

test("decide refuses expired or stale captured decisions before append", async () => {
  const repo = await repository("quick", "define");
  try {
    const definition = await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/definition.md"));
    const criteria = await readFile(path.join(repo.path, "tenet/packets/CP-1234-test/criteria.json"));
    const requestId = "01JDF000000000000000000114";
    await repo.write(`tenet/packets/CP-1234-test/events/${requestId}.json`, JSON.stringify({
      id: requestId,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "Shaper",
      data: {
        name: "approve-definition",
        kind: "approve",
        options: ["approve"],
        definition_digest: "sha256:" + sha256(definition),
        criteria_digest: "sha256:" + sha256(criteria),
        expires: "2026-12-11T10:01:00Z",
      },
    }, null, 2) + "\n");
    await assert.rejects(
      workDecide("CP-1234", requestId, "approve", undefined, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:01:00Z"),
        actor: "Owner",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );

    await repo.write(`tenet/packets/CP-1234-test/events/${requestId}.json`, JSON.stringify({
      id: requestId,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "Shaper",
      data: {
        name: "approve-definition",
        kind: "approve",
        options: ["approve"],
        definition_digest: "sha256:" + "f".repeat(64),
        criteria_digest: "sha256:" + sha256(criteria),
      },
    }, null, 2) + "\n");
    await assert.rejects(
      workDecide("CP-1234", requestId, "approve", undefined, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:00:30Z"),
        actor: "Owner",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    assert.deepEqual(
      await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events")),
      [`${requestId}.json`],
    );
  } finally {
    await repo.cleanup();
  }
});

test("decide requires a complete binding for proof-local decisions", async () => {
  const repo = await repository("quick", "define");
  try {
    const requestId = "01JDF000000000000000000115";
    const localSubject = { kind: "git-tree", digest: "sha256:" + "a".repeat(64) };
    await repo.write(".tenet/runs/CP-1234/card.json", JSON.stringify({
      work: "CP-1234",
      subject: localSubject,
      card: { evaluation_id: "local-evaluation" },
    }, null, 2) + "\n");
    const request = {
      id: requestId,
      prev: [],
      type: "decision.requested",
      work: "CP-1234",
      time: "2026-12-11T10:00:00Z",
      by: "Shaper",
      data: {
        name: "accept-findings",
        kind: "waive",
        options: ["waive"],
        proof: "local",
        allowed_actors: ["Owner"],
        expires: "2026-12-11T10:01:00Z",
        work: "CP-1234",
        station: "define",
        evaluation: "local-evaluation",
      },
    };
    await repo.write(
      `tenet/packets/CP-1234-test/events/${requestId}.json`,
      JSON.stringify(request, null, 2) + "\n",
    );
    await assert.rejects(
      workDecide("CP-1234", requestId, "waive", undefined, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:00:30Z"),
        actor: "Owner",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    request.data = { ...request.data, subject: localSubject };
    await repo.write(
      `tenet/packets/CP-1234-test/events/${requestId}.json`,
      JSON.stringify(request, null, 2) + "\n",
    );
    const decided = await workDecide("CP-1234", requestId, "waive", undefined, {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:00:30Z"),
      actor: "Owner",
    });
    const event = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${decided.result.events[0]}.json`,
    ), "utf8")) as { data: Record<string, unknown> };
    assert.equal(event.data.work, "CP-1234");
    assert.equal(event.data.station, "define");
    assert.deepEqual(event.data.subject, localSubject);
    assert.equal(event.data.evaluation, "local-evaluation");
  } finally {
    await repo.cleanup();
  }
});

test("quick pull-request work records local runs and projects next actions", async () => {
  const repo = await repository();
  try {
    await repo.write("quick-run.json", JSON.stringify({
      schema_version: 1,
      type: "run.started",
      work: "pr-194",
      by: "runner",
      run_id: runnerRunId(41),
      seq: 0,
      data: {
        actor_chain: ["runner", "copilot-cli", "builder"],
        environment: {
          adapter: "copilot-cli",
          host_version: "1.2.3",
          platform: "win32",
          tested: true,
          allow_untested: false,
          usd_cap: "declared",
        },
      },
    }, null, 2) + "\n");
    const recordedRun = await recordRun("pr-194", "quick-run.json", {
      cwd: repo.path,
      now,
      actor: "Builder",
    });
    assert.equal(recordedRun.result.work?.alias, "pr-194");
    assert.equal(recordedRun.result.events.length, 1);
    const event = JSON.parse(await readFile(path.join(
      repo.path,
      ".tenet/runs/pr-194/events",
      `${recordedRun.result.events[0]}.json`,
    ), "utf8")) as { work: string };
    assert.equal(event.work, "pr-194");
    const next = await sdkWorkNext({
      work: "pr-194",
      cwd: repo.path,
      stdin: process.stdin,
      stdout: process.stdout,
      now,
    });
    assert.equal(next.work.alias, "pr-194");
    assert.equal(next.work.lane, "quick");
    const localRoot = path.join(repo.path, ".tenet/runs/pr-194");
    const localBefore = await fileSnapshot(localRoot);
    const refusals: Array<{ name: string; run: () => Promise<unknown> }> = [
      {
        name: "assign",
        run: () => workAssign("pr-194", { step: "work" }, {
          cwd: repo.path,
          now,
          actor: "Builder",
        }),
      },
      { name: "close", run: () => workClose("pr-194", {}, { cwd: repo.path, now, actor: "Owner" }) },
      {
        name: "decide",
        run: () => workDecide("pr-194", "01JDF000000000000000000142", "approve", undefined, {
          cwd: repo.path,
          now,
          actor: "Owner",
        }),
      },
      {
        name: "escalate",
        run: () => workEscalate("pr-194", "needs an Owner", undefined, {
          cwd: repo.path,
          now,
          actor: "Builder",
        }),
      },
      {
        name: "lease",
        run: () => workLease("pr-194", { minutes: 10 }, { cwd: repo.path, now, actor: "Builder" }),
      },
      {
        name: "move",
        run: () => workMove("pr-194", "build", "local move", {
          cwd: repo.path,
          now,
          actor: "Builder",
        }),
      },
      {
        name: "record pin tests",
        run: () => recordPinTests("pr-194", { cwd: repo.path, now, actor: "Test writer" }),
      },
      {
        name: "release",
        run: () => workRelease("pr-194", "01JDF000000000000000000143", {
          cwd: repo.path,
          now,
          actor: "Builder",
        }),
      },
      {
        name: "resolve",
        run: () => workResolve("pr-194", "01JDF000000000000000000144", "choose this head", {
          cwd: repo.path,
          now,
          actor: "Owner",
        }),
      },
      {
        name: "result",
        run: () => workResult("pr-194", "missing-result.json", {
          cwd: repo.path,
          now,
          actor: "Builder",
        }),
      },
      {
        name: "resume",
        run: () => workResume("pr-194", { cwd: repo.path, now, actor: "Builder" }),
      },
      {
        name: "task done",
        run: () => taskDone("pr-194", "T-1", { cwd: repo.path, now, actor: "Builder" }),
      },
    ];
    for (const refusal of refusals) {
      await assert.rejects(
        refusal.run(),
        (error: unknown) => {
          const finding = error as { code?: string; fix?: string };
          assert.equal(finding.code, "TN-USAGE-WORK", refusal.name);
          if (refusal.name === "decide") assert.match(finding.fix ?? "", /\/tenet approve/);
          return true;
        },
      );
      assert.deepEqual(await fileSnapshot(localRoot), localBefore, refusal.name);
    }
    let stdout = "";
    let stderr = "";
    const exit = await run([
      "decide",
      "01JDF000000000000000000142",
      "--option",
      "approve",
      "--work",
      "pr-194",
    ], {
      cwd: repo.path,
      stdout: { write: (text) => { stdout += String(text); } },
      stderr: { write: (text) => { stderr += String(text); } },
    });
    assert.equal(exit, 2);
    assert.equal(stdout, "");
    assert.match(stderr, /Post `\/tenet approve` on the pull request/);
    assert.deepEqual(await fileSnapshot(localRoot), localBefore, "decide CLI output");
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

test("definition approval binds criteria and judge assignment refuses drift", async () => {
  const repo = await repository("careful", "verify");
  try {
    const criteriaPath = "tenet/packets/CP-1234-test/criteria.json";
    const valid = JSON.parse(await readFile(path.join(repo.path, criteriaPath), "utf8")) as {
      implements: string[];
      acceptance: unknown[];
    };
    valid.implements = ["R-2"];
    await repo.write(criteriaPath, JSON.stringify(valid, null, 2) + "\n");
    await assert.rejects(
      approveDefinition(repo),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    valid.implements = ["R-1"];
    await repo.write(criteriaPath, JSON.stringify(valid, null, 2) + "\n");
    const approved = await approveDefinition(repo);
    const approvalPath = path.join(
      repo.path,
      "tenet/packets/CP-1234-test/events",
      `${approved.result.events[0]}.json`,
    );
    const approval = JSON.parse(await readFile(approvalPath, "utf8")) as {
      data: { definition_digest?: unknown; criteria_digest?: unknown };
    };
    assert.match(String(approval.data.definition_digest), /^sha256:/);
    assert.match(String(approval.data.criteria_digest), /^sha256:/);

    const staleResult = await acceptedResultFixture(
      repo,
      ".tenet/runs/CP-1234/results/build-work-1.json",
      {
      work: "CP-1234",
      step: "work",
      attempt: 1,
      assignment_digest: "sha256:" + "a".repeat(64),
      outputs: [],
      proposed_events: [],
      },
      "2026-12-11T10:00:00Z",
    );
    const latestPath = ".tenet/runs/CP-1234/results/build-repair-1.json";
    const latestResult = await acceptedResultFixture(
      repo,
      latestPath,
      {
        work: "CP-1234",
        step: "repair",
        attempt: 1,
        assignment_digest: "sha256:" + "b".repeat(64),
        outputs: [],
        proposed_events: [],
      },
      "2026-12-11T10:00:01Z",
    );
    assert.notEqual(staleResult.digest, latestResult.digest);
    await repo.write(".tenet/runs/CP-1234/card.json", JSON.stringify({
      work: "CP-1234",
      tested_revision: repo.git(["rev-parse", "HEAD"]).trim(),
      result: { digest: latestResult.digest },
    }) + "\n");
    const assigned = await workAssign("CP-1234", { step: "inspect" }, {
      cwd: repo.path, now, actor: "Judge",
    });
    assert.equal(
      assigned.result.assignment.inputs.find((input) => input.name === "result")?.hash,
      "sha256:" + sha256(await readFile(path.join(
        repo.path,
        ".tenet/runs/CP-1234/results/build-repair-1.json",
      ))),
    );
    const canonicalLatest = await readFile(path.join(repo.path, latestPath), "utf8");
    const tampered = JSON.parse(canonicalLatest) as Record<string, unknown>;
    tampered.step = "tampered";
    await repo.write(latestPath, JSON.stringify(tampered, null, 2) + "\n");
    await assert.rejects(
      workAssign("CP-1234", { step: "inspect" }, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:00:01Z"),
        actor: "Judge",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
    await repo.write(latestPath, canonicalLatest);
    await repo.write(criteriaPath, JSON.stringify({ ...valid, "x-drift": true }, null, 2) + "\n");
    await assert.rejects(
      workAssign("CP-1234", { step: "inspect" }, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:00:01Z"),
        actor: "Judge",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
    );
  } finally {
    await repo.cleanup();
  }
});

test("independent pin uses the work's configured base and is idempotent", async () => {
  const repo = await repository("careful", "define");
  try {
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    const packetPath = path.join(repo.path, "tenet/packets/CP-1234-test/packet.yaml");
    await repo.write(
      "tenet/packets/CP-1234-test/packet.yaml",
      (await readFile(packetPath, "utf8")) + `x-base: ${base}\nx-base-commit: ${base}\n`,
    );
    // A real check, so that the pinned case runs on the base and fails there: the feature is not in it yet.
    await repo.write("tenet.yaml", (await readFile(path.join(repo.path, "tenet.yaml"), "utf8")).replace("checks: {}",
      "checks:\n  test:\n    setup: []\n    run: node --test --test-reporter=junit --test-reporter-destination=.tenet/reports/test.xml\n" +
      "    report: junit\n    report_from: file"));
    await repo.write("src/feature.ts", "export const feature = 1;\n");
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "work change"]);

    // A pinned case is one that a test proves; the shared fixture's item is proven by a check.
    const criteriaPath = path.join(repo.path, "tenet/packets/CP-1234-test/criteria.json");
    await repo.write("tenet/packets/CP-1234-test/criteria.json",
      (await readFile(criteriaPath, "utf8")).replace('"check"', '"test"'));
    await approveDefinition(repo);
    const assigned = await workAssign("CP-1234", { step: "tests" }, {
      cwd: repo.path, now, actor: "Test writer",
    });
    await repo.write("test/feature.test.ts",
      'const test = require("node:test");\ntest("[AB-1] a test result is accepted", () => require("node:assert").equal(require("../src/feature.ts").feature, 1));\n');
    const testBytes = await readFile(path.join(repo.path, "test/feature.test.ts"));
    await repo.write("writer-result.json", JSON.stringify({
      work: "CP-1234",
      step: "tests",
      attempt: 1,
      assignment_digest: assigned.result.digest,
      outputs: [`test/feature.test.ts@sha256:${sha256(testBytes)}`],
      evidence: ["R-1-BASELINE-FAIL"],
      proposed_events: [],
    }, null, 2) + "\n");
    await workResult("CP-1234", "writer-result.json", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:01:00Z"),
      actor: "Test writer",
    });
    // Otherwise the nested `node --test` reports to this test run instead of writing its report file.
    const context = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    const pinned = await recordPinTests("CP-1234", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:02:00Z"),
      actor: "Test writer",
    }).finally(() => { if (context !== undefined) process.env.NODE_TEST_CONTEXT = context; });
    const pin = JSON.parse(await readFile(path.join(
      repo.path,
      "tenet/packets/CP-1234-test/pins",
      `${pinned.result.pin.id}.json`,
    ), "utf8")) as {
      baseline: { subject: { digest: string } };
      definition_approval: string;
      definition_digest: string;
    };
    const expected = await subject(base, { records_dir: "tenet" }, { cwd: repo.path });
    assert.equal(pin.baseline.subject.digest, expected.digest);
    assert.match(pin.definition_approval, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    assert.match(pin.definition_digest, /^sha256:/);
    const repeated = await recordPinTests("CP-1234", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:03:00Z"),
    });
    assert.deepEqual(repeated.result.events, []);
    assert.equal(repeated.findings[0]?.code, "TN-WORK-DUPLICATE");
    const pinPath = path.join(
      repo.path,
      "tenet/packets/CP-1234-test/pins",
      `${pinned.result.pin.id}.json`,
    );
    const canonicalPin = await readFile(pinPath, "utf8");
    await repo.write(
      pinPath.replace(repo.path + path.sep, "").replaceAll("\\", "/"),
      canonicalPin.replaceAll("\n", "\r\n"),
    );
    const crlfRepeated = await recordPinTests("CP-1234", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:04:00Z"),
    });
    assert.deepEqual(crlfRepeated.result.events, []);
    assert.equal(crlfRepeated.findings[0]?.code, "TN-WORK-DUPLICATE");
    await repo.write(
      "tenet/packets/CP-1234-test/packet.yaml",
      (await readFile(packetPath, "utf8")).replace("stage: define", "stage: build"),
    );
    const assignedForBuild = await workAssign("CP-1234", { step: "work" }, {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:05:00Z"),
      actor: "Builder",
    });
    assert.equal(
      assignedForBuild.result.assignment.inputs.find((input) => input.name === "tests")?.source,
      `pin:${pinned.result.pin.id}`,
    );

    const tampered = JSON.parse(canonicalPin) as {
      baseline: { result: string };
    };
    tampered.baseline.result = "inconclusive";
    await repo.write(
      pinPath.replace(repo.path + path.sep, "").replaceAll("\\", "/"),
      `${JSON.stringify(tampered, null, 2)}\n`,
    );
    await assert.rejects(
      recordPinTests("CP-1234", { cwd: repo.path, now }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-PIN",
    );
    await assert.rejects(
      workAssign("CP-1234", { step: "work" }, { cwd: repo.path, now, actor: "Builder" }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-PIN",
    );
  } finally {
    await repo.cleanup();
  }
});

test("independent pin refuses an authenticated payload with an arbitrary ID", async () => {
  const repo = await repository("careful", "define");
  try {
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    const packetPath = "tenet/packets/CP-1234-test/packet.yaml";
    await repo.write(
      packetPath,
      (await readFile(path.join(repo.path, packetPath), "utf8")) +
        `x-base: ${base}\nx-base-commit: ${base}\n`,
    );
    await repo.write("src/feature.ts", "export const feature = 1;\n");
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "work change"]);
    await approveDefinition(repo);

    const assigned = await workAssign("CP-1234", { step: "tests" }, {
      cwd: repo.path, now, actor: "Test writer",
    });
    const output = "test/feature.test.ts";
    await repo.write(output, "assert.equal(feature, 1);\n");
    const bytes = await readFile(path.join(repo.path, output));
    await repo.write("writer-result.json", JSON.stringify({
      work: "CP-1234",
      step: "tests",
      attempt: 1,
      assignment_digest: assigned.result.digest,
      outputs: [`${output}@sha256:${sha256(bytes)}`],
      evidence: ["R-1-BASELINE-FAIL"],
      proposed_events: [],
    }, null, 2) + "\n");
    await workResult("CP-1234", "writer-result.json", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:01:00Z"),
      actor: "Test writer",
    });
    const pinned = await recordPinTests("CP-1234", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:02:00Z"),
      actor: "Test writer",
    });

    const pinPath = path.join(
      repo.path,
      "tenet/packets/CP-1234-test/pins",
      `${pinned.result.pin.id}.json`,
    );
    const original = JSON.parse(await readFile(pinPath, "utf8")) as Record<string, unknown>;
    const { digest: _digest, ...pinBody } = original;
    const arbitraryId = "f".repeat(64);
    const arbitraryBody = { ...pinBody, id: arbitraryId };
    const arbitraryPin = {
      ...arbitraryBody,
      digest: "sha256:" + sha256(jcs(arbitraryBody)),
    };
    const eventDirectory = path.join(repo.path, "tenet/packets/CP-1234-test/events");
    for (const name of await readdir(eventDirectory)) {
      const filename = path.join(eventDirectory, name);
      const event = JSON.parse(await readFile(filename, "utf8")) as {
        type: string;
        data?: { kind?: unknown; pin?: unknown };
      };
      if (event.type === "evidence.recorded" &&
          event.data?.kind === "pin" &&
          event.data.pin === pinned.result.pin.id) {
        await rm(filename);
      }
    }
    await rm(pinPath);
    await repo.write(
      `tenet/packets/CP-1234-test/pins/${arbitraryId}.json`,
      JSON.stringify(arbitraryPin, null, 2) + "\n",
    );
    const eventId = ulid(new Date("2026-12-11T10:04:00Z"));
    await repo.write(
      `tenet/packets/CP-1234-test/events/${eventId}.json`,
      JSON.stringify({
        id: eventId,
        prev: [],
        type: "evidence.recorded",
        work: "CP-1234",
        time: "2026-12-11T10:04:00Z",
        by: "Test writer",
        data: {
          kind: "pin",
          pin: arbitraryId,
          digest: arbitraryPin.digest,
          producer: { source: "local" },
        },
      }, null, 2) + "\n",
    );
    await repo.write(
      packetPath,
      (await readFile(path.join(repo.path, packetPath), "utf8")).replace("stage: define", "stage: build"),
    );

    await assert.rejects(
      workAssign("CP-1234", { step: "work" }, {
        cwd: repo.path,
        now: () => new Date("2026-12-11T10:05:00Z"),
        actor: "Builder",
      }),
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

test("close records an authorized close-work decision before cancellation", async () => {
  const repo = await repository("quick");
  try {
    await assert.rejects(
      workClose("CP-1234", { cancel: true, reason: "withdrawn" }, {
        cwd: repo.path, now, actor: "Builder",
      }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-AUTHORITY",
    );
    assert.equal((await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events")).catch(() => []))
      .length, 0);
    const closed = await workClose("CP-1234", { cancel: true, reason: "withdrawn" }, {
      cwd: repo.path, now, actor: "Owner",
    });
    assert.equal(closed.result.work?.endpoint, "cancelled");
    const events = await Promise.all(
      (await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events")))
        .map(async (name) => JSON.parse(await readFile(path.join(
          repo.path,
          "tenet/packets/CP-1234-test/events",
          name,
        ), "utf8")) as Record<string, unknown>),
    );
    const decision = events.find((event) => event.type === "decision.made");
    assert.equal(decision?.data?.name, "close-work");
    assert.equal(decision?.data?.option, "cancelled");
    assert.equal(decision?.data?.target, "CP-1234");
    assert.equal((decision?.data?.subject as { kind?: string })?.kind, "git-tree");
  } finally {
    await repo.cleanup();
  }
});

test("verify --run-checks --local --work pr-<n> refuses with TN-USAGE-WORK and writes nothing", async () => {
  const repo = await repository();
  try {
    await repo.write("tenet.yaml", [
      "standard: 0.1.0-alpha.0",
      "kit_path: kit",
      "level: observe",
      "paths: {records: tenet}",
      "owners: [{id: owner, name: Owner, roles: [owner]}]",
      "stop: {failing_evaluations: 3}",
      "checks:",
      "  test:",
      `    run: ${JSON.stringify("node -e \"require('node:fs').writeFileSync('ran.txt', '1')\"")}`,
      "    report: none",
      "    report_from: file",
      "",
    ].join("\n"));
    repo.git(["add", "tenet.yaml"]);
    repo.git(["commit", "--quiet", "-m", "configure check"]);

    const worktreeSnapshot = async () => {
      const top = await readdir(repo.path, { withFileTypes: true });
      const entries: Record<string, string> = {};
      for (const entry of top) {
        if (entry.name === ".git") continue;
        const full = path.join(repo.path, entry.name);
        if (entry.isDirectory()) {
          for (const [sub, content] of Object.entries(await fileSnapshot(full))) {
            entries[`${entry.name}/${sub}`] = content;
          }
        } else if (entry.isFile()) {
          entries[entry.name] = (await readFile(full)).toString("base64");
        }
      }
      return entries;
    };

    const before = await worktreeSnapshot();
    let stdout = "";
    let stderr = "";
    const exit = await run([
      "verify",
      "--run-checks",
      "--local",
      "--work",
      "pr-194",
    ], {
      cwd: repo.path,
      now,
      stdout: { write: (text) => { stdout += String(text); } },
      stderr: { write: (text) => { stderr += String(text); } },
    });
    assert.equal(exit, 2);
    assert.equal(stdout, "");
    assert.match(stderr, /TN-USAGE-WORK/);
    assert.match(stderr, /pull request/);
    assert.deepEqual(await worktreeSnapshot(), before);

    let jsonOut = "";
    let jsonErr = "";
    const jsonExit = await run([
      "--json",
      "--offline",
      "verify",
      "--run-checks",
      "--local",
      "--work",
      "pr-194",
    ], {
      cwd: repo.path,
      now,
      stdout: { write: (text) => { jsonOut += String(text); } },
      stderr: { write: (text) => { jsonErr += String(text); } },
    });
    assert.equal(jsonExit, 2);
    assert.equal(jsonErr, "");
    const envelope = JSON.parse(jsonOut) as {
      ok: boolean;
      command: string;
      errors: Array<{ code?: string; fix?: string }>;
    };
    assert.equal(envelope.ok, false);
    assert.equal(envelope.command, "verify");
    assert.equal(envelope.errors[0]?.code, "TN-USAGE-WORK");
    assert.match(envelope.errors[0]?.fix ?? "", /pull request/);
    assert.deepEqual(await worktreeSnapshot(), before);
  } finally {
    await repo.cleanup();
  }
});

