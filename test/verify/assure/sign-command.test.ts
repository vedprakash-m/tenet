import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { run } from "../../../dist/cli.js";
import { jcs, sha256 } from "../../../dist/core/hash.js";
import { makeRequest, parseDecisionReply } from "../../../dist/verify/decisions.js";
import { writeRefFiles } from "../../../dist/core/git.js";
import { tmpRepo } from "../../helpers/tmpRepo.ts";
import { securityKey } from "./sshsig.ts";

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

test("[AB-B3-1] the OpenSSH signing helper still signs a throwaway key", async (t) => {
  const { repo, value, key } = await fixture(t);
  const module = await import("../../../dist/commands/sign.js");
  const signature = await module.signPayload(Buffer.from(value.request_id), key);
  assert.match(signature, /-----BEGIN SSH SIGNATURE-----/);
});

test("[AB-B3-12] tenet sign refuses an ordinary key before invoking OpenSSH signing", async (t) => {
  const { repo, value, key } = await fixture(t);
  const output: string[] = [];
  const code = await run(["--cwd", repo.path, "sign", value.request_id, "--actor", "owner", "--choice", "1", "--key", key],
    { stdout: quiet, stderr: { write: (text) => { output.push(String(text)); return true; } }, now: () => new Date(at) });
  assert.equal(code, 2);
  assert.match(output.join(""), /sk-ssh-ed25519@openssh\.com/);
  assert.match(output.join(""), /sk-ecdsa-sha2-nistp256@openssh\.com/);
  assert.match(output.join(""), /owners.*owner.*keys/i);
});

