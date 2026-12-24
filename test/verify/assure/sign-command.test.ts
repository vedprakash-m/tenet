import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { makeRequest, parseDecisionReply } from "../../../dist/verify/decisions.js";
import { writeRefFiles } from "../../../dist/core/git.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";

const at = "2029-01-01T00:00:00Z";
const challenge = "fixture-challenge";
const quiet = { write: () => true };

function request(base: string) {
  return makeRequest({
    repository: "fixture/project", work: "pr-1", target: "tenet.yaml",
    subject: { kind: "commit", digest: `sha1:${base}` }, decision_kind: "approve",
    decision_name: "change-policy", question: "Approve?", choices: [{ id: "1", label: "approve" }],
    evaluation_id: "evaluation-1", policy_revision: `sha1:${base}`, allowed_actors: ["owner"],
    expires_at: "2030-01-01T00:00:00Z",
  });
}

async function fixture(t: import("node:test").TestContext) {
  const repo = await tmpRepo("b3-sign-command");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", "standard: ~0.1\nlevel: observe\nowners:\n  - {id: owner, name: Owner, forge_accounts: [owner-login]}\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const value = request(base);
  const key = path.join(repo.path, "throwaway-key");
  const generated = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key], { encoding: "utf8" });
  assert.equal(generated.status, 0, generated.stderr);
  const tree = repo.git(["mktree"], "").trim();
  const root = repo.git(["commit-tree", tree, "-m", "records"]).trim();
  repo.git(["update-ref", "refs/tenet/records", root]);
  await writeRefFiles("refs/tenet/records", {
    [`decisions/requests/${value.request_id}.json`]: jcs(value) + "\n",
    [`decisions/challenges/${value.request_id.slice(7)}/${sha256("owner")}.json`]: jcs({ challenge }) + "\n",
  }, "fixture signing request", { cwd: repo.path });
  return { repo, value, key };
}

test("[AB-B3-1] tenet sign prints the stored request payload and signs it with an explicit throwaway key", async (t) => {
  const { repo, value, key } = await fixture(t);
  const output: string[] = [];
  const code = await run(["--cwd", repo.path, "sign", value.request_id, "--actor", "owner", "--choice", "1", "--key", key],
    { stdout: { write: (text) => { output.push(String(text)); return true; } }, stderr: quiet, now: () => new Date(at) });
  assert.equal(code, 0);
  const text = output.join("");
  assert.match(text, /"domain":"tenet.decision.person-present.v1"/);
  assert.match(text, /-----BEGIN SSH SIGNATURE-----/);
  assert.match(text, new RegExp(value.request_id));
});

test("[AB-B3-2] a multiline sign reply carries exactly one SSH signature", () => {
  const signature = "-----BEGIN SSH SIGNATURE-----\nabc=\n-----END SSH SIGNATURE-----\n";
  assert.deepEqual(parseDecisionReply(`/tenet sign @evaluation-1\n${signature}`),
    { kind: "sign", evaluation_id: "evaluation-1", signature });
  assert.deepEqual(parseDecisionReply(`/tenet sign @evaluation-1\n\`\`\`text\n${signature}\`\`\``),
    { kind: "sign", evaluation_id: "evaluation-1", signature });
  assert.equal(parseDecisionReply(`/tenet sign @evaluation-1\n${signature}extra`), null);
});
