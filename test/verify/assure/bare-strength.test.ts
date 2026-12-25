// The readers that need only `forge-verified`: at `assure` a bare "person-present" is a claim nobody checked.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { buildVerify } from "../build.ts";

buildVerify();
const { evaluateHealthWaiver } = await import("../../../dist/verify/health-governance.js");
const { readCareful } = await import("../../../dist/verify/outcomes.js");
const { definitionAnswer } = await import("../../../dist/work/approvals.js");
const { makeRequest } = await import("../../../dist/verify/decisions.js");
const { git, writeRefFiles } = await import("../../../dist/core/git.js");
const { sha256 } = await import("../../../dist/core/hash.js");

const levels = ["observe", "protect", "verify", "assure"] as const;
const digest = (text: string) => "sha256:" + sha256(Buffer.from(text));
const definition = "## Acceptance\n- [AB-1] returns a greeting\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: [],
  acceptance: [{ id: "AB-1", text: "returns a greeting", class: "behavior", methods: ["test"], pass_rule: "binary",
    test_ids: ["AB-1"] }] });

test("health waiver: a bare person-present does not count at assure", () => {
  const indicator = { owner: "owner", check: "c" };
  const read = (level: string, strength: string) => evaluateHealthWaiver({
    policy: { level, owners: [{ id: "owner", name: "O", forge_accounts: ["person"] }], checks: {} },
    area: { owners: ["owner"] }, indicator, subject: { evaluation_id: "e", author: "a", committers: [], bots: [] },
    claim: { id: "lint", area: "app", status: "regressed" },
    decision: { kind: "waive", name: "accept-health-regression", evaluation_id: "e", target: "lint",
      scope: { area: "app", indicator: "lint" }, actor: { forge_account: "person" }, proof: { strength }, reason: "r",
      expiry: "2030-01-01T00:00:00Z" },
    evaluatedAt: new Date("2029-01-01T00:00:00Z"),
  } as never);
  for (const level of levels) {
    assert.equal("disposition" in read(level, "forge-verified") && !("code" in read(level, "forge-verified")), true, level);
    assert.equal("code" in read(level, "person-present"), level === "assure", level);
  }
});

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

test("careful outcome: a bare person-present approval is not an approval at assure", async () => {
  const work = await packet();
  try {
    for (const level of levels) {
      for (const strength of ["forge-verified", "person-present"]) {
        const read = await readCareful({ cwd: work.repo.path, merge: work.merge, mergedAt: "2029-01-02T00:00:00Z",
          head: work.merge, base: work.base, pr: 1, repository: "fixture/project", records: "tenet", prefix: "R",
          owners: [{ id: "owner", forge_accounts: ["owner-login"] }], author: "agent", committers: async () => ["agent"],
          shared: records(strength, `sha1:${work.base}`), judgeCards: [], level });
        assert.ok(read && "data" in read);
        assert.equal(read.data.approval_ref !== undefined, strength === "forge-verified" || level !== "assure",
          `${level} ${strength}`);
      }
    }
  } finally { await work.repo.cleanup(); }
});

test("definition approval: a recorded bare person-present needs a level that is known and below assure", async () => {
  const work = await packet();
  try {
    const { repo } = work;
    repo.git(["remote", "add", "origin", "https://github.com/fixture/project.git"]);
    const identity = { cwd: repo.path, directory: path.join(repo.path, work.folder), packet: { id: "CP-0001" } };
    const tree = (await git(["mktree"], { cwd: repo.path, input: "" })).trim();
    const root = repo.git(["commit-tree", tree, "-m", "root"]).trim();
    for (const strength of ["forge-verified", "person-present"]) {
      repo.git(["update-ref", "refs/tenet/records", root]);
      await writeRefFiles("refs/tenet/records", records(strength, `sha1:${work.base}`), "records", { cwd: repo.path });
      for (const level of levels) {
        const holdout = level === "assure" ? "holdout:\n  mode: external\n  check: hidden-cases\n  app: 4242\n" : "";
        await repo.write("tenet.yaml", `standard: ~0.1\nlevel: ${level}\n${holdout}`);
        const answer = await definitionAnswer(identity as never, []);
        // At `assure` a bare "person-present" is a claim nobody checked.
        assert.equal(answer.verdict, level === "assure" && strength === "person-present" ? null : "approve", `${level} ${strength}`);
      }
      // A policy that cannot be read proves nothing about the level.
      await repo.write("tenet.yaml", "level: [\n");
      assert.equal((await definitionAnswer(identity as never, [])).verdict, strength === "forge-verified" ? "approve" : null, strength);
    }
  } finally { await work.repo.cleanup(); }
});