test("[AB-B3-13] command validation refuses unregistered, revoked and future security keys", async (t) => {
  const { repo, value } = await fixture(t);
  const key = securityKey();
  await repo.write("key.pub", key.line);
  const module = await import("../../../dist/commands/sign.js");
  const command = module.makeSignCommand({ terminal: true, sign: async () => "signed" });
  const context = { args: [value.request_id], options: { "--actor": "owner", "--choice": "1", "--key": "key.pub" },
    cwd: repo.path, json: true, quiet: false, verbose: false, offline: false, stdin: process.stdin, stdout: quiet, stderr: quiet,
    now: () => new Date(at) };
  const unregistered = await command.run(context);
  assert.equal(unregistered.findings[0].code, "TN-USAGE-WORK");
  assert.match(unregistered.findings[0].message, /not registered/i);
  for (const entry of [{ added: "2028-01-01", revoked: "2028-12-31" }, { added: "2030-01-01" }]) {
    await repo.write("tenet.yaml", `standard: ~0.1\nlevel: observe\nowners:\n  - {id: owner, name: Owner, forge_accounts: [owner-login], keys: [{public_key: "${key.line}", added: "${entry.added}"${entry.revoked ? `, revoked: "${entry.revoked}"` : ""}}]}\n`);
    repo.git(["add", "tenet.yaml"]); repo.git(["commit", "-qm", "policy"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    const updated = request(base);
    await writeRefFiles("refs/tenet/records", { [`decisions/requests/${updated.request_id}.json`]: jcs(updated) + "\n",
      [`decisions/challenges/${updated.request_id.slice(7)}/${sha256("owner")}.json`]: jcs({ challenge }) + "\n" }, "updated fixture", { cwd: repo.path });
    const result = await command.run({ ...context, args: [updated.request_id] });
    assert.equal(result.findings[0].code, "TN-USAGE-WORK");
    assert.match(result.findings[0].message, entry.revoked ? /revoked/i : /not yet valid/i);
  }
  await repo.write("tenet.yaml", `standard: ~0.1\nlevel: observe\nowners:\n  - {id: owner, name: Owner, forge_accounts: [owner-login], keys: [{public_key: "${key.line}", added: "2028-01-01"}]}\n`);
  repo.git(["add", "tenet.yaml"]); repo.git(["commit", "-qm", "active policy"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const updated = request(base);
  await writeRefFiles("refs/tenet/records", { [`decisions/requests/${updated.request_id}.json`]: jcs(updated) + "\n",
    [`decisions/challenges/${updated.request_id.slice(7)}/${sha256("owner")}.json`]: jcs({ challenge }) + "\n" }, "active fixture", { cwd: repo.path });
  const valid = await command.run({ ...context, args: [updated.request_id] });
  assert.equal(valid.value.signature, "signed");
  const defaulted = await command.run({ ...context, args: [updated.request_id], options: { "--actor": "owner", "--choice": "1" } });
  assert.equal(defaulted.value.signature, "signed");
});

test("[AB-B3-14] a passphrase key uses its companion public key without prompting", async (t) => {
  const { repo, value } = await fixture(t);
  const key = securityKey();
  const filename = path.join(repo.path, "encrypted-key");
  const generated = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "throwaway-passphrase", "-f", filename], { encoding: "utf8" });
  assert.equal(generated.status, 0, generated.stderr);
  await repo.write("encrypted-key.pub", `${key.line} ${"x".repeat(1000)}`);
  await repo.write("tenet.yaml", `standard: ~0.1\nlevel: observe\nowners:\n  - {id: owner, name: Owner, forge_accounts: [owner-login], keys: [{public_key: "${key.line}", added: "2028-01-01"}]}\n`);
  repo.git(["add", "tenet.yaml"]); repo.git(["commit", "-qm", "registered"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const updated = request(base);
  await writeRefFiles("refs/tenet/records", { [`decisions/requests/${updated.request_id}.json`]: jcs(updated) + "\n",
    [`decisions/challenges/${updated.request_id.slice(7)}/${sha256("owner")}.json`]: jcs({ challenge }) + "\n" }, "encrypted fixture", { cwd: repo.path });
  const module = await import("../../../dist/commands/sign.js");
  const command = module.makeSignCommand({ terminal: true, sign: async () => "signed" });
  const context = { args: [updated.request_id], options: { "--actor": "owner", "--choice": "1", "--key": "encrypted-key" },
    cwd: repo.path, json: true, quiet: false, verbose: false, offline: false, stdin: process.stdin, stdout: quiet, stderr: quiet,
    now: () => new Date(at) };
  const result = await command.run(context);
  assert.equal(result.value.signature, "signed");
  await rm(`${filename}.pub`);
  const unknown = await command.run(context);
  assert.equal(unknown.findings[0].code, "TN-USAGE-WORK");
  assert.match(unknown.findings[0].message, /key type could not be learned/i);
});

test("[AB-B3-15] signing waits beyond five seconds for a stand-in OpenSSH process", async (t) => {
  const { repo, key } = await fixture(t);
  await repo.write("standin.cjs", `const fs=require("node:fs"); const file=process.argv.at(-1); setTimeout(()=>{fs.writeFileSync(file+".sig","signed");},8000);`);
  const module = await import("../../../dist/commands/sign.js");
  const start = Date.now();
  const value = await module.signPayload(Buffer.from("payload"), key,
    { command: process.execPath, commandArgs: [path.join(repo.path, "standin.cjs")] });
  assert.equal(value, "signed");
  assert.ok(Date.now() - start >= 7_500);
});

test("[AB-B3-16] signing reports timeout and cancellation distinctly", async (t) => {
  const { repo, key } = await fixture(t);
  await repo.write("timeout.cjs", `setTimeout(()=>{},10000);`);
  const module = await import("../../../dist/commands/sign.js");
  await assert.rejects(module.signPayload(Buffer.from("payload"), key,
    { command: process.execPath, commandArgs: [path.join(repo.path, "timeout.cjs")], timeoutMs: 100 }),
    (error: { message?: string }) => /timed out/i.test(error.message ?? ""));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(module.signPayload(Buffer.from("payload"), key,
    { command: process.execPath, commandArgs: [path.join(repo.path, "timeout.cjs")], signal: controller.signal }),
    (error: { message?: string }) => /cancelled/i.test(error.message ?? ""));
});

test("[AB-B3-17] the command announces touch and refuses without a terminal", async (t) => {
  const { repo } = await fixture(t);
  const key = securityKey();
  await repo.write("key.pub", key.line);
  await repo.write("tenet.yaml", `standard: ~0.1\nlevel: observe\nowners:\n  - {id: owner, name: Owner, forge_accounts: [owner-login], keys: [{public_key: "${key.line}", added: "2028-01-01"}]}\n`);
  repo.git(["add", "tenet.yaml"]); repo.git(["commit", "-qm", "registered"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  const updated = request(base);
  await writeRefFiles("refs/tenet/records", { [`decisions/requests/${updated.request_id}.json`]: jcs(updated) + "\n",
    [`decisions/challenges/${updated.request_id.slice(7)}/${sha256("owner")}.json`]: jcs({ challenge }) + "\n" }, "terminal fixture", { cwd: repo.path });
  const module = await import("../../../dist/commands/sign.js");
  const stderr: string[] = [];
  const command = module.makeSignCommand({ terminal: true, sign: async () => {
    assert.match(stderr.join(""), /Touch your security key when it blinks\./);
    return "signed";
  } });
  const context = { args: [updated.request_id], options: { "--actor": "owner", "--choice": "1", "--key": "key.pub" },
    cwd: repo.path, json: true, quiet: false, verbose: false, offline: false, stdin: process.stdin, stdout: quiet,
    stderr: { write: (text: string) => { stderr.push(String(text)); return true; } }, now: () => new Date(at) };
  assert.equal((await command.run(context)).value.signature, "signed");
  const noTerminal = module.makeSignCommand({ terminal: false, sign: async () => assert.fail("must not sign without a terminal") });
  const refused = await noTerminal.run(context);
  assert.match(refused.findings[0].message, /no terminal/i);
  assert.match(refused.findings[0].fix, /terminal/i);
});

test("[AB-B3-2] a multiline sign reply carries exactly one SSH signature", () => {
  const signature = "-----BEGIN SSH SIGNATURE-----\nabc=\n-----END SSH SIGNATURE-----\n";
  assert.deepEqual(parseDecisionReply(`/tenet sign @evaluation-1\n${signature}`),
    { kind: "sign", evaluation_id: "evaluation-1", signature });
  assert.deepEqual(parseDecisionReply(`/tenet sign @evaluation-1\n\`\`\`text\n${signature}\`\`\``),
    { kind: "sign", evaluation_id: "evaluation-1", signature });
  assert.equal(parseDecisionReply(`/tenet sign @evaluation-1\n${signature}extra`), null);
});
