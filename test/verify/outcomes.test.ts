import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run as runCli } from "../../dist/cli.js";
import { sha256 } from "../../dist/core/hash.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { recordAll } from "../../dist/verify/record.js";
import { fakeTty } from "../helpers/fakeTty.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { emptyDeps } from "./build.ts";
import { projectBoard, renderBoard } from "../../dist/views/board.js";
import { selectedOutcomes } from "../../scripts/pilot-metrics.mjs";
import { test } from "node:test";
import { validate } from "../../dist/core/schema.js";
import { parseAcceptance } from "../../dist/reports/index.js";
import { loadPolicy } from "../../dist/policy/index.js";
import type { Event, ProofCard } from "../../dist/types/generated.js";
import { GitHubForge, type PullRequest } from "../../dist/verify/forge.js";
import { deriveOutcome, projectOutcomes, type OutcomeCard, type OutcomeInput, type OutcomePull } from "../../dist/verify/outcomes.js";
import { GitRecords, keepRecord, type RecordsStore } from "../../dist/verify/records.js";

const createdAt = "2026-12-22T01:00:00Z";
const mergedAt = "2026-12-22T02:00:00Z";
const editedAt = "2026-12-22T03:00:00Z";
const head = "a".repeat(40);
const base = "b".repeat(40);
const restPull = {
  number: 1, title: "Merged change", body: "REST description", created_at: createdAt,
  updated_at: editedAt, merged_at: mergedAt, merge_commit_sha: head, node_id: "PR_fixture",
  head: { sha: head }, base: { sha: base },
};

test("[AB-1] merged pull metadata binds description text to its edit time", async () => {
  for (const [lastEditedAt, totalCount, expected] of [
    [editedAt, 1, editedAt],
    [null, 0, null],
    [null, 1, "unknown"],
    [undefined, 0, "unknown"],
  ] as const) {
    const forge = new GitHubForge("fixture/project", async (method, resource, body) => {
      if (resource !== "/graphql") return { status: 200, data: [restPull] };
      assert.equal(method, "POST");
      assert.deepEqual(Reflect.get(body as object, "variables"), { id: restPull.node_id });
      return { status: 200, data: { data: { node: {
        id: restPull.node_id, body: "GraphQL description", lastEditedAt, userContentEdits: { totalCount },
      } } } };
    });
    const [pull] = await forge.findPullRequests(head);
    assert.equal(pull?.title, restPull.title);
    assert.equal(pull?.createdAt, createdAt);
    assert.equal(pull?.body, expected === "unknown" ? restPull.body : "GraphQL description");
    assert.equal(pull?.lastEditedAt, expected);
  }
});

test("[AB-1] forge errors leave the description edit time unknown", async () => {
  const forge = new GitHubForge("fixture/project", async (_method, resource) => {
    if (resource === "/graphql") throw new Error("forge unavailable");
    return { status: 200, data: [restPull] };
  });
  const [pull] = await forge.findPullRequests(head);
  assert.equal(pull?.updatedAt, editedAt);
  assert.equal(pull?.lastEditedAt, "unknown");
});

const evaluatedAt = new Date("2026-12-22T04:00:00.100Z");
const body = "## Acceptance\n- [AB-2] The fixture passes";
const acceptance = parseAcceptance(body);
const pull: OutcomePull = { number: 1, title: restPull.title, createdAt, mergedAt, mergeCommit: head, lastEditedAt: null };
const passing = {
  evaluation_id: "example", tested: { commit: head }, acceptance_digest: acceptance.digest,
  items: [{ id: "AB-2", result: "passed", coverage: "confirmed" }],
  tests: { report: "ok", total: 1, failed: 0, failing: [] }, weakening: { found: false, not_checked: [] },
  protected: [], workflow_changed: false, rules: [],
} satisfies OutcomeCard;
const greenRun = { head, branch: "main", default_branch: "main", conclusion: "success" };
const proofInput: OutcomeInput = {
  card: passing, run: greenRun, pull, acceptance, touchesPacket: false, unavailable: false,
  checkFailedAfterPass: false, ruleModes: { budget: "advise" }, level: "protect", existingEvents: [], now: evaluatedAt,
};

