import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildVerify } from "../build.ts";
import { securityKey, sshsig, type TestKey } from "./sshsig.ts";

buildVerify();
const { makeRequest } = await import("../../../dist/verify/decisions.js");
const { personPresentPayload } = await import("../../../dist/verify/attest.js");
const person = await import("../../../dist/verify/person-present.js");

const key = securityKey();
const request = makeRequest({
  repository: "fixture/project", work: "pr-4", target: "tenet.yaml",
  subject: { kind: "commit", digest: `sha1:${"a".repeat(40)}` },
  decision_kind: "approve", decision_name: "change-policy", question: "Approve the policy change?",
  choices: [{ id: "1", label: "stop" }], evaluation_id: "evaluation-1", policy_revision: `sha1:${"b".repeat(40)}`,
  allowed_actors: ["owner"], expires_at: "2030-01-01T00:00:00Z",
});
const owner = (keys: unknown[] = [{ public_key: key.line, added: "2028-01-01" }]) =>
  ({ owners: [{ id: "owner", name: "Owner", forge_accounts: ["Owner-Login"], keys }] });
const payloadFor = (choice = "1", challenge = "challenge-1", actor = "owner", from = request) =>
  personPresentPayload(from, choice, actor, challenge);
const input = (change: Record<string, unknown> = {}) => ({
  request, choice_id: "1", actor_id: "owner", challenge: "challenge-1",
  signature: sshsig(key, payloadFor()), policy: owner(), repository: "fixture/project",
  received_at: "2029-01-01T00:00:00Z", pr_author: "agent-bot", ...change,
});
const refused = (change: Record<string, unknown>, reason: string) =>
  assert.deepEqual(person.verifyKeyDecision(input(change)), { accepted: false, reason });

test("a security-key signature over the request is accepted, for both key types", () => {
  const result = person.verifyKeyDecision(input());
  assert.equal(result.accepted, true);
  assert.equal(result.accepted && result.counter, 7);
  const ec = securityKey("ecdsa", "ssh:tenet");
  const other = person.verifyKeyDecision(input({ signature: sshsig(ec, payloadFor()),
    policy: owner([{ public_key: ec.line, added: "2028-01-01" }]) }));
  assert.equal(other.accepted && other.application, "ssh:tenet");
});

test("a decision without a security-key signature is refused", () => {
  const pair = generateKeyPairSync("ed25519");
  const line = `ssh-ed25519 ${Buffer.from("plain").toString("base64")}`;
  refused({ signature: "" }, "unreadable");
  refused({ signature: sign(null, payloadFor(), pair.privateKey).toString("base64") }, "unreadable");
  const plain: TestKey = { ...key, type: "ssh-ed25519" };
  refused({ signature: sshsig(plain, payloadFor()), policy: owner([{ public_key: line, added: "2028-01-01" }]) }, "key");
});

test("the user-presence flag is required", () => {
  refused({ signature: sshsig(key, payloadFor(), { flags: 0x00 }) }, "presence");
  refused({ signature: sshsig(key, payloadFor(), { flags: 0x04 }) }, "presence");
});

test("the signature covers exactly this request, choice, actor and challenge", () => {
  refused({ signature: sshsig(key, payloadFor("1", "another")) }, "signature");
  refused({ challenge: "another" }, "signature");
  const later = makeRequest({ ...request, evaluation_id: "evaluation-2" });
  refused({ request: later }, "signature");
  refused({ signature: sshsig(key, payloadFor(), { namespace: "git" }) }, "signature");
  refused({ signature: sshsig(key, payloadFor(), { application: "ssh:other" }) }, "signature");
  refused({ request: { ...request, target: "something else" } }, "request");
  refused({ repository: "other/project" }, "request");
  refused({ choice_id: "2" }, "request");
  refused({ challenge: "" }, "request");
});

test("only a registered key of an allowed owner counts, and revocation and dates apply", () => {
  const stranger = securityKey();
  refused({ signature: sshsig(stranger, payloadFor()) }, "key");
  refused({ policy: owner([]) }, "key");
  refused({ policy: {} }, "actor");
  refused({ actor_id: "someone" }, "actor");
  const entry = { public_key: key.line, added: "2028-01-01" };
  refused({ policy: owner([{ ...entry, revoked: "2029-01-01" }]) }, "revoked");
  refused({ policy: owner([entry, { ...entry, revoked: "2028-06-01" }]) }, "revoked");
  refused({ policy: owner([{ ...entry, revoked: "not a date" }]) }, "revoked");
  refused({ policy: owner([{ ...entry, added: "2029-06-01" }]) }, "key");
  refused({ policy: owner([{ public_key: key.line }]) }, "key");
  assert.equal(person.verifyKeyDecision(input({ policy: owner([{ ...entry, revoked: "2029-01-02" }]) })).accepted, true);
});

test("expired requests, missing times and the pull request's own author are refused", () => {
  refused({ received_at: "2030-01-01T00:00:00Z" }, "expired");
  refused({ received_at: undefined }, "unreadable");
  refused({ pr_author: "owner-login" }, "self");
  refused({ pr_author: undefined }, "unreadable");
});

test("damaged signatures are refused, never thrown", () => {
  const good = sshsig(key, payloadFor());
  const bytes = Buffer.from(good.split("\n").slice(1, -2).join(""), "base64");
  const armor = (value: Buffer) => `-----BEGIN SSH SIGNATURE-----\n${value.toString("base64")}\n-----END SSH SIGNATURE-----\n`;
  for (const damaged of [armor(bytes.subarray(0, bytes.length - 3)), armor(Buffer.concat([bytes, Buffer.from([0])])),
    good.replace("BEGIN", "BEGAN"), `${good}x`, 5, null]) {
    refused({ signature: damaged }, "unreadable");
  }
});

