// Turning on `level: assure`, through the real recorder, real Git records and real signed evidence (CP-0047).
// Every key here is made inside the test. No hardware is used.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { packageVersion } from "../helpers/packageVersion.ts";
import { buildVerify, emptyDeps } from "./build.ts";
import { securityKey, sshsig, type TestKey } from "./assure/sshsig.ts";

buildVerify();
const { record } = await import("../../dist/verify/record.js");
const { decodeBundle } = await import("../../dist/verify/bundle.js");
const { sha256, jcs } = await import("../../dist/core/hash.js");
const { signReceipt } = await import("../../dist/core/sign.js");
const { GitEvidence, keepEvidence } = await import("../../dist/verify/evidence.js");
const { GitRecords, persistDecisionAnswer } = await import("../../dist/verify/records.js");
const { personPresentPayload } = await import("../../dist/verify/attest.js");
const { makeRequest, recordAnswer } = await import("../../dist/verify/decisions.js");
const { keyChallengePaths } = await import("../../dist/verify/person-present.js");
const { holdoutReceipt, ratification } = await import("../../dist/verify/assure-readiness.js");
const { policyDigestAt } = await import("../../dist/verify/policy-digest.js");
const { loadPolicy } = await import("../../dist/policy/index.js");

const repository = "fixture/project";
const day = (n: number, hour = 10) => `2029-01-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
const signingPair = generateKeyPairSync("ed25519");
const signingKey = { algorithm: "ed25519" as const,
  private_key: signingPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };

function tenetYaml(level: string, key: TestKey, options: { holdout?: string; check?: boolean; accounts?: string[] } = {}) {
  return [
    "standard: ~0.1", `level: ${level}`,
    "holdout:", `  mode: ${options.holdout ?? "external"}`, ...options.check === false ? [] : ["  check: hidden-cases", "  app: 4242"],
    "owners:", "  - id: owner", "    name: Owner",
    `    forge_accounts: [${(options.accounts ?? ["owner-login"]).join(", ")}]`,
    "    keys:", `      - public_key: "${key.line}"`, "        added: \"2028-01-01\"",
    "checks:", "  unit:", "    run: tests", "    report: junit", "",
  ].join("\n");
}

async function world(t: TestContext, baseLevel: "protect" | "verify" | "assure", options: { accounts?: string[] } = {}) {
  const origin = await tmpRepo("assure-origin");
  const repo = await tmpRepo("assure-work");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["remote", "add", "origin", `${origin.path}/remote.git`]);
  const key = securityKey();
  await repo.write("tenet.yaml", tenetYaml(baseLevel, key, options));
  await repo.write("tenet/vision.md", "# Vision\nFirst words.\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const records = new GitRecords(repo.path);
  const evidence = new GitEvidence(repo.path);
  let commits = 0;
  const commit = async (files: Record<string, string> = {}) => {
    commits += 1;
    await repo.write("src/note.txt", `change ${commits}\n`);
    await repo.write("test/works.test.ts", `// ${commits}\ntest("[AB-1] works", () => {});\n`);
    for (const [name, text] of Object.entries(files)) await repo.write(name, text);
    repo.git(["add", "."]); repo.git(["commit", "-qm", `change ${commits}`]);
    return repo.git(["rev-parse", "HEAD"]).trim();
  };
  const runs = new Map<string, number>();
  const run = async (head: string, at: string, author = "agent-bot", number = 1, onto = base) => {
    if (!runs.has(head)) runs.set(head, runs.size + 1);
    const workflow = { id: String(runs.get(head)), attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
    const pull = { number, head, base: onto, body: "## Acceptance\nImplements: R-1\n- [AB-1] works\n", author, state: "open" };
    const report = Buffer.from('<testsuite><testcase name="[AB-1] works"/></testsuite>');
    const files = new Map([["bundle.json", Buffer.from(JSON.stringify({
      schema_version: 1, "x-repository": repository,
      run: { id: workflow.id, attempt: 1, workflow: "Tenet tests", job: "test", index: 0 },
      tested: { commit: head, head, base: onto, kind: "head" },
      checks: [{ name: "unit", exit_code: 0, outcome: "success", duration_ms: 2, report: "report.xml",
        report_sha256: sha256(report), inputs: [] }],
    }))], ["report.xml", report]]);
    const result = await record({ kind: "workflow_run", repository, run: workflow, base: onto },
      { ...emptyDeps, verifyLock: async () => {} } as never, {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        waitForRetry: async () => {}, records, evidence, signingKey,
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => workflow,
          downloadBundles: async () => ({ total: 1, missing: 0, bundles: [decodeBundle(files)] }),
          upsertCheckRun: async () => {},
          postDecisionRequest: async () => ({ visible_source_id: `${workflow.id}-${at}`, presented_at: at }),
        } as never,
      });
    const rule = result.card.rules.find((item) => item.rule === "person-present-policy");
    return { ...result, reason: rule?.reason ?? "" };
  };
  const requests = async () => Object.entries((await records.readDecisions(1)).files)
    .filter(([name]) => name.startsWith("decisions/requests/")).map(([, bytes]) => JSON.parse(bytes));
  let replies = 0;
  /** One signed reply to a request, ready to be delivered with the forge's creation time `at`. */
  const answer = async (request: { request_id: string; evaluation_id: string; expires_at: string },
    facts: { committers?: string[]; login?: string } = { committers: [] }) => {
    replies += 1;
    const source = String(replies);
    const pr = Number((request as unknown as { work: string }).work.slice(3));
    const files = (await records.readDecisions(pr)).files;
    const commit = JSON.parse(Object.entries(files).find(([file, bytes]) =>
      file.startsWith("decisions/presentations/") && bytes.includes(request.request_id))![1]).commit as string;
    const challenge = JSON.parse(files[keyChallengePaths(request as never, "owner").issued]!).challenge;
    const signature = sshsig(key, personPresentPayload(request as never, "2", "owner", challenge));
    const deliver = async (at: string) => (await persistDecisionAnswer({ pr, store: records,
      wait: async () => {}, current: { evaluation_id: request.evaluation_id, commit },
      ...(facts.committers ? { committers: facts.committers } : {}), bots: [],
      event: { kind: "issue_comment", repository, source_id: source, actor_login: facts.login ?? "owner-login",
        created_at: at, body: `/tenet sign @${request.evaluation_id}\n${signature}`,
        content_digest: `sha256:${sha256(jcs({ source, signature }))}` } })).result;
    return { deliver };
  };
  const named = async (name: string) => (await requests()).filter((item) => item.decision_name === name)
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at));
  const answers = async (name: string) => {
    const found = [];
    for (const request of await named(name)) found.push(await answer(request));
    return found;
  };
  /** The Owner answers the newest request of `name` with a signature, as `/tenet sign` would post it. */
  const sign = async (name: string, at: string, facts?: { committers?: string[]; login?: string }) =>
    (await answer((await named(name)).at(-1)!, facts)).deliver(at);
  const observe = async (head: string, outcome: Partial<{ complete: boolean; passed: boolean; isolation: string; check_run_id: number; app_id: number }> = {},
    change: Partial<{ tested_commit: string }> = {}, key = signingKey) => {
    const binding = { repository, tested_commit: head, policy_digest: (await policyDigestAt(repo.path, base))!,
      check: "hidden-cases", ...change };
    const receipt = holdoutReceipt(binding, { complete: true, passed: true, isolation: "declared", check_run_id: 991, app_id: 4242, ...outcome });
    assert.equal(await keepEvidence(evidence, signReceipt(receipt, key), async () => {}), true);
  };
  /** Two signed vision approvals on two dates, each on its own change. */
  const ratify = async (files: Record<string, string> = {}) => {
    for (const n of [1, 2]) {
      const head = await commit(files);
      await run(head, day(n));
      assert.equal((await sign("amend-vision", day(n, 11))).decision?.kind, "approve");
    }
  };
  return { repo, base, key, commit, run, requests, answers, sign, observe, ratify };
}

