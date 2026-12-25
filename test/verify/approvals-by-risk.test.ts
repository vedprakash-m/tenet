import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { sha256 } from "../../dist/core/hash.js";
import { renderCheckSummary } from "../../dist/verify/card.js";
import { decodeBundle } from "../../dist/verify/bundle.js";
import { decisionRevision, makeRequest } from "../../dist/verify/decisions.js";
import { record } from "../../dist/verify/record.js";
import { GitRecords, persistDecisionAnswer, retainDecisionPresentation, retainDecisionRequest } from "../../dist/verify/records.js";
import { reconstructWork } from "../../dist/views/reconstruction.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

// [CP-0034] B6: approvals by risk, through the real recorder and real GitRecords.
const repository = "fixture/project";
const now = "2026-12-24T12:00:00Z";
const fixture = JSON.parse(readFileSync("pkg/conformance/health/p08-native-enforce/input.json", "utf8"));
const h = (value: string) => `sha256:${sha256(Buffer.from(value))}`;
const definition = "A real definition.\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
  acceptance: [{ id: "AB-1", text: "Works", class: "outcome", methods: ["test"], pass_rule: "binary", test_ids: [] }] });

type Review = { actor: string; state?: string; at?: string; old?: boolean };
type Setup = { committers?: string[] | null; bobAlso?: string[];
  level?: "observe" | "protect" | "verify"; lane?: string | null; baseLane?: string; definedBy?: string;
  author?: string; reviews?: Review[]; noReviews?: boolean; storedDismissal?: string; raised?: number; unlisted?: boolean;
  forgedBy?: string; secondPacket?: string; packetText?: string;
};

