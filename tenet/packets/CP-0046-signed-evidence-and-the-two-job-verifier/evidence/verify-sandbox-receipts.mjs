import { execFileSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { verifyReceipt } from "@vedprakash-m/tenet";

const [cwd] = process.argv.slice(2);
if (!cwd || process.argv.length !== 3) {
  throw new Error("usage: node verify-sandbox-receipts.mjs <sandbox-checkout>");
}
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const target = "refs/remotes/origin/main";
const evidence = "refs/remotes/origin/tenet-evidence";
const keyId = "sandbox-2026-12";
const keyPath = ".tenet/keys/sandbox-2026-12.pub";
const remote = git("remote", "get-url", "origin").trim();
if (!/^(?:https:\/\/github\.com\/|git@github\.com:)vedprakash-m\/tenet-sandbox(?:\.git)?$/i.test(remote)) {
  throw new Error("expected the Tenet sandbox origin");
}
if (!git("ls-tree", target, "--", keyPath).trim()) {
  console.error(`Unavailable. Trusted public key ${keyPath} is absent on fetched sandbox main.`);
  process.exit(2);
}
const pem = git("show", `${target}:${keyPath}`).trim();
if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----$/.test(pem)) {
  throw new Error("expected a PEM public key at the approved path");
}
const publicKey = createPublicKey(pem);
if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("expected an Ed25519 public key");
const paths = git("ls-tree", "-r", "--name-only", "-z", evidence).split("\0").filter(Boolean);
const receipts = paths.filter((path) => path.endsWith(".json"));
if (!receipts.length) throw new Error("the fetched evidence ref has no receipts");
console.log(`Public-key commit: ${git("log", "-1", "--format=%H", target, "--", keyPath).trim()}`);
console.log(`Evidence ref: ${git("rev-parse", evidence).trim()}`);
console.log("| Evaluation | Producer run | Attempt | Key ID | Verified |");
console.log("| --- | --- | --- | --- | --- |");
let failed = false;
for (const path of receipts) {
  const label = /\/([a-f0-9]+)-(\d+)-(\d+)\.json$/.exec(path);
  let evaluation = label?.[1] ?? "—";
  let valid = false;
  let actualKey = "unknown";
  try {
    const { receipt, envelope } = JSON.parse(git("show", `${evidence}:${path}`));
    if (typeof receipt?.evaluation_id === "string" && /^[a-f0-9]+$/.test(receipt.evaluation_id)) evaluation = receipt.evaluation_id;
    if (typeof envelope?.key_id === "string" && /^[a-z0-9-]+$/i.test(envelope.key_id)) actualKey = envelope.key_id;
    const result = verifyReceipt({ receipt, envelope, key: { public_key: publicKey, key_id: keyId } });
    valid = actualKey === keyId && result.valid && result.evidence_state === "signed" &&
      result.store_path === `refs/tenet/evidence/${path}`;
  } catch {
    // Keep one verdict per receipt even if an individual stored record cannot be read.
  }
  console.log(`| ${evaluation} | ${label?.[2] ?? "—"} | ${label?.[3] ?? "—"} | ${actualKey} | ${valid ? "yes" : "no"} |`);
  failed ||= !valid;
}
if (failed) process.exitCode = 1;
