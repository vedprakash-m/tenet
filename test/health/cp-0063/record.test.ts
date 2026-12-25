import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { renderCheckSummary } from "../../../dist/verify/card.js";
import { decisionRevision } from "../../../dist/verify/decisions.js";
import { makeRequest } from "../../../dist/verify/decisions.js";
import { decodeBundle } from "../../../dist/verify/bundle.js";
import { healthScopeDigest } from "../../../dist/verify/health.js";
import { healthBasisDigest, overlayPath } from "../../../dist/verify/health-tighten.js";
import { record } from "../../../dist/verify/record.js";
import { persistDecisionAnswer } from "../../../dist/verify/records.js";
import { retainDecisionPresentation, retainDecisionRequest } from "../../../dist/verify/records.js";
import { readIntegrationAnchor } from "../../../dist/verify/health-anchor.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

type Change = "unrelated" | "floor" | "redelivery-floor" | "waiver-basis" | "waiver-expired" | "records-unavailable" | "policy-unavailable" | "replaced" | "target-moved";
const at = "2026-12-08T12:00:00Z";
const fixture = JSON.parse(readFileSync("pkg/conformance/health/p08-native-enforce/input.json", "utf8"));

type IntegrationOptions = { anchor: boolean; enforced: boolean; pull?: boolean; level?: "observe" | "protect" | "verify";
  /** A block in the policy that no decision approves. */
  unapproved?: boolean;
  /** Every write of the integration index is refused. */
  refuseIndex?: boolean;
  /** The open pull request under review adds the anchor block, naming itself. */
  adds?: { approval_pr?: number; known?: boolean } };