test("assure-is-not-observe: a complete request selects assure; an incomplete one is refused by name", async (t) => {
  const repo = await tmpRepo("assure-level");
  t.after(repo.cleanup);
  const key = securityKey();
  const load = async (text: string) => { await repo.write("tenet.yaml", text); return loadPolicy({ cwd: repo.path }); };
  const policy = await load(tenetYaml("assure", key));
  assert.equal(policy.level, "assure");
  assert.equal(policy.findings.some((item) => item.code === "TN-POLICY-LEVEL-UNAVAILABLE"), false);
  await assert.rejects(load(tenetYaml("assure", key, { check: false })), /holdout\.check/u);
  await assert.rejects(load(tenetYaml("assure", key, { holdout: "in-repo" })), /holdout\.mode external/u);
  const alpha = await load(tenetYaml("assure", key).replace("~0.1", "0.1.0-alpha.0"));
  assert.equal(alpha.level, "observe", "an alpha standard keeps its behaviour");
});

test("signed-activation-from-verify: one unchanged candidate, two dates, then the holdout, then the decision", async (t) => {
  const w = await world(t, "verify");
  const head = await w.commit({ "tenet.yaml": tenetYaml("assure", w.key) });
  const names = async () => (await w.requests()).map((item) => item.decision_name).sort();
  const before = await w.run(head, day(1));
  assert.equal(before.conclusion, "failure");
  assert.match(before.reason, /two signed amend-vision approvals.*activation.*holdout check/u);
  assert.deepEqual(await names(), ["amend-vision"]);
  await w.run(head, day(1, 11));
  assert.equal((await w.requests()).length, 1, "one outstanding request is not asked twice");
  assert.equal((await w.sign("amend-vision", day(1, 11))).decision?.proof.strength, "person-present");

  await w.run(head, day(1, 12));
  assert.equal((await w.requests()).length, 1, "one approval for each UTC date");
  await w.run(head, day(2));
  assert.deepEqual(await names(), ["amend-vision", "amend-vision"]);
  assert.equal((await w.sign("amend-vision", day(2, 11))).decision?.kind, "approve");

  // The activation is not asked for while another prerequisite is missing.
  const unproved = await w.run(head, day(2, 12));
  assert.doesNotMatch(unproved.reason, /amend-vision/u);
  assert.match(unproved.reason, /activation.*holdout check/u);
  assert.equal((await w.requests()).length, 2);

  await w.observe(head);
  await w.run(head, day(2, 13));
  assert.deepEqual(await names(), ["amend-vision", "amend-vision", "change-policy"]);
  assert.equal((await w.sign("change-policy", day(2, 14))).decision?.kind, "approve");
  const ready = await w.run(head, day(2, 15));
  assert.equal(ready.reason, "", JSON.stringify(ready.card.why));
  assert.equal(ready.wrote, true, "a redelivery with a new outcome is kept beside the first record");
  assert.deepEqual(ready.card.rules, [], "nothing else holds the change that turns assure on");
  assert.equal(ready.conclusion, "success");

  // The approval was for that target revision: on a moved base it is asked again, and the card says why.
  const moved = w.repo.git(["commit-tree", `${w.base}^{tree}`, "-p", w.base, "-m", "moved"]).trim();
  const stale = await w.run(head, day(2, 16), "agent-bot", 1, moved);
  assert.match(stale.reason, /earlier target revision/u);
  assert.equal(stale.conclusion, "failure");
  assert.equal((await names()).filter((name) => name === "change-policy").length, 2);

  // The approval clears the level change in tenet.yaml and nothing beside it.
  let hour = 3;
  for (const [what, files] of [
    ["another key of tenet.yaml", { "tenet.yaml": tenetYaml("assure", w.key).replace("run: tests", "run: tests --all") }],
    ["another protected file", { "tenet.yaml": tenetYaml("assure", w.key), CODEOWNERS: "* @owner-login\n" }],
  ] as const) {
    const wider = await w.commit(files);
    await w.observe(wider);
    await w.run(wider, day(hour, 1));
    assert.equal((await w.sign("change-policy", day(hour, 2))).decision?.kind, "approve", what);
    const held = await w.run(wider, day(hour, 3));
    assert.equal(held.reason, "", what);
    assert.equal(held.conclusion, "failure", what);
    assert.ok(held.card.rules.some((item) => item.rule === "protected-surfaces"), what);
    hour += 1;
  }
});

