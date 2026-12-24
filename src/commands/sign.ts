import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { catFileBatch } from "../core/git.js";
import { fail } from "../core/output.js";
import { loadPolicy } from "../policy/index.js";
import { personPresentPayload } from "../verify/attest.js";
import { makeRequest, type DecisionRequest } from "../verify/decisions.js";
import { keyChallengePaths, keyRegistration, securityKeyTypes } from "../verify/person-present.js";
import { localRecordsTip } from "../verify/records-reader.js";
import { stringOption, usageFinding } from "./work-command.js";

function refusal(detail: string, fix: string) {
  return fail("TN-USAGE-WORK", detail, fix);
}

function requestId(value: string): string | null {
  return /^(?:sha256:)?([a-f0-9]{64})$/u.exec(value)?.[1] ? `sha256:${value.replace(/^sha256:/u, "")}` : null;
}

function revision(value: string): string {
  return value.replace(/^(?:sha1|sha256):/u, "");
}

function keyLine(text: string): { type: string; blob: Buffer } | null {
  const [type, encoded] = text.trim().split(/\s+/u);
  if (!type || !encoded) return null;
  const blob = Buffer.from(encoded, "base64");
  return blob.length && blob.toString("base64") === encoded ? { type, blob } : null;
}

async function publicKey(filename: string): Promise<{ type: string; blob: Buffer } | null> {
  const companion = filename.endsWith(".pub") ? filename : `${filename}.pub`;
  const readLine = async (item: string): Promise<string | null> => {
    try {
      const handle = await open(item, "r");
      try {
        const chunks: Buffer[] = [];
        let total = 0;
        while (total < 65_536) {
          const bytes = Buffer.alloc(Math.min(1024, 65_536 - total));
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, total);
          if (!bytesRead) break;
          const part = bytes.subarray(0, bytesRead);
          const newline = part.indexOf(10);
          chunks.push(newline < 0 ? part : part.subarray(0, newline));
          total += bytesRead;
          if (newline >= 0) break;
        }
        return Buffer.concat(chunks).toString("utf8");
      } finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return "";
    }
  };
  const companionLine = await readLine(companion);
  if (companionLine !== null) return keyLine(companionLine);
  const ownLine = await readLine(filename);
  if (ownLine && !ownLine.startsWith("-----BEGIN")) return keyLine(ownLine);
  const child = spawnSync("ssh-keygen", ["-y", "-f", filename],
    { encoding: "utf8", windowsHide: true, timeout: 2_000, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SSH_ASKPASS_REQUIRE: "never" } });
  if (child.status === 0) return keyLine(child.stdout);
  return null;
}

function keyRefusal(actor: string, reason: string) {
  return refusal(`The key for owner ${actor} ${reason}. Accepted types: ${securityKeyTypes.join(" and ")}. Register it under owners.${actor}.keys in tenet.yaml.`,
    "Use an active registered security key for this owner.");
}

type SignOptions = { terminal?: boolean; timeoutMs?: number; command?: string; commandArgs?: string[]; signal?: AbortSignal };