async function candidate(t: TestContext, change: Change, integration?: IntegrationOptions,
  strict?: { level: "assure"; asked: Array<boolean | undefined> }) {
  const repo = await tmpRepo("cp0063-record");
  t.after(repo.cleanup);
  const policy = structuredClone(fixture.policy);
  policy.level = strict?.level ?? integration?.level ?? (integration?.enforced ? "verify" : "observe");
  if (integration && !integration.enforced) policy.rules["health-ratchet"] = "advise";
  policy.specs = { id_prefix: "R" };
  policy.paths = { records: "tenet" };
  policy.checks.unit = { run: "fixture", report: "junit" };
  const indicator = policy.health.indicators["payment-health"];
  const scope = healthScopeDigest(indicator, { ...policy.areas.payments, source: "tenet.yaml" });
  const report = JSON.parse(readFileSync("pkg/conformance/health/n26-one-line-regression/report.json", "utf8"));
  report.scope_digest = scope;
  const [finding] = report.entries[0].findings;
  const key = "sha256:" + sha256(jcs({ rule_id: finding.rule_id, file: finding.file, symbol: finding.symbol, snippet_hash: finding.snippet_hash }));
  const floor = structuredClone(fixture.baseline);
  const entry = floor.entries["payments::payment-health"];
  entry.scope_digest = scope;
  entry.allowed_counts = { [key]: 2 };
  if (integration?.unapproved) {
    policy.health.integration_anchor = { repository: "fixture/project", default_branch: "main", commit: "0".repeat(40),
      sequence: 0, health_floor: "sha256:" + "0".repeat(64), approval_pr: 7 };
  }
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write(".tenet/health-baseline.json", JSON.stringify(floor));
  await repo.write("src/payments/a.ts", "before\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write("src/payments/a.ts", "after\n");
  await repo.write("test/feature.test.ts", '// [AB-1]\ntest("[AB-1] passes", () => {});\n');
  if (integration?.adds) {
    policy.health.integration_anchor = { repository: "fixture/project", default_branch: "main", commit: base,
      sequence: 0, health_floor: "sha256:" + sha256(Buffer.from(JSON.stringify(floor))),
      approval_pr: integration.adds.approval_pr ?? 7 };
    await repo.write("tenet.yaml", JSON.stringify(policy));
  }
  repo.git(["add", "."]); repo.git(["commit", "-qm", "tested"]);
  const tested = repo.git(["rev-parse", "HEAD"]).trim();
  const repository = "fixture/project";
  const run = { repository, id: "77", attempt: 1, head: tested, workflow: "Tenet tests",
    event: integration?.adds ? "pull_request" : integration ? "push" : "merge_group",
    ...(integration ? { branch: "main" } : {}),
    default_branch: "main", conclusion: "success", startedAt: at };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const bytes = Buffer.from(JSON.stringify(report));
  const bundle = decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: run.id, attempt: 1, workflow: run.workflow, job: "test", index: 0 },
      tested: { commit: tested, head: tested, base, kind: integration ? "head" : "merge-candidate" },
      ...(!integration ? { "x-candidate-id": "candidate-63", "x-candidate-ref": "refs/heads/queue/main/candidate-63",
        "x-member-work": ["pr-7"] } : {}),
      checks: [
        { name: "check-payments", exit_code: 0, outcome: "success", duration_ms: 1, report: "health.json",
          inputs: policy.checks["check-payments"].inputs, report_sha256: sha256(bytes) },
        { name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml",
          inputs: [], report_sha256: sha256(xml) },
      ],
    }))],
    ["health.json", bytes], ["unit.xml", xml],
  ]));
  const files: Record<string, string> = {};
  if (integration?.adds?.known) {
    files["decisions/" + "3".repeat(64) + ".json"] = JSON.stringify({ kind: "waive", name: "accept-health-regression",
      target: "payment-health", expiry: "2027-01-08T12:00:00Z" });
  }
  const posted: string[] = [];
  if (change === "waiver-expired") {
    files["observations/pr-7/" + "1".repeat(64) + ".json"] = JSON.stringify({
      kind: "decision-observation",
      data: { repository, pr: 7, observation: { forge_actor: "pay-owner" }, decision: {
        kind: "waive", name: "accept-health-regression", evaluation_id: "candidate-evaluation",
        // Authorship is read only for a delegated answer.
        ...(strict ? { "x-delegation": "grant-1" } : {}),
        request_id: "sha256:" + "2".repeat(64),
        subject: { kind: "commit", digest: decisionRevision(tested), base: decisionRevision(base) },
        target: "payment-health", scope: { area: "payments", indicator: "payment-health" },
        actor: "payments", reason: "an authorized waiver", expiry: "2026-12-08T12:01:00Z",
        proof: { strength: "forge-verified", via: "review", policy_revision: decisionRevision(base) },
      } },
    });
  }
  let tip = 0;
  let refreshed = false;
  let candidateReads = 0;
  let evaluations = 0;
  const published: string[] = [];
  const pull = { number: 7, head: tested, base, body: "## Acceptance\n- [AB-1] passes\n",
    ...(integration?.adds ? { author: "someone" } : {}) };
  const records = {
    read: async (paths: string[]) => {
      if (refreshed && change === "records-unavailable" && paths.includes(overlayPath)) throw new Error("ref cannot be read");
      return { tip: String(tip), files: { ...files } };
    },
    readDecisions: async () => ({ tip: String(tip), files: { ...files } }),
    readFiledDecisions: async () => ({ tip: String(tip), files: { ...files } }),
    write: async (snapshot: { tip: string | null }, changed: Record<string, string>) => {
      if (snapshot.tip !== String(tip)) return false;
      if (integration?.refuseIndex && Object.keys(changed).some((name) => name.startsWith("health/integrations/"))) return false;
      Object.assign(files, changed);
      tip++;
      return true;
    },
  };
  const pair = generateKeyPairSync("ed25519");
  const keptEvidence: Record<string, string> = {};
  const evidence = {
    read: async () => ({ tip: null, files: { ...keptEvidence } }),
    write: async (_snapshot: unknown, changed: Record<string, string>) => { Object.assign(keptEvidence, changed); return true; },
  };
  let now = new Date(at);
  let mergeTime = at;
  const runRecorder = () => record({ kind: "workflow_run", repository, run, base }, {
    check: async () => {
      evaluations++;
      refreshed = true;
      if (change === "waiver-expired") now = new Date("2026-12-08T12:01:00Z");
      tip++;
      if (change === "floor" || change === "waiver-basis" || change === "redelivery-floor" && evaluations > 1) {
        const entries = structuredClone(floor.entries);
        if (change !== "waiver-basis") entries["payments::payment-health"].allowed_counts[key] = 1;
        entries["payments::payment-health"].reset_seq = 0;
        files[overlayPath] = JSON.stringify({ schema_version: 1, main_commit: base, floor_sha256: sha256(JSON.stringify(floor)),
          health_basis_digest: healthBasisDigest(entries, change === "waiver-basis" ? { waiver: "2026-12-08T12:01:00Z" } : {}), snapshot_sha256: "sha256:" + "a".repeat(64), entries });
      }
      return { findings: [] };
    },
    touched: async () => [], deltas: async () => [],
    policy: async (ref: string) => {
      if (refreshed && change === "policy-unavailable") throw new Error("policy unavailable");
      return integration?.adds ? JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])) : policy;
    },
    verifyLock: async () => {},
    specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
  }, {
    cwd: repo.path, now: () => now, version: "0.2.0", render: renderCheckSummary, records,
    ...(integration ? {
      evidence, signingKey: { private_key: pair.privateKey, key_id: "fixture" },
      ...(integration.anchor ? { healthIntegrationAnchor: { commit: base, seq: 4 } } : {}),
    } : {}),
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    currentCandidateRevision: async (ref) => {
      if (ref === "refs/heads/main") return change === "target-moved" ? tested : base;
      candidateReads++;
      return refreshed && change === "replaced" ? base : tested;
    },
    forge: {
      getPullRequest: async () => pull,
      findPullRequests: async () => integration?.adds ? [pull] : integration?.pull ? [{ ...pull, head: base, mergedAt: mergeTime, mergeCommit: tested,
        title: "merge", createdAt: "2026-12-08T11:00:00Z", lastEditedAt: null }] : [],
      latestRun: async () => run,
      downloadBundles: async () => ({ bundles: [bundle], total: 1, missing: 0 }),
      upsertCheckRun: async ({ summary }) => { published.push(summary); },
      ...(strict ? { pullRequestCommitters: async (_number: number, everyAccount?: boolean) => {
        strict.asked.push(everyAccount);
        throw new Error("a commit has no linked account");
      } } : {}),
      ...(integration?.adds ? { postDecisionRequest: async (_number: number, markdown: string) => {
        posted.push(markdown);
        return { visible_source_id: String(posted.length), presented_at: at };
      } } : {}),
    },
  });
  const result = await runRecorder();
  now = new Date(now.getTime() + 86_400_000);
  return { result, published, candidateReads, files, keptEvidence, posted, records, repo, base, tested, policy, runAgain: (time = mergeTime) => {
    mergeTime = time;
    return runRecorder();
  } };
}

