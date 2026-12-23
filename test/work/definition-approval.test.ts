import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "../verify/build.ts";
import { packageVersion } from "../helpers/packageVersion.ts";

buildVerify();
const { record } = await import("../../dist/verify/record.js");
const { definitionSubject } = await import("../../dist/verify/approval.js");
const { sha256 } = await import("../../dist/core/hash.js");
const { GitRecords, persistDecisionAnswer } = await import("../../dist/verify/records.js");
const { recordPinTests, workAssign, workResult } = await import("../../dist/work/assignments.js");
const { workNext } = await import("../../dist/work/operations.js");

const repository = "fixture/checkout";
const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const definition = "## Acceptance\nImplements: R-1\n- [AB-1] returns a greeting\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: ["R-1"],
  acceptance: [{ id: "AB-1", text: "returns a greeting", class: "behavior", methods: ["test"],
    pass_rule: "binary", test_ids: ["AB-1"] }] }) + "\n";
const policy = { level: "observe", specs: { id_prefix: "R" }, paths: { records: "tenet" }, checks: { unit: { report: "junit" } },
  owners: [{ id: "owner", name: "Owner", forge_accounts: ["ved"] }] };
const folder = "tenet/packets/CP-0001-greeting";
const gate = JSON.stringify({ id: "01ARZ3NDEKTSV4RRFFQ69G5FA0", prev: [], type: "gate", work: "CP-0001", time: at,
  by: "runner", data: { station: "define", verdict: "advance", disposition: "blocks",
    subject: definitionSubject("sha256:" + sha256(Buffer.from(definition)), "sha256:" + sha256(Buffer.from(criteria))) } }) + "\n";

function commit(repo: TemporaryRepository) {
  repo.git(["add", "-A"]); repo.git(["commit", "-qm", "work"]);
  return repo.git(["rev-parse", "HEAD"]).trim();
}

/** A working clone with a careful packet at define, its origin, and the recorder writing to that origin. */
async function careful() {
  const origin = await tmpRepo("approval-origin");
  origin.git(["config", "receive.denyCurrentBranch", "ignore"]);
  const repo = await tmpRepo("approval-work");
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nlevel: observe\n");
  await repo.write(".gitignore", ".tenet/\n");
  const base = commit(repo);
  // A forge-shaped address, so the reader can tell which repository it is in.
  repo.git(["config", `url.${origin.path}.insteadOf`, "https://github.com/fixture/checkout.git"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write(`${folder}/packet.yaml`,
    "id: CP-0001\ntitle: Greeting\ntype: feature\nlane: careful\nstage: define\nstatus: active\nhistory: []\n");
  await repo.write(`${folder}/definition.md`, definition);
  await repo.write(`${folder}/criteria.json`, criteria);
  await repo.write(`${folder}/events/01ARZ3NDEKTSV4RRFFQ69G5FA0.json`, gate);
  commit(repo);
  const posted: string[] = [];
  let lastCard: { why: Array<{ text: string }> } = { why: [] };
  const card = () => lastCard;
  const recordHead = async () => {
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const workflow = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
    const pull = { number: 1, head, base, body: definition, author: "agent-bot" };
    lastCard = (await record({ kind: "workflow_run", repository, run: workflow, base },
      { ...emptyDeps, policy: async () => policy, verifyLock: async () => {} }, {
        cwd: repo.path, now: () => new Date(at), version: packageVersion, render: () => "card",
        checkout: async () => ({ cwd: repo.path, stale: false, close: async () => {} }),
        policyBlob: async () => base, previousBase: async () => base, waitForRetry: async () => {},
        records: new GitRecords(repo.path),
        forge: {
          findPullRequests: async () => [pull], getPullRequest: async () => pull, latestRun: async () => workflow,
          downloadBundles: async () => ({ total: 1, missing: 1, bundles: [] }), upsertCheckRun: async () => {},
          postDecisionRequest: async (_number: number, markdown: string) => {
            posted.push(markdown);
            return { visible_source_id: String(posted.length), presented_at: at };
          },
        },
      })).card;
    repo.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return head;
  };
  const next = () => workNext("CP-0001", { cwd: repo.path });
  let replies = 0;
  const reply = async (head: string, event: Record<string, unknown>) => {
    const records = new GitRecords(repo.path);
    const evaluation = /@([0-9a-f]{16})/.exec(posted.at(-1)!)![1]!;
    replies += 1;
    const answer = await persistDecisionAnswer({
      pr: 1, current: { evaluation_id: evaluation, commit: head }, store: records,
      event: { repository, source_id: String(100 + replies), content_digest: "sha256:" + String(replies).repeat(64),
        created_at: at, actor_login: "ved", ...event } as never,
    });
    repo.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return answer.result;
  };
  /** The test writer's accepted step, which `record --pin-tests` pins under the approval. */
  const writeTests = async () => {
    const options = { cwd: repo.path };
    const { assignment, digest } = (await workAssign("CP-0001", { step: "tests" }, options)).result;
    const filename = `${folder}/greeting.test.ts`;
    const source = 'test("[AB-1] returns a greeting", () => {});\n';
    await repo.write(filename, source);
    await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-0001", step: "tests", attempt: assignment.attempt,
      assignment_digest: digest, outputs: [`${filename}@sha256:${sha256(Buffer.from(source))}`],
      evidence: ["AB-1 fails before the change"], proposed_events: [] }));
    await workResult("CP-0001", ".tenet/result.json", options);
  };
  const pin = () => recordPinTests("CP-0001", { cwd: repo.path });
  const cleanup = async () => { await repo.cleanup(); await origin.cleanup(); };
  return { repo, posted, recordHead, next, reply, writeTests, pin, card, cleanup };
}