test("activation needs a protected verify base", async (t) => {
  const w = await world(t, "protect");
  const head = await w.commit({ "tenet.yaml": tenetYaml("assure", w.key) });
  await w.observe(head);
  const result = await w.run(head, day(1));
  assert.match(result.reason, /a protected target at level verify/u);
  assert.deepEqual(await w.requests(), []);
});

test("approval dates are the forge's creation times, whenever and however often an answer is delivered", async (t) => {
  const w = await world(t, "assure");
  const head = await w.commit();
  const other = await w.commit();
  // Two candidates, so two requests are outstanding before either is answered.
  await w.run(head, day(1));
  await w.run(other, day(1, 11), "agent-bot", 2);
  const answers = await w.answers("amend-vision");
  assert.equal(answers.length, 2);
  const missing = async (candidate: string) => {
    await w.observe(candidate);
    return (await w.run(candidate, day(9))).reason;
  };
  // Signed on one date; the second reaches the recorder days later.
  await answers[0]!.deliver(day(1, 12));
  await answers[1]!.deliver(day(1, 13));
  assert.match(await missing(head), /two signed amend-vision approvals/u, "a late delivery adds no date");
});

test("an out-of-order or repeated delivery counts each approval's own date once", async (t) => {
  const w = await world(t, "assure");
  const head = await w.commit();
  const other = await w.commit();
  await w.run(head, day(1));
  await w.run(other, day(1, 11), "agent-bot", 2);
  const [first, second] = await w.answers("amend-vision");
  await second!.deliver(day(2, 9));
  await second!.deliver(day(2, 9));
  await w.observe(head);
  assert.match((await w.run(head, day(3))).reason, /two signed amend-vision approvals/u, "one approval, delivered twice");
  await first!.deliver(day(1, 12));
  assert.equal((await w.run(head, day(3, 11))).reason, "", "the earlier approval arrives last");
});