test("a fresh merge-candidate report discloses detection after an unrelated records append", async (t) => {
  const { result, published, candidateReads } = await candidate(t, "unrelated");
  assert.equal(candidateReads, 2);
  assert.match(result.card.why.map(({ text }) => text).join("\n"), /merge safety: detected/);
  assert.match(published.join("\n"), /refresh before merging/i);
});

for (const [change, reason] of [
  ["floor", "basis_changed"], ["waiver-basis", "basis_changed"], ["waiver-expired", "waiver_expired"], ["target-moved", "basis_changed"], ["replaced", "candidate_superseded"],
  ["records-unavailable", "required_control_unavailable"], ["policy-unavailable", "required_control_unavailable"],
] as const) {
  test("the recorder exposes " + reason + " when " + change, async (t) => {
    const { result, published } = await candidate(t, change);
    assert.match(result.card.why.map(({ text }) => text).join("\n"), new RegExp(reason));
    assert.match(published.join("\n"), new RegExp(reason));
  });
}


test("at assure a merge-queue candidate asks for every committer account", async (t) => {
  const asked: Array<boolean | undefined> = [];
  await candidate(t, "waiver-expired", undefined, { level: "assure", asked });
  assert.ok(asked.length, "the waivers' authorship is read");
  assert.deepEqual([...new Set(asked)], [true]);
});