test("OpenSSH itself verifies the test signatures, so the layout is the real one", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tenet-sk-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("ssh-keygen is not installed");
  for (const signer of [securityKey(), securityKey("ecdsa")]) {
    const file = join(directory, "signature");
    writeFileSync(file, sshsig(signer, payloadFor()));
    execFileSync("ssh-keygen", ["-Y", "check-novalidate", "-n", "tenet-decision", "-s", file], { input: payloadFor(), stdio: ["pipe", "pipe", "pipe"] });
  }
});

function memory() {
  const files: Record<string, string> = {};
  return { files,
    async read(paths: string[]) {
      return { tip: null, files: Object.fromEntries(paths.filter((path) => path in files).map((path) => [path, files[path]!])) };
    },
    async write(_snapshot: unknown, changes: Record<string, string>) { Object.assign(files, changes); return true; },
  };
}

test("the challenge comes from the store, is used once, and replay returns the first answer", async () => {
  const store = memory();
  const without = input();
  assert.deepEqual(await person.acceptKeyDecision(store, without), { accepted: false, reason: "challenge" });
  const challenge = await person.issueKeyChallenge(store, request, "owner");
  assert.ok(challenge && challenge.length >= 43);
  assert.equal(await person.issueKeyChallenge(store, request, "owner"), challenge);
  const signature = sshsig(key, payloadFor("1", challenge));
  const first = await person.acceptKeyDecision(store, input({ signature }));
  assert.equal(first.accepted, true);
  assert.deepEqual(await person.acceptKeyDecision(store, input({ signature })), first);
  const second = sshsig(key, payloadFor("1", challenge), { counter: 8 });
  assert.deepEqual(await person.acceptKeyDecision(store, input({ signature: second })), { accepted: false, reason: "replay" });
});

test("a store that cannot be read or written refuses", async () => {
  const store = memory();
  const challenge = (await person.issueKeyChallenge(store, request, "owner"))!;
  const signature = sshsig(key, payloadFor("1", challenge));
  const broken = { ...store, async write() { return false; } };
  assert.deepEqual(await person.acceptKeyDecision(broken, input({ signature }), async () => {}), { accepted: false, reason: "unreadable" });
  for (const path of Object.keys(store.files)) store.files[path] = "not json";
  assert.deepEqual(await person.acceptKeyDecision(store, input({ signature })), { accepted: false, reason: "challenge" });
});

test("at assure a bare strength string does not count; below assure nothing changes", () => {
  for (const strength of ["person-present", "forge-verified"]) {
    assert.equal(person.countsWithoutSignature(strength, "assure"), false);
    for (const level of ["observe", "protect", "verify", undefined]) {
      assert.equal(person.countsWithoutSignature(strength, level), true);
    }
  }
  for (const level of ["observe", "assure"]) assert.equal(person.countsWithoutSignature("key", level), false);
});

test("dates are strict UTC: an impossible or zoneless date is refused, never rolled over", () => {
  for (const bad of ["2029-02-30T00:00:00Z", "2029-01-01T00:00:00", "2029-01-01T00:00:00+01:00", "2029-01-01", "1 Jan 2029"]) {
    refused({ received_at: bad }, "unreadable");
  }
  const later = makeRequest({ ...request, expires_at: "2029-02-30T00:00:00Z" });
  refused({ request: later, signature: sshsig(key, payloadFor("1", "challenge-1", "owner", later)) }, "unreadable");
  const entry = { public_key: key.line, added: "2028-01-01" };
  refused({ policy: owner([{ ...entry, added: "2028-02-30" }]) }, "key");
  refused({ policy: owner([{ ...entry, added: "1 Jan 2028" }]) }, "key");
  refused({ policy: owner([{ ...entry, revoked: "2029-02-30" }]) }, "revoked");
  refused({ policy: owner([{ ...entry, revoked: "June 1, 2029" }]) }, "revoked");
});

test("the registered line must name the key's own type, and a mislabelled revocation still counts", () => {
  const mislabelled = key.line.replace("sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com");
  refused({ policy: owner([{ public_key: mislabelled, added: "2028-01-01" }]) }, "key");
  refused({ policy: owner([{ public_key: key.line, added: "2028-01-01" },
    { public_key: mislabelled, added: "2028-01-01", revoked: "2028-06-01" }]) }, "revoked");
});

test("an ECDSA integer with redundant leading zeros is refused", () => {
  const ec = securityKey("ecdsa");
  const policy = owner([{ public_key: ec.line, added: "2028-01-01" }]);
  for (const padR of [1, 2]) {
    let checked = 0;
    // A value with its top bit set needs exactly one zero, so only a redundant one is under test.
    while (checked < 4) {
      const signature = sshsig(ec, payloadFor(), { padR });
      const result = person.verifyKeyDecision(input({ policy, signature }));
      if (result.accepted) assert.fail("a padded integer was accepted");
      checked += 1;
    }
  }
});

test("an oversized signature is refused before it is read", () => {
  const large = securityKey("ed25519", `ssh:${"a".repeat(20_000)}`);
  refused({ signature: sshsig(large, payloadFor()), policy: owner([{ public_key: large.line, added: "2028-01-01" }]) },
    "unreadable");
});