async function world(t: TestContext, setup: Setup = {}) {
  const repo = await tmpRepo("b6-approvals");
  const origin = await tmpRepo("b6-records-origin");
  t.after(repo.cleanup);
  t.after(origin.cleanup);
  repo.git(["remote", "add", "origin", origin.path]);
  const policy = structuredClone(fixture.policy);
  delete policy.health;
  delete policy.rules["health-ratchet"];
  policy.level = setup.level ?? "verify";
  policy.specs = { id_prefix: "R" };
  policy.paths = { records: "tenet" };
  policy.checks = { unit: { run: "fixture", report: "junit" } };
  delete policy.lane_checks;
  policy.owners = [{ id: "ann", forge_accounts: ["Ann", "ann-alt"] }, { id: "bob", forge_accounts: ["bob", ...(setup.bobAlso ?? [])] }];
  policy.bots = [{ id: "robot", forge_accounts: ["robot"] }];
  delete policy.approvals;
  if (!setup.unlisted) policy.approvals = setup.raised === undefined ? {} : { quick: setup.raised };
  const commit = (message: string) => { repo.git(["add", "."]); repo.git(["commit", "--allow-empty", "-qm", message]); return repo.git(["rev-parse", "HEAD"]).trim(); };
  const folder = "tenet/packets/CP-0001-change";
  const packet = (lane: string | null) => `id: CP-0001\ntitle: A change\nlane: ${lane}\n`;
  await repo.write("tenet.yaml", JSON.stringify(policy));
  await repo.write("src/a.ts", "before\n");
  if (setup.baseLane) await repo.write(`${folder}/packet.yaml`, packet(setup.baseLane));
  const base = commit("base");
  await repo.write("src/a.ts", "after\n");
  await repo.write("test/feature.test.ts", '// [AB-1]\ntest("[AB-1] passes", () => {});\n');
  const lane = setup.lane === undefined ? "deep" : setup.lane;
  if (lane !== null) {
    await repo.write(`${folder}/packet.yaml`, packet(lane));
    await repo.write(`${folder}/definition.md`, definition);
    await repo.write(`${folder}/criteria.json`, criteria);
  }
  if (setup.packetText !== undefined) await repo.write(`${folder}/packet.yaml`, setup.packetText);
  if (setup.secondPacket) {
    const other = "tenet/packets/CP-0002-other";
    await repo.write(`${other}/packet.yaml`, `id: CP-0002\ntitle: Another change\nlane: ${setup.secondPacket}\n`);
    await repo.write(`${other}/definition.md`, definition);
    await repo.write(`${other}/criteria.json`, criteria);
  }
  const head = commit("pull request");
  const records = new GitRecords(repo.path);
  const files: Record<string, string> = {};
  const review = (id: string, state: string, digest: string) => ({ forge_source_id: id, state, created_at: "2026-12-24T10:00:00Z",
    content_digest: h(digest), forge_actor: "x" });
  if (setup.forgedBy) {
    files[`observations/pr-8/${"1".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation", schema_version: 1,
      data: { repository, pr: 8, source_kind: "issue_comment", decision: null, candidate: { kind: "approve",
        name: "approve-definition", target: "CP-0001", actor: setup.forgedBy,
        subject: { kind: "definition", digest: h(definition), base: decisionRevision(base) },
        proof: { strength: "forge-verified", via: "reply", policy_revision: decisionRevision(base) },
        "x-criteria-digest": h(criteria) } } });
  }
  if (setup.storedDismissal) {
    files[`observations/pr-8/${"2".repeat(64)}.json`] = JSON.stringify({ kind: "decision-observation", schema_version: 1,
      data: { repository, pr: 8, source_kind: "pull_request_review", decision: null,
        observation: { ...review(setup.storedDismissal, "dismissed", "dismissed"), revoked: true } } });
  }
  if (Object.keys(files).length) assert.equal(await records.write({ tip: null, files: {} }, files, "records"), true);
  if (setup.definedBy) {
    const request = makeRequest({ repository, work: "pr-8", target: "CP-0001", subject: { kind: "change", digest: h(definition) },
      decision_kind: "approve", decision_name: "approve-definition", definition_digest: h(definition),
      criteria_digest: h(criteria), question: "Approve?", choices: [{ id: "3", label: "Approve" }], evaluation_id: "asked",
      policy_revision: decisionRevision(base), allowed_actors: [setup.definedBy] });
    const login = policy.owners.find((owner: { id: string }) => owner.id === setup.definedBy).forge_accounts[0];
    assert.equal(await retainDecisionRequest(records, request, async () => {}), true);
    assert.equal(await retainDecisionPresentation(records, request, { request_id: request.request_id, repository, work: "pr-8",
      evaluation_id: "asked", commit: head, presented_at: "2026-12-24T09:10:00Z", visible_source_id: "shown",
      proof: { owners: policy.owners, level: "verify", pr_author: setup.author ?? "someone", minimum_strength: "forge-verified" },
    }, async () => {}), true);
    const body = "/tenet approve @asked";
    const answered = await persistDecisionAnswer({ pr: 8, store: records, current: { evaluation_id: "asked", commit: head },
      event: { kind: "issue_comment", repository, source_id: "50", actor_login: login, body, created_at: "2026-12-24T09:20:00Z",
        content_digest: h(body) }, wait: async () => {} });
    assert.equal(answered.result.decision?.actor, setup.definedBy);
  }
  const kept: Record<string, string> = {};
  const evidence = { read: async () => ({ tip: null, files: { ...kept } }),
    write: async (_snapshot: unknown, values: Record<string, string>) => { Object.assign(kept, values); return true; } };
  const xml = Buffer.from('<testsuite><testcase name="[AB-1] passes"/></testsuite>');
  const bundle = decodeBundle(new Map([
    ["bundle.json", Buffer.from(JSON.stringify({ schema_version: 1, "x-repository": repository,
      run: { id: "77", attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 1, report: "unit.xml", inputs: [], report_sha256: sha256(xml) }] }))],
    ["unit.xml", xml],
  ]));
  const run = { repository, id: "77", attempt: 1, head, workflow: "Tenet tests", event: "pull_request",
    branch: "feature", default_branch: "main", conclusion: "success", startedAt: now };
  const pull = { number: 8, head, base, body: "## Acceptance\n- [AB-1] passes\n", author: setup.author ?? "someone",
    createdAt: "2026-12-24T09:00:00Z" };
  let asked = 0;
  const published: string[] = [];
  const conclusions: string[] = [];
  // What a test may do to the forge while the recorder is reading it.
  const during: { reviews?: (read: number) => void } = {};
  let read = 0;
  const reviews = (setup.reviews ?? []).map((item, index) => ({ id: String(100 + index), state: item.state ?? "APPROVED",
    commit: item.old ? base : head, submittedAt: item.at ?? `2026-12-24T10:0${index}:00Z`, actor: item.actor,
    contentDigest: h(`review-${index}`) }));
  const signingKey = { private_key: generateKeyPairSync("ed25519").privateKey, key_id: "fixture" };
  const deliver = (event: Parameters<typeof record>[0] = { kind: "workflow_run", repository, run, base, pulls: [8] }) => record(event, {
    check: async () => ({ findings: [] }), touched: async () => [], deltas: async () => [],
    policy: async (ref) => JSON.parse(repo.git(["show", `${ref}:tenet.yaml`])),
    verifyLock: async () => {}, specification: async () => ({ blessed: false, requirements: [], blessings_changed: [] }),
  }, { cwd: repo.path, now: () => new Date(now), version: "0.4.5", render: renderCheckSummary, records, evidence,
    signingKey,
    checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
    forge: { getPullRequest: async () => ({ ...pull }), findPullRequests: async () => [{ ...pull }], latestRun: async () => run,
      downloadBundles: async () => ({ total: 1, missing: 0, bundles: [bundle] }),
      ...(setup.committers === undefined ? {} : { pullRequestCommitters: async () => {
        if (setup.committers === null) throw new Error("a commit has no linked account");
        return setup.committers!;
      } }),
      ...(setup.noReviews ? {} : { pullRequestReviews: async () => { asked++; const now = structuredClone(reviews); during.reviews?.(++read); return now; } }),
      upsertCheckRun: async ({ summary, conclusion }) => { published.push(summary); conclusions.push(conclusion); } },
  });
  const result = await deliver();
  const why = result.card.why.map(({ text }) => text).join("\n");
  const stored = await records.read(["proof/", "rules/", "works/"]);
  return { result, why, published: published.join("\n"), asked: () => asked, stored: Object.values(stored.files).join("\n"),
    deliver, reviews, records, head, repo, pull, run, conclusions, during,
    reads: () => { read = 0; },
    recheck: (delivery: string) => deliver({ kind: "edited", repository, number: 8, recheck: delivery }) };
}

const owed = /approvals: /;

test("[CP-0034] a deep change with only its definition approval is held, and the card says who is still needed", async (t) => {
  const { result, why, published } = await world(t, { definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /deep lane, which needs 2 human decisions\. It has 1 \(ann\)/);
  assert.match(why, /Still needed: 1 approval of the latest commit from: bob\./);
  assert.match(published, owed);
});

test("[CP-0034] a second person's approval of the latest commit is enough", async (t) => {
  const { result, why, stored } = await world(t, { definedBy: "ann", reviews: [{ actor: "Bob" }] });
  assert.equal(result.conclusion, "success", why);
  assert.doesNotMatch(why, owed);
  assert.doesNotMatch(stored, owed);
});

test("[CP-0034] Bob's latest-commit review alone satisfies a careful change", async (t) => {
  const { result, why } = await world(t, { lane: "careful", reviews: [{ actor: "Bob" }] });
  assert.equal(result.conclusion, "success", why);
  assert.doesNotMatch(why, owed);
});

test("[CP-0034] one person, the author, a bot, a stranger, a stale or a withdrawn approval add nothing", async (t) => {
  const cases: Array<[string, Setup]> = [
    ["the same person's other account", { reviews: [{ actor: "ann-alt" }] }],
    ["the author", { author: "bob", reviews: [{ actor: "bob" }] }],
    ["a bot", { reviews: [{ actor: "robot" }] }],
    ["an account no owner lists", { reviews: [{ actor: "carol" }] }],
    ["an older commit", { reviews: [{ actor: "bob", old: true }] }],
    ["a dismissed review", { reviews: [{ actor: "bob", state: "DISMISSED" }] }],
    ["changes asked for afterwards", { reviews: [{ actor: "bob" }, { actor: "bob", state: "CHANGES_REQUESTED" }] }],
    ["a dismissal the records hold", { reviews: [{ actor: "bob" }], storedDismissal: "100" }],
  ];
  for (const [name, setup] of cases) {
    const { result, why } = await world(t, { definedBy: "ann", ...setup });
    assert.equal(result.conclusion, "failure", name);
    assert.match(why, /It has 1 \(ann\)/, name);
  }
});

test("[CP-0034] the author's own definition approval does not count, and unreadable reviews count as none", async (t) => {
  const own = await world(t, { lane: "careful", definedBy: "ann", author: "ann-alt" });
  assert.equal(own.result.conclusion, "failure");
  assert.match(own.why, /careful lane, which needs 1 human decision\. It has 0/);
  const blind = await world(t, { definedBy: "ann", noReviews: true });
  assert.equal(blind.result.conclusion, "failure");
  assert.match(blind.why, /could not be read/);
});

test("[CP-0034] careful passes on its definition approval; quick needs none; a project may ask more", async (t) => {
  const careful = await world(t, { lane: "careful", definedBy: "ann" });
  assert.equal(careful.result.conclusion, "success", careful.why);
  const quick = await world(t, { lane: null });
  assert.equal(quick.result.conclusion, "success", quick.why);
  const raised = await world(t, { lane: null, raised: 1 });
  assert.equal(raised.result.conclusion, "failure");
  assert.match(raised.why, /quick lane, which needs 1 human decision\. It has 0/);
});

test("[CP-0034] the change cannot lower its own lane", async (t) => {
  const { result, why } = await world(t, { baseLane: "deep", lane: "quick" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /deep lane, which needs 2/);
});

test("[CP-0034] a verify project without `approvals` keeps the 0.4.5 card and conclusion", async (t) => {
  for (const lane of ["deep", "careful"]) {
    const { result, stored, published, asked } = await world(t, { unlisted: true, lane });
    assert.equal(result.conclusion, "success", lane);
    assert.equal(asked(), 0, lane);
    assert.deepEqual(result.card.rules, [], lane);
    assert.deepEqual(result.card.why, [{ text: "tests written in this change require reviewer judgment", class: "judge" }], lane);
    for (const text of [stored, published]) assert.doesNotMatch(text, /approvals[:-]/, lane);
  }
});

test("[CP-0034] below verify nothing changes", async (t) => {
  for (const level of ["observe", "protect"] as const) {
    const { result, why, stored, published, asked } = await world(t, { level, definedBy: "ann", raised: 3 });
    assert.equal(asked(), 0, level);
    assert.notEqual(result.conclusion, "failure", level);
    for (const text of [why, stored, published, JSON.stringify(result.card.rules)]) assert.doesNotMatch(text, /approvals[:-]/, level);
  }
});

test("[CP-0034] an answer that was never asked for or filed does not count", async (t) => {
  const { result, why } = await world(t, { lane: "careful", forgedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /careful lane, which needs 1 human decision\. It has 0/);
});

test("[CP-0034] each changed packet needs its own lane's number", async (t) => {
  const { result, why } = await world(t, { lane: "careful", secondPacket: "careful", definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  assert.match(why, /careful lane, which needs 1 human decision\. It has 0/);
  assert.match(why, /CP-0002/);
});

test("[CP-0034] at equal or unreadable times a non-approval wins", async (t) => {
  const at = "2026-12-24T10:00:00Z";
  const cases: Array<[string, Review[]]> = [
    ["the same second", [{ actor: "bob", state: "CHANGES_REQUESTED", at }, { actor: "bob", at }]],
    ["an unreadable objection", [{ actor: "bob", state: "CHANGES_REQUESTED", at: "unknown" }, { actor: "bob", at }]],
    ["an unreadable approval", [{ actor: "bob", at: "unknown" }]],
  ];
  for (const [name, reviews] of cases) {
    const { result, why } = await world(t, { definedBy: "ann", reviews });
    assert.equal(result.conclusion, "failure", name);
    assert.match(why, /It has 1 \(ann\)/, name);
  }
});

test("[CP-0034] a packet file that is not an object is an unknown lane, so deep", async (t) => {
  for (const packetText of ["- a list\n", "just words\n"]) {
    const { result, why } = await world(t, { packetText });
    assert.equal(result.conclusion, "failure", packetText);
    assert.match(why, /deep lane, which needs 2/, packetText);
  }
});

test("[CP-0034] the same run delivered again after an approval keeps both records", async (t) => {
  const { result, deliver, reviews, records, head, repo } = await world(t, { definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  reviews.push({ id: "200", state: "APPROVED", commit: head, submittedAt: "2026-12-24T11:00:00Z", actor: "Bob",
    contentDigest: "sha256:" + "2".repeat(64) });
  const again = await deliver();
  assert.equal(again.conclusion, "success", JSON.stringify(again.card.why));
  assert.equal(again.wrote, true);
  const tip = (await records.read(["proof/pr-8/latest"])).tip!;
  const proofs = repo.git(["ls-tree", "-r", "--name-only", tip, "proof/"]).split("\n")
    .filter((name) => /77-1[^/]*[.]json$/.test(name));
  assert.equal(proofs.length, 2, proofs.join(", "));
  // A third delivery changes nothing and is accepted.
  assert.equal((await deliver()).conclusion, "success");
});

// What the recorder runs after a review is captured, with no new test run.
test("[CP-0032] a re-check follows approval and dismissal and keeps every earlier proof", async (t) => {
  const { result, recheck, reviews, records, head, repo } = await world(t, { definedBy: "ann" });
  assert.equal(result.conclusion, "failure");
  const review = { id: "200", state: "APPROVED", commit: head, submittedAt: "2026-12-24T11:00:00Z", actor: "Bob",
    contentDigest: "sha256:" + "2".repeat(64) };
  const proofs = async () => repo.git(["ls-tree", "-r", "--name-only", (await records.read(["proof/pr-8/latest"])).tip!, "proof/"])
    .split("\n").filter((name) => /77-1[^/]*[.]json$/.test(name));
  // What `tenet inspect pr-8` reads is the record added last.
  const inspected = async () => {
    repo.git(["fetch", "-q", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return (await reconstructWork(repo.path, "pr-8")).checks.state;
  };
  const check = async (delivery: string, conclusion: string, kept: number) => {
    const again = await recheck(delivery);
    assert.equal(again.conclusion, conclusion, JSON.stringify(again.card.why));
    assert.equal(again.wrote, true);
    assert.equal((await proofs()).length, kept);
    assert.equal(await inspected(), conclusion === "success" ? "passed" : "failed");
  };
  const first = await proofs();
  reviews.push(review);
  await check("1", "success", 2);
  // The same delivery again writes the same bytes.
  await check("1", "success", 2);
  reviews[0]!.state = "DISMISSED";
  await check("2", "failure", 3);
  reviews[0]!.state = "APPROVED";
  await check("3", "success", 4);
  for (const name of first) assert.ok((await proofs()).includes(name), name);
});

const approval = (head: string, actor = "Bob", id = "200") => ({ id, state: "APPROVED", commit: head,
  submittedAt: "2026-12-24T11:00:00Z", actor, contentDigest: "sha256:" + "2".repeat(64) });

test("[CP-0032] a result whose answers changed while it was made is not published as passing", async (t) => {
  const { recheck, reviews, records, head, repo, conclusions, during, reads } = await world(t, { definedBy: "ann" });
  const tip = async () => (await records.read(["proof/pr-8/latest"])).tip!;
  const inspected = async () => {
    repo.git(["fetch", "-q", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return (await reconstructWork(repo.path, "pr-8")).checks.state;
  };
  // The older, passing evaluation read the approval; it is dismissed before the result is written.
  reviews.push(approval(head));
  reads();
  during.reviews = (read) => { if (read === 2) reviews[0]!.state = "DISMISSED"; };
  assert.equal((await recheck("older")).conclusion, "failure");
  assert.equal(conclusions.at(-1), "failure");
  assert.equal(await inspected(), "failed");
  // The same delivery again signs and keeps nothing new.
  during.reviews = undefined as never;
  reviews[0]!.state = "APPROVED";
  assert.equal((await recheck("again")).conclusion, "success");
  const kept = await tip();
  assert.equal((await recheck("again")).conclusion, "success");
  assert.equal(await tip(), kept);
  // Answers that keep changing are reported, never passed.
  reads();
  during.reviews = () => { reviews[0]!.contentDigest = `sha256:${reviews[0]!.contentDigest.slice(8)}f`; };
  const unsettled = await recheck("moving");
  assert.equal(unsettled.conclusion, "failure");
  assert.match(unsettled.card.why.map(({ text }) => text).join("\n"), /not settled, run the check again/u);
  assert.equal(conclusions.at(-1), "failure");
  assert.equal(await inspected(), "failed");
});

test("[CP-0032] a push or a newer test run during an evaluation is not passed over", async (t) => {
  const { recheck, reviews, records, head, repo, pull, run, conclusions, during, reads, deliver } =
    await world(t, { definedBy: "ann" });
  reviews.push(approval(head));
  reads();
  const pushed = repo.git(["commit-tree", `${head}^{tree}`, "-p", head, "-m", "pushed"]).trim();
  during.reviews = (read) => { if (read === 2) pull.head = pushed; };
  // The new head has no test run of its own yet, so nothing passes.
  assert.equal((await recheck("push")).conclusion, "failure");
  assert.ok(!conclusions.includes("success"), conclusions.join());
  pull.head = head;
  during.reviews = undefined as never;
  // A delivery for a run that is no longer the newest is judged again from the newest one.
  const older = { ...run };
  Object.assign(run, { id: "78", startedAt: "2026-12-26T12:00:00Z" });
  await deliver({ kind: "workflow_run", repository: older.repository, run: older, base: pull.base, pulls: [8] });
  const tip = (await records.read(["proof/pr-8/latest"])).tip!;
  assert.match(repo.git(["ls-tree", "-r", "--name-only", tip, "proof/"]), /\/78-1-decision-/u);
});

test("[CP-0032] two answers in either order, and one a replaced job lost, are read at the next event", async (t) => {
  const { recheck, reviews, head } = await world(t, { definedBy: "ann", raised: 2 });
  const bob = approval(head);
  const ann = { ...approval(head, "ann-alt", "201"), state: "CHANGES_REQUESTED" };
  reviews.push(bob);
  assert.equal((await recheck("bob")).conclusion, "success");
  // No event arrives for this review: the next one reads it from the forge.
  reviews.push({ ...bob, id: "202", state: "DISMISSED" });
  assert.equal((await recheck("next")).conclusion, "failure");
  reviews.splice(0, reviews.length, ann, bob);
  const one = (await recheck("ann")).conclusion;
  reviews.splice(0, reviews.length, bob, ann);
  assert.equal((await recheck("bob")).conclusion, one);
  assert.equal((await recheck("ann")).conclusion, one);
});

test("at assure a review by someone who committed to the change, or with committers unknown, does not count", async (t) => {
  const bob = { lane: "careful", reviews: [{ actor: "bob" }] } as const;
  const approvalsLine = async (level: "verify" | "assure", committers?: string[] | null) =>
    (await world(t, { ...bob, reviews: [...bob.reviews], level, ...(committers === undefined ? {} : { committers }) })).why;
  assert.doesNotMatch(await approvalsLine("assure", ["someone"]), owed, "an independent reviewer");
  for (const [name, committers] of [["committed", ["someone", "bob"]], ["unknown", null], ["no list", undefined]] as const) {
    assert.match(await approvalsLine("assure", committers === undefined ? undefined : committers && [...committers]), owed, name);
  }
  assert.doesNotMatch(await approvalsLine("verify", ["someone", "bob"]), owed, "verify is as before");
  assert.doesNotMatch(await approvalsLine("verify", null), owed, "verify is as before");
});

test("at assure a definition approver who then commits, or with committers unknown, does not count", async (t) => {
  const bob = { lane: "careful", definedBy: "bob" } as const;
  const approvalsLine = async (level: "verify" | "assure", committers?: string[] | null) =>
    (await world(t, { ...bob, level, ...(committers === undefined ? {} : { committers }) })).why;
  assert.doesNotMatch(await approvalsLine("assure", ["someone"]), owed, "an independent approver");
  assert.match(await approvalsLine("assure", ["someone", "bob"]), owed, "approved first, committed later");
  const unknown = await approvalsLine("assure", null);
  assert.match(unknown, owed, "committers unreadable");
  assert.match(unknown, /committers of this change could not all be read/u);
  assert.doesNotMatch(await approvalsLine("verify", ["someone", "bob"]), owed, "verify is as before");
});

test("at assure an owner who lists a bot's account as their own does not count", async (t) => {
  const approvalsLine = async (level: "verify" | "assure", bobAlso: string[]) =>
    (await world(t, { lane: "careful", reviews: [{ actor: "bob" }], committers: ["someone"], level, bobAlso })).why;
  assert.match(await approvalsLine("assure", ["Robot"]), owed, "a listed bot is one of their accounts");
  assert.doesNotMatch(await approvalsLine("assure", ["bob-alt"]), owed, "a second account that wrote nothing");
  assert.doesNotMatch(await approvalsLine("verify", ["Robot"]), owed, "verify is as before");
});