test("integration inventory keeps every first-parent commit and only exact observed facts", async (t) => {
  const repo = await tmpRepo("cp0063-inventory");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "reviewed anchor"]);
  const anchor = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["commit", "--allow-empty", "-qm", "unobserved integration"]);
  const first = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["commit", "--allow-empty", "-qm", "observed integration"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const fact = { integrated_at: at, work_ids: ["pr-7"], evaluation_id: "evaluation", waiver_decision_ids: [] };
  const { readHealthIntegrationInventory } = await import("../../../dist/verify/health-merge-record.js");
  const facts = new Map([[head, fact]]);
  assert.deepEqual(await readHealthIntegrationInventory(repo.path, anchor, head, facts), [
    { commit: first, first_parent: anchor },
    { commit: head, first_parent: first, fact },
  ]);
  assert.deepEqual(await readHealthIntegrationInventory(repo.path, head, head, facts), []);
  const tree = repo.git(["rev-parse", "HEAD^{tree}"]).trim();
  const unrelated = repo.git(["commit-tree", tree, "-m", "not an ancestor"]).trim();
  await assert.rejects(readHealthIntegrationInventory(repo.path, unrelated, head, facts), /reviewed anchor/);
});


test("absent reviewed anchor is explicitly unknown and cannot hold a lane", async (t) => {
  const { result, files } = await candidate(t, "unrelated", { anchor: false, enforced: true });
  const why = result.card.why.map(({ text }) => text).join("\n");
  assert.match(why, /integration.*unknown.*no reviewed anchor/i);
  assert.doesNotMatch(why, /new express and quick work there should wait/i);
  assert.equal(Object.keys(files).some((name) => name.startsWith("health/integrations/")), false);
});

test("without the policy key the integration line is what it was before", async (t) => {
  const { result, keptEvidence } = await candidate(t, "unrelated", { anchor: false, enforced: true });
  assert.deepEqual(result.card.why.filter(({ text }) => text.startsWith("integration")).map(({ text }) => text),
    ["integration readiness: unknown · no reviewed anchor"]);
  assert.equal(Object.keys(keptEvidence).some((name) => name.endsWith("/work-integrated.json")), false);
});