test("[AB-2] a green unchanged merge gets one integrated close, including an edit at the merge time", () => {
  const first = deriveOutcome(proofInput);
  assert.ok(first);
  assert.deepEqual(first, deriveOutcome(proofInput));
  const [created, closed] = first.events;
  assert.equal(created?.work, "pr-1");
  assert.equal(created?.time, createdAt);
  assert.equal(closed?.time, "2026-12-22T04:00:00Z");
  assert.deepEqual(closed?.prev, [created?.id]);
  assert.equal(closed?.data?.endpoint, "integrated");
  assert.equal(closed?.data?.signed, false);
  assert.equal(deriveOutcome({ ...proofInput, existingEvents: first.events }), null);
  const unchanged = deriveOutcome({ ...proofInput, pull: { ...pull, lastEditedAt: mergedAt } });
  assert.deepEqual(unchanged, first);
  const signed = deriveOutcome({ ...proofInput, level: "verify", card: { ...passing, signed: true } });
  assert.equal(signed?.events.at(-1)?.data?.signed, true);
  const lowTrust = deriveOutcome({ ...proofInput, level: "protect", card: { ...passing, signed: true } });
  assert.equal(lowTrust?.events.at(-1)?.data?.signed, false);
});

test("[AB-3] each failed quick condition is recorded with its own reason", () => {
  const cases: Array<[string[], Partial<OutcomeInput>]> = [
    [["no-acceptance"], { acceptance: parseAcceptance("") }],
    [["no-acceptance", "acceptance-malformed"], { acceptance: parseAcceptance("## Acceptance\n- missing ID") }],
    [["acceptance-malformed"], { acceptance: { ...acceptance, problems: parseAcceptance("## Acceptance\n- missing ID").problems } }],
    [["edited-after-merge"], { pull: { ...pull, lastEditedAt: editedAt } }],
    [["edit-time-unknown"], { pull: { ...pull, lastEditedAt: "unknown" } }],
    [["item-not-passed:AB-2"], { card: { ...passing, items: [] } }],
    [["item-not-passed:AB-2"], { card: { ...passing, items: [{ id: "AB-2", result: "failed", coverage: "confirmed" }] } }],
    [["coverage-not-confirmed:AB-2"], { card: { ...passing, items: [{ id: "AB-2", result: "passed", coverage: "not-confirmed" }] } }],
    [["item-not-passed:AB-2"], { card: { ...passing, acceptance_digest: "wrong" } }],
    [["tests-failed"], { card: { ...passing, tests: { ...passing.tests, failed: 1, failing: ["failed"] } } }],
    [["tests-failed"], { checkFailedAfterPass: true }],
    [["tests-weakened"], { card: { ...passing, weakening: { ...passing.weakening, found: true } } }],
    [["weakening-not-checked"], { card: { ...passing, weakening: { ...passing.weakening, not_checked: ["unknown"] } } }],
    [["protected-changed"], { card: { ...passing, protected: ["tenet.yaml"] } }],
    [["workflow-changed"], { card: { ...passing, workflow_changed: true } }],
    [["rule-refused:budget"], { ruleModes: { budget: "enforce" }, card: { ...passing, rules: [{ rule: "budget", mode: "advise", would_block: true }] } }],
  ];
  for (const [unsatisfied, override] of cases) {
    const close = deriveOutcome({ ...proofInput, ...override })?.events.at(-1);
    assert.deepEqual(close?.data?.claims, { all_satisfied: false, unsatisfied });
    assert.equal(close?.data?.endpoint, "implemented-unverified");
  }
  const advice = deriveOutcome({ ...proofInput, card: { ...passing, rules: [{ rule: "budget", mode: "advise", would_block: true }] } });
  assert.equal(advice?.events.at(-1)?.data?.endpoint, "integrated");
});

