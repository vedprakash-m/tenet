// At `assure` a kept approval or waiver is checked again against who has written the change since (CP-0047).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { buildVerify } from "./build.ts";

buildVerify();
const { readCareful } = await import("../../dist/verify/outcomes.js");
const { applyHealthDecisions } = await import("../../dist/verify/health-record.js");
const { makeRequest, decisionRevision } = await import("../../dist/verify/decisions.js");
const { sha256 } = await import("../../dist/core/hash.js");

const digest = (text: string) => "sha256:" + sha256(Buffer.from(text));
const definition = "## Acceptance\n- [AB-1] returns a greeting\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
  acceptance: [{ id: "AB-1", text: "returns a greeting", class: "behavior", methods: ["test"], pass_rule: "binary",
    test_ids: ["AB-1"] }] });


const bindings = { definition_digest: digest(definition), criteria_digest: digest(criteria) };
function records(strength: string, base: string) {
  const request = makeRequest({ repository: "fixture/project", work: "pr-1", target: "CP-0001",
    subject: { kind: "definition", digest: bindings.definition_digest, base }, decision_kind: "approve",
    decision_name: "approve-definition", ...bindings, question: "Approve?", choices: [{ id: "3", label: "approve" }],
    evaluation_id: "evaluation-1", policy_revision: base, allowed_actors: ["owner"] });
  const decision = { request_id: request.request_id, kind: "approve", name: "approve-definition", target: "CP-0001",
    subject: { kind: "definition", digest: bindings.definition_digest }, "x-criteria-digest": bindings.criteria_digest,
    evaluation_id: "evaluation-1", actor: "owner", proof: { strength } };
  return {
    [`decisions/requests/${request.request_id.slice(7)}.json`]: JSON.stringify(request),
    "decisions/presentations/one.json": JSON.stringify({ request_id: request.request_id, repository: "fixture/project",
      work: "pr-1", evaluation_id: "evaluation-1" }),
    [`decisions/${"1".repeat(64)}.json`]: JSON.stringify(decision),
    [`observations/pr-1/${"1".repeat(64)}.json`]: JSON.stringify({ data: { candidate: decision,
      repository: "fixture/project", observation: { created_at: "2029-01-01T00:00:00Z" } } }),
  };
}

async function packet() {
  const repo = await tmpRepo("assure-strength");
  const commit = () => { repo.git(["add", "-A"]); repo.git(["commit", "-qm", "work"]); return repo.git(["rev-parse", "HEAD"]).trim(); };
  await repo.write("readme.md", "base\n");
  const base = commit();
  const folder = "tenet/packets/CP-0001-greeting";
  await repo.write(`${folder}/packet.yaml`, "id: CP-0001\ntitle: G\ntype: feature\nlane: careful\nstage: build\nstatus: active\nhistory: []\n");
  await repo.write(`${folder}/definition.md`, definition);
  await repo.write(`${folder}/criteria.json`, criteria);
  return { repo, base, merge: commit(), folder };
}

test("careful outcome at assure: an approver who committed later, or unreadable committers, is no approval", async () => {
  const work = await packet();
  try {
    const approved = async (level: "verify" | "assure", committers: () => Promise<string[]>) => {
      const read = await readCareful({ cwd: work.repo.path, merge: work.merge, mergedAt: "2029-01-02T00:00:00Z",
        head: work.merge, base: work.base, pr: 1, repository: "fixture/project", records: "tenet", prefix: "R",
        owners: [{ id: "owner", forge_accounts: ["owner-login", "owner-work"] }], author: "agent", committers,
        shared: records("forge-verified", `sha1:${work.base}`), judgeCards: [], level });
      assert.ok(read && "data" in read);
      return read.data.approval_ref !== undefined;
    };
    assert.equal(await approved("assure", async () => ["agent"]), true, "an independent approver");
    assert.equal(await approved("assure", async () => ["agent", "owner-work"]), false, "committed after approving");
    assert.equal(await approved("assure", async () => { throw new Error("unlinked"); }), false, "unreadable");
    assert.equal(await approved("verify", async () => ["agent", "owner-work"]), true, "verify is as before");
  } finally { await work.repo.cleanup(); }
});

test("health waiver at assure: none of the owner's accounts may have committed to the change", () => {
  const base = "a".repeat(40), commit = "b".repeat(40);
  const waived = (level: "verify" | "assure", committers: string[]) => {
    const results = [{ indicator: "lint", area: "app", status: "regressed", blocks: true }];
    const notes = applyHealthDecisions({ results, areas: new Map([["app", {}]]), tested: { base, commit }, evaluation: "e1",
      policy: { level, owners: [{ id: "pat", forge_accounts: ["pat", "pat-work"] }], bots: [],
        health: { indicators: { lint: { owner: "pat", check: "lint" } } } },
      records: [{ account: "pat", decision: { kind: "waive", name: "accept-health-regression", target: "lint",
        evaluation_id: "e1", subject: { digest: decisionRevision(commit), base: decisionRevision(base) },
        scope: { area: "app", indicator: "lint" }, reason: "r", expiry: "2030-01-01T00:00:00Z",
        proof: { strength: "forge-verified", policy_revision: decisionRevision(base) } } }],
      subject: { author: "agent", committers }, now: new Date("2029-01-01T00:00:00Z") } as never);
    if (results[0]!.status !== "waived") console.log(notes);
  return results[0]!.status === "waived";
  };
  assert.equal(waived("assure", ["agent"]), true, "an independent owner");
  assert.equal(waived("assure", ["agent", "pat-work"]), false, "another account of the owner committed");
  assert.equal(waived("verify", ["agent", "pat-work"]), true, "verify is as before");
});