test("an unapproved block in the default branch's policy is unknown with its reason and holds nothing", async (t) => {
  const { result, files, keptEvidence } = await candidate(t, "unrelated", { anchor: false, enforced: true, unapproved: true });
  const why = result.card.why.map(({ text }) => text).join("\n");
  assert.match(why, /integration readiness: unknown · the reviewed anchor is not on the default branch's first-parent history/);
  assert.doesNotMatch(why, /quick work there should wait/);
  assert.equal(Object.keys(keptEvidence).some((name) => name.endsWith("/work-integrated.json")), false);
  assert.equal(Object.keys(files).some((name) => name.startsWith("health/integrations/")), false);
});

test("a recorded gap holds enforced readiness immediately and declines after 24 hours", async (t) => {
  const { result, runAgain, files } = await candidate(t, "unrelated", { anchor: true, enforced: true });
  const why = result.card.why.map(({ text }) => text).join("\n");
  assert.match(why, /integration readiness.*unknown.*new express and quick work there should wait/i);
  assert.match(why, /integration readiness: unknown · merge safety found a gap in docs, payments; new express and quick work there should wait; Tenet does not stop it yet/);
  assert.doesNotMatch(why, /work held/i);
  assert.ok(Object.keys(files).some((name) => name.startsWith("health/integrations/")));
  const later = await runAgain();
  assert.match(later.card.why.map(({ text }) => text).join("\n"), /integration readiness.*declined · merge safety found a gap open for 24 hours in docs, payments; new express and quick work there should wait; Tenet does not stop it yet/i);
});

test("the same gap is shown without a lane hold in an advisory project", async (t) => {
  const { result, runAgain } = await candidate(t, "unrelated", { anchor: true, enforced: false });
  for (const card of [result.card, (await runAgain()).card]) {
    const why = card.why.map(({ text }) => text).join("\n");
    assert.match(why, /integration readiness.*(?:unknown|declined).*advisory/i);
    assert.doesNotMatch(why, /new express and quick work there should wait/i);
  }
});

test("the recorder stores a signed fact for the forge's exact merge commit and time", async (t) => {
  const { keptEvidence, result, files } = await candidate(t, "unrelated", { anchor: true, enforced: true, pull: true });
  const signed = Object.entries(keptEvidence).find(([name]) => name.endsWith("/work-integrated.json"));
  assert.ok(signed);
  const fact = JSON.parse(signed[1]).receipt.data;
  assert.equal(fact.integration_commit, result.card.tested.commit);
  assert.equal(fact.integrated_at, at);
  assert.deepEqual(fact.work_ids, ["pr-7"]);
  assert.equal(result.card.why.some(({ text }) => /integration readiness.*ready/i.test(text)), true);
});

test("a competing integration receipt remains a visible provenance issue", async (t) => {
  const { runAgain } = await candidate(t, "unrelated", { anchor: true, enforced: true, pull: true });
  const changed = await runAgain("2026-12-08T12:01:00Z");
  const why = changed.card.why.map(({ text }) => text).join("\n");
  assert.match(why, /integration readiness.*unknown.*new express and quick work there should wait/i);
  assert.match(why, /integration provenance unresolved/i);
});

test("a conflict that no index write keeps is said on the proof card", async (t) => {
  const { runAgain } = await candidate(t, "unrelated", { anchor: true, enforced: true, pull: true, refuseIndex: true });
  const changed = await runAgain("2026-12-08T12:01:00Z");
  assert.match(changed.card.why.map(({ text }) => text).join("\n"), /a competing receipt was delivered and could not be recorded/);
});

test("an advisory redelivery can report a new floor while keeping the immutable proof", async (t) => {
  const { result, runAgain } = await candidate(t, "redelivery-floor");
  assert.equal(result.conclusion, "success");
  assert.equal(result.wrote, true);
  const refreshed = await runAgain();
  assert.match(refreshed.card.why.map(({ text }) => text).join("\n"), /basis_changed/);
  assert.equal(refreshed.conclusion, "success");
  assert.equal(refreshed.wrote, true);
  assert.doesNotMatch(refreshed.card.degraded.join("\n"), /results not kept/);
});

for (const level of ["observe", "protect", "verify"] as const) {
  test("integration evidence signing follows the attest level: " + level, async (t) => {
    const { keptEvidence, result, files } = await candidate(t, "unrelated", {
      anchor: true, enforced: level === "verify", pull: true, level,
    });
    const written = Object.keys(keptEvidence);
    assert.equal(written.some((name) => name.endsWith("/work-integrated.json")), level === "verify");
    if (level !== "verify") {
      assert.deepEqual(written, []);
      assert.equal(Object.keys(files).some((name) => name.startsWith("health/integrations/")), false);
      assert.match(result.card.why.map(({ text }) => text).join("\n"), /integration readiness.*unknown.*advisory/i);
    }
  });
}

const owner = "pay-owner";

async function opened(t: TestContext, adds: NonNullable<IntegrationOptions["adds"]> = {}) {
  const world = await candidate(t, "unrelated", { anchor: false, enforced: false, level: "protect", adds });
  const request = world.posted.find((text) => text.includes("integration"));
  const evaluation = /@([0-9a-f]+)/.exec(request ?? "")?.[1] ?? "";
  let sent = 0;
  const answer = (actor: string, line: string) => persistDecisionAnswer({
    pr: 7, store: world.records, current: { evaluation_id: evaluation, commit: world.tested },
    event: { kind: "issue_comment", repository: "fixture/project", source_id: `comment-${++sent}`,
      content_digest: "sha256:" + String(sent).repeat(64), created_at: "2026-12-08T13:00:00Z", actor_login: actor,
      body: `${line} @${evaluation}` },
  });
  // The pull request is merged by fast forward, and the next push to the default branch reads the block.
  const start = () => readIntegrationAnchor({
    cwd: world.repo.path, head: world.tested, repository: "fixture/project", default_branch: "main",
    policy: async (ref) => JSON.parse(world.repo.git(["show", `${ref}:tenet.yaml`])),
    records: world.records,
    forge: { getPullRequest: async () => ({ number: 7, head: world.tested, base: world.base, body: "", author: "someone",
      mergedAt: "2026-12-08T14:00:00Z", mergeCommit: world.tested }) },
  });
  return { ...world, request, answer, start };
}

const account = () => fixture.policy.owners[0].forge_accounts?.[0] ?? owner;

test("opening the change posts one request, and its approval gives the next push a valid start", async (t) => {
  const { request, posted, answer, start, base, runAgain } = await opened(t);
  assert.ok(request, "no request was posted");
  assert.match(request, /change-policy|approve/i);
  for (const part of ["fixture/project", "main", base, "sha256:", "#7"]) assert.ok(request.includes(part), part);
  assert.match((await start()).reason!, /not approved/);
  await answer(account(), "/tenet approve");
  assert.deepEqual(await start(), { anchor: { commit: base, seq: 0 }, known: [] });
  await runAgain();
  assert.equal(posted.filter((text) => text.includes("integration")).length, 1);
});

test("an account the policy does not allow approves nothing", async (t) => {
  const { answer, start } = await opened(t);
  await answer("stranger", "/tenet approve");
  assert.match((await start()).reason!, /not approved/);
});

test("a stop answer refuses the start, also after an approval", async (t) => {
  const { answer, start } = await opened(t);
  await answer(account(), "/tenet approve");
  await answer(account(), "/tenet pick 1");
  assert.match((await start()).reason!, /refused or withdrawn/);
});

test("an approval does not cover the block after it is edited", async (t) => {
  const { answer, start, repo, policy, tested, records, base } = await opened(t);
  await answer(account(), "/tenet approve");
  policy.health.integration_anchor.commit = tested;
  await repo.write("tenet.yaml", JSON.stringify(policy));
  repo.git(["commit", "-qam", "edit the block"]);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  const result = await readIntegrationAnchor({
    cwd: repo.path, head, repository: "fixture/project", default_branch: "main", records,
    policy: async (ref) => JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])),
    forge: { getPullRequest: async () => ({ number: 7, head, base, body: "", author: "someone",
      mergedAt: "2026-12-08T14:00:00Z", mergeCommit: head }) },
  });
  assert.equal(result.anchor, undefined);
});