test("[AB-4] red, unreported, non-default, packet and unavailable evaluations append nothing", () => {
  for (const override of [
    { unavailable: true },
    { touchesPacket: true },
    { pull: { ...pull, mergeCommit: base } },
    { run: { ...greenRun, branch: "feature" } },
    { run: { head, branch: "main", default_branch: "main" } },
    { run: { ...greenRun, conclusion: "failure" } },
    { card: { ...passing, tests: { ...passing.tests, report: "missing" } } },
    { card: { ...passing, tests: { ...passing.tests, report: "malformed" } } },
    { card: { ...passing, tests: { ...passing.tests, total: 0 } } },
  ] satisfies Array<Partial<OutcomeInput>>) assert.equal(deriveOutcome({ ...proofInput, ...override }), null);
});

test("[AB-5] an existing creation is reused and the close names all open heads", () => {
  const created = deriveOutcome(proofInput)?.events[0];
  assert.ok(created);
  const heads = ["01KVD4A4G0T1K7Z6Z1FN5X7Y7Q", "01KVD4A4G0T1K7Z6Z1FN5X7Y7R"];
  const notes: Event[] = heads.map((id) => ({ id, prev: [created.id], work: created.work, type: "evidence.recorded" }));
  const open = deriveOutcome({ ...proofInput, existingEvents: [created, ...notes] });
  assert.equal(open?.events.length, 1);
  assert.deepEqual(open?.events[0]?.prev, heads);
  const note = { ...notes[0]!, prev: [] };
  const withoutCreation = deriveOutcome({ ...proofInput, existingEvents: [note] });
  assert.equal(withoutCreation?.events[0]?.type, "work.created");
  assert.deepEqual(withoutCreation?.events[1]?.prev, [note.id, withoutCreation?.events[0]?.id].sort());
});

test("[AB-6] the projection sorts work IDs and retains titles and unverified rows", () => {
  const a = deriveOutcome(proofInput);
  const b = deriveOutcome({ ...proofInput, pull: { ...pull, number: 2 }, acceptance: parseAcceptance("") });
  assert.ok(a && b);
  const outcomes = projectOutcomes(new Map([["pr-2", b.events], ["pr-1", a.events]]));
  assert.deepEqual(outcomes.map(({ work, endpoint }) => [work, endpoint]), [
    ["pr-1", "integrated"], ["pr-2", "implemented-unverified"],
  ]);
  assert.equal(outcomes[0]?.title, restPull.title);
  assert.equal(outcomes[0]?.created_at, createdAt);
  assert.equal(outcomes[0]?.verified_at, "2026-12-22T04:00:00Z");
  assert.deepEqual(outcomes[1]?.claims, { all_satisfied: false, unsatisfied: ["no-acceptance"] });
  assert.deepEqual(projectOutcomes(new Map([["pr-1", a.events.slice(1)]])), []);
});