export async function signPayload(payload: Buffer, key: string, options: SignOptions = {}): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "tenet-decision-sign-"));
  try {
    const filename = path.join(directory, "payload");
    await writeFile(filename, payload);
    const terminal = options.terminal === true;
    const child = spawn(options.command ?? "ssh-keygen", [...(options.commandArgs ?? []), "-Y", "sign", "-f", key, "-n", "tenet-decision", filename],
      { windowsHide: true, stdio: [terminal ? "inherit" : "ignore", "pipe", terminal ? "inherit" : "pipe"],
        env: terminal ? process.env : { ...process.env, SSH_ASKPASS_REQUIRE: "never" } });
    child.stdout?.resume();
    child.stderr?.resume();
    let timedOut = false, cancelled = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, options.timeoutMs ?? 120_000);
    const abort = () => { cancelled = true; child.kill(); };
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    try {
      const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
      });
      if (timedOut) throw refusal("OpenSSH signing timed out.", "Run tenet sign again in a terminal and touch your security key when it blinks.");
      if (cancelled || result.signal) throw refusal("OpenSSH signing was cancelled.", "Run tenet sign again when ready.");
      if (result.code !== 0) throw refusal("OpenSSH could not sign the decision payload.", "Pass --key <path> for a registered security key available to OpenSSH.");
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
    }
    return await readFile(`${filename}.sig`, "utf8");
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export function makeSignCommand(deps: { sign?: typeof signPayload; terminal?: boolean } = {}): CommandSpec {
  const sign = deps.sign ?? signPayload;
  return {
  ...commandHelp.sign,
  async run(context) {
    const [raw, ...extra] = context.args;
    if (!raw || extra.length) return { findings: [usageFinding("sign", "expected <request>")] };
    const id = requestId(raw);
    if (!id) return { findings: [refusal("The decision request ID is invalid.", "A request ID is sha256: and 64 hex digits: the file name under decisions/requests/ in refs/tenet/records.")] };
    const tip = await localRecordsTip(context.cwd);
    if (!tip) return { findings: [refusal("The decision request is not in local records.", "Fetch refs/tenet/records, then retry.")] };
    const requestPath = `decisions/requests/${id}.json`;
    const stored = (await catFileBatch(tip, [requestPath], { cwd: context.cwd, allowMissing: true })).get(requestPath);
    if (!stored) return { findings: [refusal("The decision request is not in local records.", "Fetch refs/tenet/records, then retry.")] };
    let request: DecisionRequest;
    try {
      request = JSON.parse(stored.toString("utf8")) as DecisionRequest;
      if (makeRequest(request).request_id !== id) throw new Error("request binding");
    } catch {
      return { findings: [refusal("The stored decision request is unreadable.", "Fetch the recorded request again; do not edit it.")] };
    }
    const actor = stringOption(context, "--actor") ?? (request.allowed_actors.length === 1 ? request.allowed_actors[0] : undefined);
    if (!actor || !request.allowed_actors.includes(actor)) return { findings: [refusal("The signing owner is not unique or is not allowed.", "Pass --actor <id> for an allowed owner.")] };
    const choice = stringOption(context, "--choice") ?? (request.choices.length === 1 ? request.choices[0]?.id : undefined);
    if (!choice || !request.choices.some((item) => item.id === choice)) return { findings: [refusal("The signing choice is not unique or is not offered.", "Pass --choice <id> for an offered choice.")] };
    const expiry = Date.parse(request.expires_at ?? "");
    if (!Number.isFinite(expiry) || context.now().getTime() >= expiry) return { findings: [refusal("The decision request has no valid future expiry.", "Ask for a fresh decision request.")] };
    const policy = await loadPolicy({ cwd: context.cwd, ref: revision(request.policy_revision) });
    const owner = policy.owners?.find((item) => item.id === actor);
    if (!owner) return { findings: [refusal("The signing owner is not in the target policy.", "Use an owner from the target policy.")] };
    const challengePath = keyChallengePaths(request, actor).issued;
    const rawChallenge = (await catFileBatch(tip, [challengePath], { cwd: context.cwd, allowMissing: true })).get(challengePath);
    let challenge: string | undefined;
    try {
      const value = JSON.parse(rawChallenge?.toString("utf8") ?? "") as { challenge?: unknown };
      if (typeof value.challenge === "string" && value.challenge) challenge = value.challenge;
    } catch { /* reported below */ }
    if (!challenge) return { findings: [refusal("No challenge was issued for this owner.", "Fetch the recorder's decision records, then retry.")] };
    const payload = personPresentPayload(request as unknown as Record<string, unknown>, choice, actor, challenge);
    const explicit = stringOption(context, "--key");
    const registered = owner.keys?.find((item) => {
      const parsed = keyLine(item.public_key);
      return parsed && securityKeyTypes.includes(parsed.type) &&
        keyRegistration(policy, actor, parsed.type, parsed.blob, context.now().getTime()) === "valid";
    })?.public_key ?? owner.keys?.[0]?.public_key;
    if (!explicit && !registered) return { findings: [keyRefusal(actor, "is not registered")] };
    let key = explicit ? path.resolve(context.cwd, explicit) : "";
    let directory: string | undefined;
    try {
      if (!explicit && registered) {
        directory = await mkdtemp(path.join(tmpdir(), "tenet-decision-key-"));
        key = path.join(directory, "key.pub");
        await writeFile(key, registered + "\n");
      }
      const parsed = await publicKey(key);
      if (!parsed) return { findings: [refusal(`The key type could not be learned for owner ${actor}.`,
        "Supply <key>.pub or a readable public key; do not rely on an interactive passphrase prompt.")] };
      if (!securityKeyTypes.includes(parsed.type)) return { findings: [keyRefusal(actor, "is not a supported security key")] };
      const state = keyRegistration(policy, actor, parsed.type, parsed.blob, context.now().getTime());
      if (state !== "valid") return { findings: [keyRefusal(actor, state === "revoked" ? "is revoked" :
        state === "future" ? "is not yet valid" : "is not registered")] };
      const terminal = deps.terminal ?? Boolean((context.stdin as { isTTY?: boolean }).isTTY && (context.stderr as { isTTY?: boolean }).isTTY);
      if (!terminal) return { findings: [refusal("No terminal is available for security-key signing.",
        "Run tenet sign in a terminal with the security key attached.")] };
      context.stderr.write("Touch your security key when it blinks.\n");
      const signature = await sign(payload, key, { terminal });
      const value = { payload: payload.toString("utf8"), signature, reply: `/tenet sign @${request.evaluation_id}` };
      return { value: context.json ? value : `${value.payload}\n${signature.trimEnd()}\n${value.reply}` };
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  },
  };
}

export const signCommand = makeSignCommand();
