import assert from "node:assert/strict";
import test from "node:test";
import { storedPolicyDecision } from "../../../dist/commands/rules.js";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { recordedHealthDecisions } from "../../../dist/verify/health-record.js";
import { GitRecords, persistDecisionAnswer } from "../../../dist/verify/records.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

/** A bare claim of a security key: at assure it has no signature to check, so it counts for nothing. */
const claim = { id: "one", kind: "approve", name: "change-policy", target: "health-ratchet", actor: "owner",
  evaluation_id: "evaluation", request_id: "sha256:" + "e".repeat(64), subject: { kind: "change", digest: "sha256:" + "a".repeat(64) },
  proof: { strength: "person-present", via: "reply", policy_revision: "sha1:" + "b".repeat(40) } };
const repository = "fixture/project";
const key = sha256(jcs(claim));
const observation = { kind: "decision-observation", schema_version: 1, data: { repository, pr: 1,
  source_kind: "issue_comment", decision: claim, findings: [], observation: { forge_source_id: "1",
    created_at: "2029-01-01T00:00:00Z", content_digest: "sha256:" + "c".repeat(64) } } };

test("a policy reader passes the requested level: a bare key claim does not count at assure", async (t) => {
  const repo = await tmpRepo("stored-level");
  t.after(repo.cleanup);
  const stored = async (level: string) => {
    await repo.write("tenet.yaml", `standard: 0.1.1\nlevel: ${level}\n`);
    await repo.write("decisions/one.json", jcs({ decision: claim }));
    repo.git(["add", "."]); repo.git(["commit", "-qm", level]);
    repo.git(["update-ref", "refs/tenet/records", "HEAD"]);
    return storedPolicyDecision(repo.path);
  };
  assert.ok(await stored("verify"), "the control decision was not read");
  assert.equal(await stored("assure"), undefined);
});

test("health decisions are read with the level", () => {
  const files = { [`observations/pr-1/${key}.json`]: jcs(observation) };
  assert.equal(recordedHealthDecisions(files, repository, 1).length, 1);
  assert.equal(recordedHealthDecisions(files, repository, 1, undefined, "assure").length, 0);
});

test("a repeated reply is answered with the level", async (t) => {
  const origin = await tmpRepo("stored-level-origin");
  const repo = await tmpRepo("stored-level-replay");
  t.after(async () => { await repo.cleanup(); await origin.cleanup(); });
  origin.git(["init", "--bare", "--quiet", "remote.git"]);
  repo.git(["commit", "--allow-empty", "-qm", "base"]);
  repo.git(["remote", "add", "origin", origin.path + "/remote.git"]);
  const store = new GitRecords(repo.path);
  assert.equal(await store.write(await store.read([]), { [`observations/pr-1/${key}.json`]: jcs(observation) + "\n" },
    "fixture"), true);
  const replay = (level?: string) => persistDecisionAnswer({ pr: 1, store,
    current: { evaluation_id: "evaluation", commit: "d".repeat(40) }, wait: async () => {}, ...(level ? { level } : {}),
    event: { kind: "issue_comment", repository, source_id: "1", actor_login: "owner", body: "/tenet approve",
      created_at: "2029-01-01T00:00:00Z", content_digest: "sha256:" + "c".repeat(64) } });
  assert.ok((await replay()).result.decision);
  assert.equal((await replay("assure")).result.decision, null);
});
