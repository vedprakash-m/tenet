import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";
import { buildVerify, emptyDeps } from "../verify/build.ts";
import { packageVersion } from "../helpers/packageVersion.ts";

buildVerify();
const { record } = await import("../../dist/verify/record.js");
const { GitRecords } = await import("../../dist/verify/records.js");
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
  by: "runner", data: { station: "define", verdict: "advance", disposition: "blocks" } }) + "\n";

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
  repo.git(["remote", "add", "origin", origin.path]);
  await repo.write(`${folder}/packet.yaml`,
    "id: CP-0001\ntitle: Greeting\ntype: feature\nlane: careful\nstage: define\nstatus: active\nhistory: []\n");
  await repo.write(`${folder}/definition.md`, definition);
  await repo.write(`${folder}/criteria.json`, criteria);
  await repo.write(`${folder}/events/01ARZ3NDEKTSV4RRFFQ69G5FA0.json`, gate);
  commit(repo);
  const posted: string[] = [];
  const recordHead = async () => {
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    const workflow = { id: "42", attempt: 1, workflow: "Tenet tests", head, repository, startedAt: at };
    const pull = { number: 1, head, base, body: definition, author: "agent-bot" };
    await record({ kind: "workflow_run", repository, run: workflow, base },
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
      });
    repo.git(["fetch", "-q", "--no-tags", "origin", "+refs/tenet/records:refs/tenet/records"]);
    return head;
  };
  const next = () => workNext("CP-0001", { cwd: repo.path });
  const cleanup = async () => { await repo.cleanup(); await origin.cleanup(); };
  return { repo, posted, recordHead, next, cleanup };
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
    assert.deepEqual(action?.request?.options, ["approve"]);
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
