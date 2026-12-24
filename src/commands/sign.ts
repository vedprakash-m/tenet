import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandHelp } from "../core/cli-help.js";
import type { CommandSpec } from "../core/commands.js";
import { catFileBatch } from "../core/git.js";
import { fail } from "../core/output.js";
import { loadPolicy } from "../policy/index.js";
import { personPresentPayload } from "../verify/attest.js";
import { makeRequest, type DecisionRequest } from "../verify/decisions.js";
import { keyChallengePaths } from "../verify/person-present.js";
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

async function sign(payload: Buffer, key: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "tenet-decision-sign-"));
  try {
    const filename = path.join(directory, "payload");
    await writeFile(filename, payload);
    const child = spawnSync("ssh-keygen", ["-Y", "sign", "-f", key, "-n", "tenet-decision", filename],
      { encoding: "utf8", windowsHide: true });
    if (child.status !== 0) throw refusal("OpenSSH could not sign the decision payload.", "Pass --key <path> for a registered security key available to OpenSSH.");
    return await readFile(`${filename}.sig`, "utf8");
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export const signCommand: CommandSpec = {
  ...commandHelp.sign,
  async run(context) {
    const [raw, ...extra] = context.args;
    if (!raw || extra.length) return { findings: [usageFinding("sign", "expected <request>")] };
    const id = requestId(raw);
    if (!id) return { findings: [refusal("The decision request ID is invalid.", "Use the request ID printed on the decision.")] };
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
    const registered = owner.keys?.find((item) => !item.revoked)?.public_key;
    if (!explicit && !registered) return { findings: [refusal("No security key was supplied or registered.", "Pass --key <path> for a registered security key.")] };
    let key = explicit ? path.resolve(context.cwd, explicit) : "";
    let directory: string | undefined;
    try {
      if (!explicit && registered) {
        directory = await mkdtemp(path.join(tmpdir(), "tenet-decision-key-"));
        key = path.join(directory, "key.pub");
        await writeFile(key, registered + "\n");
      }
      const signature = await sign(payload, key);
      const value = { payload: payload.toString("utf8"), signature, reply: `/tenet sign @${request.evaluation_id}` };
      return { value: context.json ? value : `${value.payload}\n${signature.trimEnd()}\n${value.reply}` };
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  },
};