test("no request without a change to the block, and none for a block naming another pull request", async (t) => {
  const plain = await candidate(t, "unrelated", { anchor: false, enforced: false, level: "protect", adds: { approval_pr: 8 } });
  assert.equal(plain.posted.filter((text) => text.includes("integration")).length, 0);
  assert.match(plain.result.card.why.map(({ text }) => text).join("\n"), /names pull request #8/);
});

test("what is already open at adoption is listed in the request and stays visible afterwards", async (t) => {
  const { request, answer, start } = await opened(t, { known: true });
  assert.match(request!, /payment-health waived until 2027-01-08/);
  await answer(account(), "/tenet approve");
  assert.deepEqual((await start()).known, ["payment-health waived until 2027-01-08T12:00:00Z"]);
});

test("an approval still lands after the pull request's evaluation has changed", async (t) => {
  const { answer, start, base, records } = await opened(t);
  await records.write(await records.read([]), { "proof/pr-7/latest":
    JSON.stringify({ id: "77", attempt: 2, startedAt: at, evaluation_id: "after-an-edited-description" }) + "\n" }, "later");
  await answer(account(), "/tenet approve");
  assert.deepEqual(await start(), { anchor: { commit: base, seq: 0 }, known: [] });
});

test("with two requests on one pull request, approving only the other one gives no start", async (t) => {
  const { answer, start, base, records, tested } = await opened(t);
  const files = Object.entries((await records.readDecisions(7)).files);
  const parsed = (prefix: string) => files.filter(([name]) => name.startsWith(prefix)).map(([, raw]) => JSON.parse(raw));
  const [presentation] = parsed("decisions/presentations/");
  const stored = parsed("decisions/").find((value) => value.request_id === presentation.request_id && value.question);
  const { request_id: _, ...input } = stored;
  const other = makeRequest({ ...input, target: "rules.health-ratchet", evaluation_id: "0123456789abcdef" });
  assert.equal(await retainDecisionRequest(records, other), true);
  assert.equal(await retainDecisionPresentation(records, other,
    { ...presentation, request_id: other.request_id, evaluation_id: other.evaluation_id, visible_source_id: "2" }), true);
  const answered = await persistDecisionAnswer({
    pr: 7, store: records, current: { evaluation_id: other.evaluation_id, commit: tested },
    event: { kind: "issue_comment", repository: "fixture/project", source_id: "comment-other",
      content_digest: "sha256:" + "9".repeat(64), created_at: "2026-12-08T13:00:00Z", actor_login: account(),
      body: `/tenet approve @${other.evaluation_id}` },
  });
  assert.equal(answered.result.decision?.target, "rules.health-ratchet");
  assert.equal((await start()).anchor, undefined);
  await answer(account(), "/tenet approve");
  assert.deepEqual((await start()).anchor, { commit: base, seq: 0 });
});