test("[AB-7] proof shares an atomic write with outcomes, and invalid events leave the proof intact", async () => {
  let snapshot = { tip: null as string | null, files: {} as Record<string, string> };
  let attempts = 0;
  const writes: Record<string, string>[] = [];
  const store: RecordsStore = {
    async read() { return snapshot; },
    async write(previous, files) {
      assert.equal(previous, snapshot);
      writes.push(files);
      attempts++;
      if (attempts === 1) return false;
      snapshot = { tip: "saved", files: { ...snapshot.files, ...files } };
      return true;
    },
  };
  const { card: _card, existingEvents: _events, ...outcome } = proofInput;
  const input = {
    work: "pr-1", run: { id: "7", attempt: 1 }, at: evaluatedAt.toISOString(), startedAt: mergedAt,
    card: passing as ProofCard, outcome: { ...outcome, signed: false },
  };
  assert.equal(await keepRecord(store, input, async () => {}), true);
  assert.deepEqual(writes[0], writes[1]);
  const eventPaths = Object.keys(snapshot.files).filter((key) => key.startsWith("works/pr-1/events/"));
  assert.equal(eventPaths.length, 2);
  assert.ok(snapshot.files["proof/pr-1/example/7-1.json"]);
  const board = JSON.parse(snapshot.files["board/board.json"] ?? "null");
  assert.equal(validate("board", board).ok, true);
  assert.equal(board.read.records, null);
  assert.equal(board.work_outcomes[0].work, "pr-1");
  assert.equal(await keepRecord(store, input), true);
  assert.equal(attempts, 2);

  snapshot.files["board/board.json"] = JSON.stringify({ ...board, "x-trial": { preserve: true } });
  const second = { ...input, work: "pr-2", run: { id: "8", attempt: 1 }, outcome: { ...input.outcome, pull: { ...pull, number: 2 } } };
  assert.equal(await keepRecord(store, second), true);
  const rebuilt = JSON.parse(snapshot.files["board/board.json"] ?? "null");
  assert.deepEqual(rebuilt, { ...board, "x-trial": { preserve: true }, work_outcomes: rebuilt.work_outcomes });
  assert.deepEqual(rebuilt.work_outcomes.map(({ work }) => work), ["pr-1", "pr-2"]);

  const malformed = "works/pr-3/events/01KVD4A4G0T1K7Z6Z1FN5X7Y7Q.json";
  snapshot.files[malformed] = "{";
  const previousBoard = snapshot.files["board/board.json"];
  const third = { ...input, work: "pr-3", run: { id: "9", attempt: 1 }, outcome: { ...input.outcome, pull: { ...pull, number: 3 } } };
  assert.equal(await keepRecord(store, third), true);
  assert.ok(snapshot.files["proof/pr-3/example/9-1.json"]);
  assert.equal(snapshot.files[malformed], "{");
  assert.equal(snapshot.files["board/board.json"], previousBoard);
  assert.equal(Object.keys(snapshot.files).filter((name) => name.startsWith("works/pr-3/")).length, 1);
});