test("next shows the recorder's open approve-definition request", async () => {
  const work = await careful();
  try {
    assert.notEqual((await work.next()).next_actions[0]?.action, "decide");
    await work.recordHead();
    const [action, ...rest] = (await work.next()).next_actions;
    assert.deepEqual(rest, []);
    assert.equal(action?.who, "Owner");
    assert.equal(action?.action, "decide");
    assert.equal(action?.command, null);
    assert.equal(action?.request?.name, "approve-definition");
    assert.match(action?.request?.id ?? "", /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(action?.request?.options, ["stop", "revise", "approve"]);
    assert.match(work.posted[0]!, new RegExp("@" + action?.request?.evaluation));
  } finally { await work.cleanup(); }
});

test("next drops a request once the definition it names has changed", async () => {
  const work = await careful();
  try {
    await work.recordHead();
    await work.repo.write(`${folder}/definition.md`, definition + "- [AB-2] rejects an empty name\n");
    assert.notEqual((await work.next()).next_actions[0]?.action, "decide");
  } finally { await work.cleanup(); }
});

const forms = [
  ["a /tenet approve reply", (_head: string) => ({ kind: "issue_comment", body: "/tenet approve" })],
  ["an approving review on the current commit",
    (head: string) => ({ kind: "pull_request_review", state: "approved", reviewed_commit: head })],
] as const;

for (const [name, form] of forms) {
  test(`${name} reaches next and pins the tests, until the definition changes`, async () => {
    const work = await careful();
    try {
      await work.writeTests();
      await assert.rejects(work.pin, { code: "TN-WORK-PIN" });
      const head = await work.recordHead();
      const { decision } = await work.reply(head, form(head));
      assert.equal(decision?.kind, "approve");
      assert.equal(decision?.name, "approve-definition");
      assert.equal(decision?.proof.strength, "forge-verified");
      assert.notEqual((await work.next()).next_actions[0]?.action, "decide");
      assert.match((await work.pin()).result.pin.digest, /^sha256:/);
      await work.repo.write(`${folder}/definition.md`, definition + "- [AB-2] rejects an empty name\n");
      await assert.rejects(work.pin, { code: "TN-WORK-PIN" });
    } finally { await work.cleanup(); }
  });
}

test("a reply from someone who is not the Owner approves nothing", async () => {
  const work = await careful();
  try {
    await work.writeTests();
    const head = await work.recordHead();
    const { decision } = await work.reply(head, { kind: "issue_comment", body: "/tenet approve", actor_login: "agent-bot" });
    assert.equal(decision, null);
    assert.equal((await work.next()).next_actions[0]?.action, "decide");
    await assert.rejects(work.pin, { code: "TN-WORK-PIN" });
  } finally { await work.cleanup(); }
});

test("an approved definition is not asked about again under a new evaluation", async () => {
  const work = await careful();
  try {
    const head = await work.recordHead();
    await work.reply(head, { kind: "issue_comment", body: "/tenet approve" });
    await work.repo.write("notes.txt", "unrelated\n");
    commit(work.repo);
    await work.recordHead();
    assert.equal(work.posted.length, 1);
  } finally { await work.cleanup(); }
});

test("the three options are answered on the pull request by number, stop first", async () => {
  for (const [body, kind, command] of [
    ["/tenet pick 1", "choose", /^tenet escalate /],
    ["/tenet pick 2", "choose", /^tenet assign --step shape /],
    ["/tenet pick 3", "approve", /^tenet assign --step tests /],
  ] as const) {
    const work = await careful();
    try {
      const head = await work.recordHead();
      assert.match(work.posted[0]!, /1\. stop\n- 2\. revise\n- 3\. approve/);
      const { decision } = await work.reply(head, { kind: "issue_comment", body });
      assert.equal(decision?.kind, kind, body);
      const [action] = (await work.next()).next_actions;
      assert.match(action?.command ?? "", command, body);
      await work.repo.write("notes.txt", "unrelated\n");
      commit(work.repo);
      await work.recordHead();
      assert.equal(work.posted.length, 1, "an answered definition is not asked about again");
    } finally { await work.cleanup(); }
  }
});

test("an approval with no attested credential separation is shown as detected, never as independent", async () => {
  const work = await careful();
  try {
    const head = await work.recordHead();
    const { decision } = await work.reply(head, { kind: "issue_comment", body: "/tenet approve" });
    assert.equal((decision as Record<string, unknown>)["x-assurance"], "detected");
    assert.equal((decision as Record<string, unknown>)["x-opened-by"], "agent-bot");
    assert.deepEqual((await work.next()).next_actions.slice(1),
      [{ who: "recorder", action: "approval-detected-only", command: null }]);
    const card = await work.recordHead().then(() => work.card());
    assert.ok(card.why.some(({ text }) => /approve-definition.*owner.*detected, not independently verified.*agent-bot/.test(text)),
      JSON.stringify(card.why));
    // The same CI run, delivered again after the answer, is still kept.
    assert.ok(!card.why.some(({ text }) => text === "results not kept"), JSON.stringify(card.why));
  } finally { await work.cleanup(); }
});

test("a request or approval that belongs to another repository is ignored", async () => {
  const work = await careful();
  try {
    await work.writeTests();
    const head = await work.recordHead();
    await work.reply(head, { kind: "issue_comment", body: "/tenet approve" });
    work.repo.git(["config", "remote.origin.url", "https://github.com/fixture/another.git"]);
    await assert.rejects(work.pin, { code: "TN-WORK-PIN" });
    assert.notEqual((await work.next()).next_actions[0]?.action, "decide");
  } finally { await work.cleanup(); }
});

test("a malformed decision record is reported by name, not skipped or thrown raw", async () => {
  const work = await careful();
  try {
    await work.recordHead();
    const records = new GitRecords(work.repo.path);
    await records.write(await records.read([]), { "decisions/requests/broken.json": "{" }, "broken");
    work.repo.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
    await assert.rejects(work.next, (error: { code?: string; message?: string }) =>
      error.code === "TN-SCHEMA" && /decisions\/requests\/broken\.json/.test(error.message ?? ""));
    await work.repo.write("notes.txt", "unrelated\n");
    commit(work.repo);
    await work.recordHead();
    assert.ok((await work.card()).why.some(({ text }) => text.includes("decisions/requests/broken.json")));
  } finally { await work.cleanup(); }
});

const { makeRequest } = await import("../../dist/verify/decisions.js");
const later = (seconds: number) => new Date(Date.parse(at) + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Not approved means no test-writer step and no pin. */
async function notApproved(work: Awaited<ReturnType<typeof careful>>, label: string) {
  assert.doesNotMatch((await work.next()).next_actions[0]?.command ?? "", /--step tests|--pin-tests/, label);
  await assert.rejects(work.pin, { code: "TN-WORK-PIN" }, label);
}

for (const [body, expected] of [["/tenet pick 1", /^tenet escalate /], ["/tenet pick 2", /^tenet assign --step shape /]] as const) {
  test(`a later ${body} withdraws an earlier approval of the same definition`, async () => {
    const work = await careful();
    try {
      await work.writeTests();
      const head = await work.recordHead();
      await work.reply(head, { kind: "issue_comment", body: "/tenet approve" });
      await work.reply(head, { kind: "issue_comment", body, created_at: later(60) });
      await notApproved(work, body);
      assert.match((await work.next()).next_actions[0]?.command ?? "", expected);
    } finally { await work.cleanup(); }
  });
}

test("two different answers whose order cannot be proven approve nothing", async () => {
  const work = await careful();
  try {
    await work.writeTests();
    const head = await work.recordHead();
    await work.reply(head, { kind: "issue_comment", body: "/tenet approve" });
    await work.reply(head, { kind: "issue_comment", body: "/tenet pick 2" });
    await notApproved(work, "same second");
  } finally { await work.cleanup(); }
});

function localAnswer(option: string) {
  return JSON.stringify({ id: "01ARZ3NDEKTSV4RRFFQ69G5FA9", prev: [], type: "decision.made", work: "CP-0001", time: at,
    by: "owner", data: { kind: "approve", name: "approve-definition", request: "local", option,
      definition_digest: "sha256:" + sha256(Buffer.from(definition)),
      criteria_digest: "sha256:" + sha256(Buffer.from(criteria)) } }) + "\n";
}
const localEvent = `${folder}/events/01ARZ3NDEKTSV4RRFFQ69G5FA9.json`;

test("a local answer counts only for what it says, and cannot be overridden from the other side", async () => {
  for (const [recorded, option] of [[null, "revise"], ["/tenet approve", "revise"], ["/tenet pick 2", "approve"]] as const) {
    const work = await careful();
    try {
      await work.writeTests();
      if (recorded) {
        const head = await work.recordHead();
        await work.reply(head, { kind: "issue_comment", body: recorded });
      }
      await work.repo.write(localEvent, localAnswer(option));
      await notApproved(work, `${recorded} then local ${option}`);
    } finally { await work.cleanup(); }
  }
});

test("at verify a local approval counts only when its request allowed local proof", async () => {
  const { definitionAnswer } = await import("../../dist/work/approvals.js");
  const work = await careful();
  try {
    await work.repo.write(localEvent, localAnswer("approve"));
    const identity = { cwd: work.repo.path, directory: path.join(work.repo.path, folder), packet: { id: "CP-0001" } };
    const approval = JSON.parse(localAnswer("approve"));
    const { definition_digest, criteria_digest } = approval.data;
    const request = (proof?: string, other: Record<string, unknown> = {}) => ({ id: approval.data.request,
      type: "decision.requested",
      data: { name: "approve-definition", definition_digest, criteria_digest, proof, ...other } });
    const verdict = async (events: unknown[]) => (await definitionAnswer(identity as never, events as never)).verdict;
    for (const level of ["observe", "protect", "verify"]) {
      // A standard that has the verify level; under an earlier one the policy falls back to observe.
      await work.repo.write("tenet.yaml", `standard: ~0.1\nlevel: ${level}\n`);
      const unasked = level === "verify" ? null : "approve";
      assert.equal(await verdict([approval]), unasked, level);
      assert.equal(await verdict([request(), approval]), unasked, level);
      assert.equal(await verdict([request("local"), approval]), "approve", level);
      // A request about something else, or about other bytes, lends its local proof to nothing.
      for (const other of [{ name: "resolve-conflict" }, { name: undefined },
        { definition_digest: "sha256:" + "0".repeat(64) }, { definition_digest: undefined },
        { criteria_digest: "sha256:" + "0".repeat(64) }, { criteria_digest: undefined }]) {
        assert.equal(await verdict([request("local", other), approval]), unasked, `${level} ${JSON.stringify(other)}`);
      }
    }
  } finally { await work.cleanup(); }
});

test("a recorded approval counts only when request, presentation and decision are there and agree", async () => {
  const work = await careful();
  try {
    await work.writeTests();
    const records = new GitRecords(work.repo.path);
    const definitionDigest = "sha256:" + sha256(Buffer.from(definition));
    const criteriaDigest = "sha256:" + sha256(Buffer.from(criteria));
    const request = makeRequest({ repository, work: "pr-1", target: "CP-0001",
      subject: { kind: "definition", digest: definitionDigest }, decision_kind: "approve", decision_name: "approve-definition",
      definition_digest: definitionDigest, criteria_digest: criteriaDigest, question: "Approve?",
      choices: [{ id: "3", label: "approve" }], evaluation_id: "a".repeat(16), policy_revision: "sha1:" + "b".repeat(40),
      allowed_actors: ["owner"] });
    let written = 0;
    const forge = async (change: { request?: object; decision?: object; presentation?: object | null }) => {
      written += 1;
      const stored = { ...request, ...change.request } as typeof request;
      // Each case gets its own request ID, so that only the case's own fault can refuse it.
      const id = change.request && "request_id" in change.request ? stored.request_id
        : makeRequest({ ...stored, question: `Approve ${written}?` }).request_id;
      const saved = { ...stored, question: `Approve ${written}?`, request_id: id };
      const files: Record<string, string> = {
        [`decisions/requests/${written}.json`]: JSON.stringify(saved),
        [`decisions/${String(written).repeat(64)}.json`]: JSON.stringify({ actor: "owner", target: "CP-0001", kind: "approve",
          name: "approve-definition", request_id: id, evaluation_id: saved.evaluation_id,
          subject: { kind: "definition", digest: definitionDigest }, "x-criteria-digest": criteriaDigest,
          proof: { strength: "forge-verified" }, ...change.decision }),
      };
      if (change.presentation !== null) {
        files[`decisions/presentations/${written}.json`] = JSON.stringify({ request_id: id, repository, work: "pr-1",
          evaluation_id: saved.evaluation_id, presented_at: at, ...change.presentation });
      }
      await records.write(await records.read([]), files, "forged");
      work.repo.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
    };
    for (const [label, change] of [
      ["no presentation", { presentation: null }],
      ["wrong request ID", { request: { request_id: "sha256:" + "0".repeat(64) } }],
      ["actor not allowed", { decision: { actor: "mallory" } }],
      ["another evaluation", { decision: { evaluation_id: "c".repeat(16) } }],
      ["presented under another evaluation", { presentation: { evaluation_id: "c".repeat(16) } }],
      ["not an approval request", { request: { decision_kind: "choose" } }],
    ] as const) {
      await forge(change);
      await notApproved(work, label);
    }
    await forge({});
    assert.match((await work.pin()).result.pin.digest, /^sha256:/, "control: a complete, consistent record");
  } finally { await work.cleanup(); }
});

test("answers that cannot be ordered say how to get out, and changing the definition does", async () => {
  const work = await careful();
  try {
    const head = await work.recordHead();
    await work.reply(head, { kind: "issue_comment", body: "/tenet approve" });
    await work.reply(head, { kind: "issue_comment", body: "/tenet pick 2" });
    assert.deepEqual((await work.next()).next_actions,
      [{ who: "Owner", action: "change-definition-answers-disagree", command: null }]);
    await work.recordHead();
    const why = (await work.card()).why.map(({ text }) => text).join("\n");
    assert.match(why, /answers on this definition disagree.*change definition\.md or criteria\.json/);
    assert.doesNotMatch(why, /approve-definition by owner: detected/);
    await work.repo.write(`${folder}/definition.md`, definition + "- [AB-2] rejects an empty name\n");
    const [action] = (await work.next()).next_actions;
    assert.notEqual(action?.action, "change-definition-answers-disagree");
    assert.match(action?.command ?? "", /^tenet assign /);
  } finally { await work.cleanup(); }
});