test("dual-utc-ratification: a changed vision starts again", async (t) => {
  const w = await world(t, "assure");
  await w.ratify();
  const head = await w.commit();
  await w.observe(head);
  const ready = await w.run(head, day(3));
  assert.equal(ready.reason, "");
  assert.equal(ready.conclusion, "success", JSON.stringify(ready.card));
  const changed = await w.commit({ "tenet/vision.md": "# Vision\nOther words.\n" });
  await w.observe(changed);
  assert.match((await w.run(changed, day(3, 11))).reason, /two signed amend-vision approvals/u);
});

test("forge-and-signed-separation: an owner who wrote the change, or unknown authorship, does not count", async (t) => {
  for (const [name, accounts, facts, author] of [
    ["the owner committed", ["owner-login"], { committers: ["OWNER-LOGIN"] }, "agent-bot"],
    ["the owner's other account committed", ["owner-login", "owner-work"], { committers: ["owner-work"] }, "agent-bot"],
    ["the committers are unknown", ["owner-login"], {}, "agent-bot"],
    ["a solo owner opened the change", ["owner-login"], { committers: [] }, "owner-login"],
  ] as const) {
    const w = await world(t, "assure", { accounts: [...accounts] });
    for (const n of [1, 2]) {
      const head = await w.commit();
      await w.run(head, day(n), author);
      await w.sign("amend-vision", day(n, 11), { ...facts } as never);
    }
    const head = await w.commit();
    await w.observe(head);
    assert.match((await w.run(head, day(3), author)).reason, /two signed amend-vision approvals/u, name);
  }
});