test("[AB-8] recorder retries a rejected records push and later completes unavailable outcomes", async (t) => {
  const repo = await tmpRepo("outcomes-publication");
  const storage = await tmpRepo("outcomes-remote");
  t.after(repo.cleanup);
  t.after(storage.cleanup);
  const remote = path.join(storage.path, "origin.git");
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0", "paths: {records: ./tenet/}", "checks: {unit: {run: npm test, report: junit}}", "",
  ].join("\n"));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "Fixture policy"]);
  repo.git(["branch", "-M", "main"]);
  repo.git(["clone", "--bare", repo.path, remote]);
  repo.git(["remote", "add", "origin", remote]);

  const gitRecords = new GitRecords(repo.path);
  let rejectNext = false;
  let rejections = 0;
  const records: RecordsStore = {
    read: (paths) => gitRecords.read(paths),
    async write(snapshot, files, message) {
      if (rejectNext) {
        rejectNext = false;
        const board = JSON.parse(snapshot.files["board/board.json"] ?? "null");
        assert.equal(await gitRecords.write(snapshot, {
          "concurrent.json": "{}\n",
          "board/board.json": JSON.stringify({ ...board, "x-concurrent": true }),
        }, "concurrent writer"), true);
        const stale = await gitRecords.write(snapshot, files, message);
        assert.equal(stale, false);
        rejections++;
        return stale;
      }
      return gitRecords.write(snapshot, files, message);
    },
  };
  async function merge(number: number, packet = false, strategy: "merge" | "squash" | "rebase" = "merge") {
    let previous = repo.git(["rev-parse", "HEAD"]).trim();
    const branch = `feature-${number}`;
    repo.git(["checkout", "-qb", branch]);
    await repo.write(`test/quick-${number}.test.ts`, 'test("[AB-2] The fixture passes", () => {});\n');
    if (packet) await repo.write("tenet/packets/CP-0004/definition.md", "# Native packet\n");
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "Add acceptance test"]);
    const feature = repo.git(["rev-parse", "HEAD"]).trim();
    repo.git(["checkout", "-q", "main"]);
    if (strategy === "squash") {
      repo.git(["merge", "--squash", branch]);
      repo.git(["commit", "-qm", `Squash greeting change (#${number})`]);
    } else if (strategy === "rebase") {
      repo.git(["commit", "--allow-empty", "-qm", "Advance default branch"]);
      previous = repo.git(["rev-parse", "HEAD"]).trim();
      repo.git(["checkout", "-q", branch]);
      repo.git(["rebase", "main"]);
      repo.git(["checkout", "-q", "main"]);
      repo.git(["merge", "--ff-only", branch]);
    } else {
      repo.git(["merge", "--no-ff", "-m", `Merge pull request #${number} from fixture/${branch}`, branch]);
    }
    repo.git(["push", "origin", "main"]);
    const tested = repo.git(["rev-parse", "HEAD"]).trim();
    return { ...pull, body, number, head: feature, base: previous, mergeCommit: tested };
  }

  const repository = "fixture/project";
  async function deliver(pulls: PullRequest[], id: string, attempt = 1, bundleAvailable = true, pushBase?: string) {
    const candidate = pulls[0];
    assert.ok(candidate?.mergeCommit);
    const tested = candidate.mergeCommit;
    const run = {
      id, attempt, workflow: "Tenet tests", repository, head: tested, branch: "main",
      default_branch: "main", event: "push", conclusion: "success", startedAt: mergedAt,
    };
    const report = Buffer.from('<testsuite><testcase name="[AB-2] The fixture passes"/></testsuite>');
    const model = {
      schema_version: 1, "x-repository": repository,
      run: { id, attempt, job: "verify", index: 0, workflow: run.workflow },
      tested: { commit: tested, head: tested, base: pushBase ?? candidate.base, kind: "head" },
      checks: [{
        name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "report.xml",
        report_sha256: sha256(report), inputs: [],
      }],
    };
    const bundle = decodeBundle(new Map([["bundle.json", Buffer.from(JSON.stringify(model))], ["report.xml", report]]));
    return recordAll({ kind: "workflow_run", repository, run, base: pushBase ?? candidate.base, policyBase: candidate.base }, {
      ...emptyDeps, verifyLock: async () => {},
      ...(id === "106" ? {
        policy: async (ref, cwd) => ({
          ...await loadPolicy({ ref, cwd }), standard: "0.1.0-alpha.2", rules: { "citations-valid": "enforce" },
        }),
        check: async () => ({
          findings: [{ code: "TN-REVIEW-CITE", severity: "error", rule: "citations-valid", file: null, line: null,
            message: "Fixture citation refused by policy.", fix: "Use a declared citation." }],
          summary: { errors: 1, warnings: 0, advises: 0 },
        }),
      } : {}),
      specification: async () => ({ blessed: true, requirements: [], blessings_changed: [] }),
    }, {
      cwd: repo.path, now: () => evaluatedAt, version: "0.4.0", records, render: () => "",
      publishCheck: false, waitForRetry: async () => {},
      checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
      forge: {
        async findPullRequests() { return pulls; },
        async getPullRequest(number) {
          const found = pulls.find((item) => item.number === number);
          assert.ok(found);
          return found;
        },
        async latestRun() { return run; },
        async downloadBundles() {
          return { total: 1, missing: bundleAvailable ? 0 : 1, bundles: bundleAvailable ? [bundle] : [] };
        },
        async upsertCheckRun() { assert.fail("default branch run attempted to publish a check"); },
      },
    });
  }
  const first = await merge(1);
  const other = { ...first, number: 2, body: "" };
  const firstDeliveries = await deliver([first, other], "101");
  assert.ok(firstDeliveries.every(({ wrote }) => wrote));
  const before = await gitRecords.read(["board/board.json"]);
  assert.deepEqual(JSON.parse(before.files["board/board.json"] ?? "null").work_outcomes.map(({ work, endpoint }) => [work, endpoint]), [
    ["pr-1", "integrated"], ["pr-2", "implemented-unverified"],
  ]);
  assert.ok((await deliver([first, other], "101")).every(({ wrote }) => wrote));
  assert.equal((await gitRecords.read([])).tip, before.tip);

  const later = await merge(3);
  assert.equal((await deliver([later], "102", 1, false))[0]?.wrote, true);
  const unavailable = await gitRecords.read(["board/board.json", "works/"]);
  assert.equal(unavailable.files["board/board.json"], before.files["board/board.json"]);
  assert.ok(!Object.keys(unavailable.files).some((name) => name.startsWith("works/pr-3/")));

  rejectNext = true;
  assert.equal((await deliver([later], "102", 2))[0]?.wrote, true);
  assert.equal(rejections, 1);
  const kept = await gitRecords.read(["board/board.json", "works/", "concurrent.json"]);
  assert.equal(kept.files["concurrent.json"], "{}\n");
  const packet = await merge(4, true);
  assert.equal((await deliver([packet], "103"))[0]?.wrote, true);
  const packetSnapshot = await gitRecords.read(["board/board.json", "works/", "proof/pr-4/latest"]);
  assert.equal(packetSnapshot.files["board/board.json"], kept.files["board/board.json"]);
  assert.ok(packetSnapshot.files["proof/pr-4/latest"]);
  assert.ok(!Object.keys(packetSnapshot.files).some((name) => name.startsWith("works/pr-4/")));
  const board = JSON.parse(kept.files["board/board.json"] ?? "null");
  assert.equal(validate("board", board).ok, true);
  assert.equal(board["x-concurrent"], true);
  assert.deepEqual(board.work_outcomes.map(({ work }) => work), ["pr-1", "pr-2", "pr-3"]);
  assert.ok(board.work_outcomes.every(({ signed }) => signed === false));
  assert.equal(Object.keys(kept.files).filter((name) => name.startsWith("works/")).length, 6);
  assert.equal(repo.git(["for-each-ref", "refs/tenet/staging"]), "");

  const quick = await merge(5);
  assert.equal((await deliver([quick], "104", 1, true, packet.base))[0]?.wrote, true);
  const enforced = await deliver([{ ...quick, number: 6 }], "106");
  assert.equal(enforced[0]?.wrote, true);
  const multiPush = await gitRecords.read(["board/board.json"]);
  const rows = JSON.parse(multiPush.files["board/board.json"] ?? "null").work_outcomes;
  assert.ok(rows.some(({ work, endpoint }) => work === "pr-5" && endpoint === "integrated"));
  assert.deepEqual(rows.find(({ work }) => work === "pr-6")?.claims, {
    all_satisfied: false, unsatisfied: ["rule-refused:citations-valid"],
  });

  const asOf = "2026-12-22T05:00:00Z";
  const io = fakeTty();
  assert.equal(await runCli(["board", "--fetch", "--json"], {
    cwd: repo.path, ...io, now: () => new Date(asOf), checkEnvironment: false,
  }), 0, io.stdout.text);
  const view = JSON.parse(io.stdout.text).result;
  assert.equal(view.read.records, multiPush.tip);
  assert.ok(view.flow.verified_per_week_by_lane.value.quick > 0);
  const announcement = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL("../../scripts/announcement-gate.mjs", import.meta.url)),
    "--cwd", repo.path, "--ref", "main", "--as-of", asOf, "--json",
  ], { encoding: "utf8" }));
  assert.equal(announcement.counts.verified, 3);
  const pilot = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL("../../scripts/pilot-metrics.mjs", import.meta.url)),
    "--cwd", repo.path, "--as-of", asOf,
  ], { encoding: "utf8" }));
  assert.equal(pilot.records.tip, multiPush.tip);
  assert.equal(pilot.v_h1.verified_changes.value, 0);
  assert.equal(pilot.v_m3.lead_time_hours.by_lane.quick.median.sample_size, 3);

  for (const [number, strategy] of [[7, "squash"], [8, "rebase"]] as const) {
    await t.test(`records a ${strategy}-merged pull request at its resulting commit`, async () => {
      const change = await merge(number, false, strategy);
      assert.notEqual(change.mergeCommit, change.head);
      const parents = repo.git(["rev-list", "--parents", "-n", "1", change.mergeCommit]).trim().split(" ");
      assert.deepEqual(parents, [change.mergeCommit, change.base]);
      const [result] = await deliver([change], String(100 + number));
      assert.equal(result?.wrote, true);
      assert.equal(result?.card.tested.commit, change.mergeCommit);
      const snapshot = await gitRecords.read(["board/board.json", "works/"]);
      const rows = JSON.parse(snapshot.files["board/board.json"] ?? "null").work_outcomes;
      const row = rows.find(({ work }) => work === `pr-${number}`);
      assert.equal(row?.endpoint, "integrated");
      assert.equal(row?.tested_commit, change.mergeCommit);
      assert.equal(Object.keys(snapshot.files).filter((file) => file.startsWith(`works/pr-${number}/events/`)).length, 2);
    });
  }
});

test("[AB-9] an invalid board keeps proof and events and rerun rebuilds after repair", async () => {
  const boardPath = "board/board.json";
  for (const payload of ["{", JSON.stringify({ schema_version: 1, as_of: 42 })]) {
    let snapshot = { tip: null as string | null, files: { [boardPath]: payload } as Record<string, string> };
    const store: RecordsStore = {
      async read() { return snapshot; },
      async write(_previous, files) {
        snapshot = { tip: "saved", files: { ...snapshot.files, ...files } };
        return true;
      },
    };
    const { card: _card, existingEvents: _events, ...outcome } = proofInput;
    const input = {
      work: "pr-1", run: { id: "7", attempt: 1 }, at: evaluatedAt.toISOString(), startedAt: mergedAt,
      card: passing as ProofCard, outcome: { ...outcome, signed: false },
    };
    assert.equal(await keepRecord(store, input), true);
    assert.equal(snapshot.files[boardPath], payload);
    assert.ok(snapshot.files["proof/pr-1/example/7-1.json"]);
    assert.equal(Object.keys(snapshot.files).filter((name) => name.startsWith("works/")).length, 2);
    snapshot.files[boardPath] = JSON.stringify({
      schema_version: 1, as_of: mergedAt, read: { main: head, records: null, branches: [] },
      specs: [], pending_blessings: [], spec_debt: [],
    });
    assert.equal(await keepRecord(store, input), true);
    assert.equal(JSON.parse(snapshot.files[boardPath] ?? "null").work_outcomes?.[0]?.work, "pr-1");
    assert.equal(Object.keys(snapshot.files).filter((name) => name.startsWith("works/")).length, 2);
  }
});