test("forge-and-signed-separation: at assure a plain reply is checked against every account of the owner", () => {
  const request = makeRequest({ repository, work: "pr-1", target: "tenet.yaml",
    subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` }, decision_kind: "approve", question: "Approve?", choices: [],
    evaluation_id: "e1", policy_revision: `sha1:${"b".repeat(40)}`, allowed_actors: ["owner"] });
  const answer = (level: "verify" | "assure", facts: { pr_author: string; committers?: string[] }) => recordAnswer(request,
    { kind: "issue_comment", repository, source_id: "1", actor_login: "owner-login", created_at: day(1),
      body: "/tenet approve @e1", content_digest: `sha256:${"c".repeat(64)}` },
    { current_evaluation_id: "e1", current_tested_commit: "c", eligible_count: 1, presentation: { request_id: request.request_id,
      repository, work: "pr-1", evaluation_id: "e1", commit: "c", presented_at: day(1, 9), visible_source_id: "1",
      proof: { owners: [{ id: "owner", forge_accounts: ["owner-login", "owner-work"] }], level,
        minimum_strength: "forge-verified", ...facts } } });
  for (const facts of [{ pr_author: "owner-work" }, { pr_author: "agent-bot", committers: ["Owner-Work"] }]) {
    assert.equal(answer("assure", facts).findings[0]?.code, "TN-DEC-SELF-VERIFY");
    assert.equal(answer("verify", facts).decision?.kind, "approve", "below assure nothing changes");
  }
});

test("external-holdout-required: missing, wrong-target, incomplete and forged observations all fail", async (t) => {
  const w = await world(t, "assure");
  await w.ratify();
  const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const cases: Array<[string, (head: string) => Promise<void>]> = [
    ["absent", async () => {}],
    ["another revision", (head) => w.observe(head, {}, { tested_commit: w.base })],
    ["isolation not declared", (head) => w.observe(head, { isolation: "proven" })],
    ["no check run", (head) => w.observe(head, { check_run_id: 0 })],
    ["no app", (head) => w.observe(head, { app_id: 0 })],
    ["failed", (head) => w.observe(head, { passed: false })],
    ["another key", (head) => w.observe(head, {}, {}, { algorithm: "ed25519", private_key: other })],
  ];
  for (const [name, arrange] of cases) {
    const head = await w.commit();
    await arrange(head);
    const result = await w.run(head, day(3));
    assert.match(result.reason, /external holdout check "hidden-cases"/u, name);
    assert.equal(result.conclusion, "failure", name);
  }
  const head = await w.commit();
  await w.observe(head);
  const complete = await w.run(head, day(3));
  assert.equal(complete.reason, "", "a complete observation is accepted");
  assert.deepEqual(complete.card.rules, [], "a normal change with assure on and everything satisfied");
  assert.equal(complete.conclusion, "success");
});

test("no-opt-in-identical: a project at verify gets no assure rule, request or note", async (t) => {
  const w = await world(t, "verify");
  const result = await w.run(await w.commit(), day(1));
  assert.equal(result.reason, "");
  assert.equal(result.conclusion, "success", JSON.stringify(result.card));
  assert.deepEqual(await w.requests(), []);
  assert.doesNotMatch(JSON.stringify(result.card), /assure/u);
});

test("tenet level assure names the missing prerequisite and writes nothing", async (t) => {
  const { level } = await import("../../dist/commands/level.js");
  const repo = await tmpRepo("assure-command");
  t.after(repo.cleanup);
  const text = tenetYaml("verify", securityKey(), { check: false });
  await repo.write("tenet.yaml", text);
  await assert.rejects(level("assure", { cwd: repo.path }), /holdout\.check/u);
  assert.equal(await readFile(path.join(repo.path, "tenet.yaml"), "utf8"), text);
});

test("a key revoked later keeps its earlier approvals; a proposed policy that cannot load is refused by name", async (t) => {
  const w = await world(t, "verify");
  const head = await w.commit({ "tenet.yaml": tenetYaml("assure", w.key, { check: false }) });
  const refused = await w.run(head, day(1));
  assert.match(refused.reason, /holdout\.check/u);
  assert.equal(refused.conclusion, "failure");
  assert.deepEqual(await w.requests(), [], "nothing is asked for a policy that cannot load");

  const active = await world(t, "assure");
  await active.ratify();
  const records = new GitRecords(active.repo.path);
  const files = Object.assign({}, ...(await Promise.all(
    [records.readDecisions(1), records.readFiledDecisions(), records.readObservations()])).map((item) => item.files));
  const dates = (revoked?: string) => ratification({
    policy: {}, bots: [], repository, tested_commit: active.base, policy_digest: "", files,
    vision_digest: `sha256:${sha256("# Vision\nFirst words.\n")}`,
    owners: [{ id: "owner", forge_accounts: ["owner-login"],
      keys: [{ public_key: active.key.line, added: "2028-01-01", ...(revoked ? { revoked } : {}) }] }],
  }).dates.length;
  assert.equal(dates(), 2);
  assert.equal(dates("2029-02-01"), 2, "revoked after the approvals");
  assert.equal(dates("2029-01-02"), 1, "revoked before the second approval");
});