test("[AB-10] historical rows with contradictory or missing claims are excluded from reader counts", () => {
  const checked = { lane: "quick", endpoint: "integrated", created_at: createdAt, verified_at: mergedAt } as const;
  const work_outcomes = [
    { ...checked, work: "pr-1", signed: true, claims: { all_satisfied: true, unsatisfied: [] } },
    { ...checked, work: "pr-2", signed: false, claims: { all_satisfied: true, unsatisfied: [] } },
    { ...checked, work: "pr-3", signed: true, claims: { all_satisfied: false, unsatisfied: ["tests-failed"] } },
    { ...checked, work: "pr-4", signed: true },
    { ...checked, work: "pr-5" },
  ];
  const board = projectBoard({ work_outcomes }, evaluatedAt);
  assert.equal(board.flow?.verified_per_week_by_lane?.sample_size, 2);
  assert.deepEqual(selectedOutcomes({ work_outcomes }, -Infinity, evaluatedAt.getTime()).map(({ work }) => work), ["pr-1", "pr-2"]);
});

test("board labels none, some and all counted outcomes as unsigned", () => {
  for (const signatures of [[true, true], [true, false], [false, false]]) {
    const work_outcomes = signatures.map((signed, index) => ({
      lane: "quick" as const, endpoint: "integrated" as const, work: `pr-${index + 1}`,
      created_at: createdAt, verified_at: mergedAt, signed,
      claims: { all_satisfied: true, unsatisfied: [] },
    }));
    const board = projectBoard({ work_outcomes }, evaluatedAt);
    const unsigned = signatures.filter((signed) => !signed).length;
    const json = JSON.parse(JSON.stringify(board));
    assert.equal(json.flow.verified_per_week_by_lane.sample_size, 2);
    assert.equal(json.flow.verified_per_week_by_lane.unsigned_count, unsigned);
    assert.match(renderBoard(board).markdown, new RegExp(`Verified per week by lane.*unsigned ${unsigned}\\b`));
  }
});
