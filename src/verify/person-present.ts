/**
 * A person-present decision is an OpenSSH signature (`ssh-keygen -Y sign`, namespace `tenet-decision`) by a security key
 * (`sk-` type) that the target policy registers for an owner (tech spec CI §6, kernel §3). Everything that cannot be read
 * is refused. The request, the policy, the challenge and the time of receipt come from the verifier, never the submitter.
 */
import { createHash, createPublicKey, randomBytes, verify, type JsonWebKey } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { jcs, sha256 } from "../core/hash.js";
import { personPresentPayload } from "./attest.js";
import { makeRequest, type DecisionRequest } from "./decisions.js";
import type { RecordsStore } from "./records.js";

export { assureHoldout } from "../policy/modes.js";

const namespace = "tenet-decision";
const types = ["sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com"];
export const securityKeyTypes: readonly string[] = types;
/** A security-key signature is a few hundred characters; anything far longer is not read at all. */
const signatureLimit = 8192;

/** A UTC instant, or NaN. Date.parse rolls 30 February over to March; such a date is malformed, not later. */
function instant(value: unknown): number {
  const match = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?Z$/u.exec(value) : null;
  if (!match) return Number.NaN;
  const time = Date.parse(match[0]);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(match[1] as string) ? time : Number.NaN;
}

/** A key's `added` or `revoked`: the tenet.yaml schema writes a day, which starts at midnight UTC. */
const keyDate = (value: unknown): number =>
  instant(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T00:00:00Z` : value);

export type KeyRefusal =
  | "unreadable" | "request" | "actor" | "key" | "revoked" | "signature" | "presence" | "expired" | "self"
  | "challenge" | "replay";

export type KeyOwner = {
  id: string;
  keys?: ReadonlyArray<{ public_key: string; added: string; revoked?: string | undefined }> | undefined;
  forge_accounts?: readonly string[] | undefined;
};

export type KeyDecisionInput = {
  request: DecisionRequest;
  choice_id: string;
  actor_id: string;
  challenge: string;
  signature: string;
  /** The target line's policy, so a change cannot register its own key. */
  policy: { owners?: readonly KeyOwner[] | undefined; bots?: readonly { forge_accounts?: readonly string[] }[] | undefined };
  repository: string;
  /** When the verifier received the signature. A signature carries no time of its own. */
  received_at: string;
  /** The pull request's author, or null when there is no pull request. */
  pr_author: string | null;
  committers?: readonly string[] | null | undefined;
  bots?: readonly string[] | null | undefined;
  level?: string | undefined;
};

export type KeyDecisionResult =
  | { accepted: true; payload: string; payload_digest: string; public_key: string; application: string; counter: number }
  | { accepted: false; reason: KeyRefusal };

const refuse = (reason: KeyRefusal): KeyDecisionResult => ({ accepted: false, reason });

export function verifyStoredKeyDecision(input: {
  decision: { actor?: unknown; request_id?: unknown; evaluation_id?: unknown; sig?: unknown; proof?: unknown; subject?: unknown; kind?: unknown; target?: unknown; name?: unknown };
  request: DecisionRequest; policy: KeyDecisionInput["policy"]; repository: string; received_at: string;
  pr_author: string | null; challenge: string; committers?: readonly string[] | null | undefined; bots?: readonly string[] | null | undefined; level?: string | undefined;
}): KeyDecisionResult {
  try {
    const proof = input.decision.proof as { strength?: unknown; "x-person-present"?: unknown } | undefined;
    const stored = proof?.["x-person-present"] as { payload?: unknown; signature?: unknown; challenge?: unknown; received_at?: unknown; choice_id?: unknown } | undefined;
    if (proof?.strength !== "person-present" || !stored || typeof stored.payload !== "string" || typeof stored.signature !== "string" ||
        typeof stored.choice_id !== "string" || stored.challenge !== input.challenge || stored.received_at !== input.received_at ||
        typeof input.decision.actor !== "string" || !input.decision.actor ||
        input.decision.request_id !== input.request.request_id || input.decision.evaluation_id !== input.request.evaluation_id ||
        input.decision.target !== input.request.target || jcs(input.decision.subject) !== jcs(input.request.subject) ||
        // A recorded vision approval carries no name; the request it is bound to already says what it approves.
        input.request.decision_name && input.decision.name !== input.request.decision_name &&
          !(input.request.decision_name === "amend-vision" && input.decision.name === undefined) ||
        input.decision.sig !== undefined && input.decision.sig !== stored.signature) return refuse("unreadable");
    const result = verifyKeyDecision({ request: input.request, choice_id: stored.choice_id, actor_id: String(input.decision.actor),
      challenge: input.challenge, signature: stored.signature, policy: input.policy, repository: input.repository,
      received_at: input.received_at, pr_author: input.pr_author, committers: input.committers, bots: input.bots, level: input.level });
    return result.accepted && result.payload === stored.payload ? result : refuse("signature");
  } catch { return refuse("unreadable"); }
}

export function storedDecisionValid(entries: Iterable<readonly [string, unknown]>, decision: Record<string, unknown>,
  context: { repository: string; level?: string | undefined; received_at?: string | undefined; committers?: readonly string[] | null | undefined; bots?: readonly string[] | null | undefined }): boolean {
  const proof = decision.proof as { strength?: unknown; "x-person-present"?: unknown } | undefined;
  if (proof?.strength !== "person-present") return true;
  if (!proof["x-person-present"]) return context.level !== "assure";
  const parsed = new Map<string, Record<string, unknown>>();
  for (const [name, value] of entries) {
    try {
      const item = typeof value === "string" ? JSON.parse(value) : value;
      if (item && typeof item === "object" && !Array.isArray(item)) parsed.set(name, item as Record<string, unknown>);
    } catch { /* unreadable evidence never grants permission */ }
  }
  const id = typeof decision.request_id === "string" ? decision.request_id : "";
  const request = parsed.get(`decisions/requests/${id}.json`) as unknown as DecisionRequest | undefined;
  try { if (!request || makeRequest(request).request_id !== id) return false; } catch { return false; }
  const presentation = [...parsed].filter(([name, value]) => name.startsWith("decisions/presentations/") &&
    value.request_id === id && value.repository === context.repository && value.evaluation_id === request.evaluation_id)
    .map(([, value]) => value).sort((a, b) => String(b.presented_at).localeCompare(String(a.presented_at)))[0] as
      { proof?: { owners?: KeyOwner[]; pr_author?: string; committers?: string[]; bots?: string[]; level?: string } } | undefined;
  const actor = typeof decision.actor === "string" ? decision.actor : "";
  if (!actor) return false;
  const challengePath = keyChallengePaths(request, actor).issued;
  const challenge = parsed.get(challengePath)?.challenge;
  if (!presentation?.proof?.owners || typeof challenge !== "string") return false;
  const stored = proof["x-person-present"] as { received_at?: unknown } | undefined;
  if (!stored || typeof stored !== "object") return false;
  const signature = typeof decision.sig === "string" ? decision.sig : (stored as { signature?: unknown }).signature;
  const observed = [...parsed].filter(([name, value]) => name.startsWith("observations/") &&
    (value.data as { request_id?: unknown } | undefined)?.request_id === id)
    .map(([, value]) => value.data as { candidate?: Record<string, unknown>; decision?: Record<string, unknown>; observation?: Record<string, unknown> })
    .find((data) => {
      const candidate = data.candidate ?? data.decision;
      const candidateProof = candidate?.proof as { "x-person-present"?: { signature?: unknown } } | undefined;
      return candidate?.request_id === id && candidate.actor === actor && candidate.evaluation_id === decision.evaluation_id &&
        (candidate.sig ?? candidateProof?.["x-person-present"]?.signature) === signature;
    });
  if (!observed) return false;
  const received = context.received_at ?? (typeof observed.observation?.created_at === "string" ? observed.observation.created_at : "");
  const facts = observed.observation;
  const committers = context.committers ?? (Array.isArray(facts?.committers) ? facts.committers as string[] : presentation.proof.committers);
  const bots = context.bots ?? (Array.isArray(facts?.bots) ? facts.bots as string[] : presentation.proof.bots);
  const level = context.level ?? presentation.proof.level;
  return verifyStoredKeyDecision({ decision, request, policy: { owners: presentation.proof.owners },
    repository: context.repository, received_at: received, pr_author: presentation.proof.pr_author ?? null, challenge,
    committers, bots, level }).accepted;
}

export function visionRatified(inputs: readonly Parameters<typeof verifyStoredKeyDecision>[0][], digest: string): boolean {
  const dates = new Set<string>(), requests = new Set<string>();
  for (const input of inputs) {
    const subject = input.decision.subject as { digest?: unknown } | undefined;
    if (input.request.decision_name !== "amend-vision" || input.decision.kind !== "approve" || subject?.digest !== digest ||
        input.request.subject.digest !== digest || !verifyStoredKeyDecision({ ...input, level: "assure" }).accepted) continue;
    const day = input.received_at.slice(0, 10);
    if (requests.has(input.request.request_id)) continue;
    requests.add(input.request.request_id);
    dates.add(day);
  }
  return dates.size >= 2;
}

class Reader {
  private at = 0;
  constructor(private readonly bytes: Buffer) {}
  take(length: number): Buffer {
    if (length > this.bytes.length - this.at) throw new Error("short");
    const from = this.at;
    this.at += length;
    return this.bytes.subarray(from, this.at);
  }
  u32(): number { return this.take(4).readUInt32BE(); }
  string(): Buffer { return this.take(this.u32()); }
  text(): string { return this.string().toString("latin1"); }
  end(): void { if (this.at !== this.bytes.length) throw new Error("trailing bytes"); }
}

const sshString = (value: Buffer | string): Buffer => {
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

function base64(text: string): Buffer {
  const bytes = Buffer.from(text, "base64");
  if (!bytes.length || bytes.toString("base64") !== text) throw new Error("not base64");
  return bytes;
}

/** The parts of an armoured `SSHSIG` block. */
function readSignature(armoured: string) {
  if (typeof armoured !== "string" || armoured.length > signatureLimit) throw new Error("not an SSH signature");
  const found = /^-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END SSH SIGNATURE-----(?:\r?\n)?$/u
    .exec(armoured);
  if (!found) throw new Error("not an SSH signature");
  const outer = new Reader(base64(found[1]!.replace(/[\r\n]/gu, "")));
  if (outer.take(6).toString("latin1") !== "SSHSIG" || outer.u32() !== 1) throw new Error("not SSHSIG version 1");
  const publicKey = outer.string();
  const space = outer.text();
  const reserved = outer.string();
  const hash = outer.text();
  const signature = outer.string();
  outer.end();
  if (hash !== "sha256" && hash !== "sha512") throw new Error("unknown hash");
  return { publicKey, space, reserved, hash, signature };
}

/** The key object and application of a security-key public key blob, or null for any other kind of key. */
function readKey(blob: Buffer) {
  const reader = new Reader(blob);
  const type = reader.text();
  if (!types.includes(type)) return null;
  let jwk: JsonWebKey;
  if (type === types[0]) {
    const point = reader.string();
    if (point.length !== 32) throw new Error("bad key");
    jwk = { kty: "OKP", crv: "Ed25519", x: point.toString("base64url") };
  } else {
    const curve = reader.text();
    const point = reader.string();
    if (curve !== "nistp256" || point.length !== 65 || point[0] !== 4) throw new Error("bad key");
    jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  }
  const application = reader.string().toString("utf8");
  reader.end();
  // The relying party. OpenSSH requires this prefix, and the authenticator signs a digest of the whole string.
  if (!application.startsWith("ssh:")) throw new Error("bad application");
  return { type, application, key: createPublicKey({ key: jwk, format: "jwk" }) };
}

function integer(value: Buffer): Buffer {
  // A leading zero is only there to keep the next byte's top bit from reading as a sign.
  if (value[0] === 0 && !((value[1] ?? 0) & 0x80)) throw new Error("bad integer");
  const trimmed = value[0] === 0 ? value.subarray(1) : value;
  if (!value.length || value[0]! & 0x80 || trimmed.length > 32) throw new Error("bad integer");
  return Buffer.concat([Buffer.alloc(32 - trimmed.length), trimmed]);
}

type Checked = { presence: boolean; valid: boolean; counter: number };

/** Verify what the authenticator signed: application digest, flags, counter and the digest of the SSHSIG data. */
function checkAuthenticator(parsed: ReturnType<typeof readSignature>, key: NonNullable<ReturnType<typeof readKey>>,
  message: Buffer): Checked {
  const reader = new Reader(parsed.signature);
  if (reader.text() !== key.type) throw new Error("signature type differs from the key");
  const raw = reader.string();
  const flags = reader.take(1)[0]!;
  const counter = reader.u32();
  reader.end();
  const signed = Buffer.concat([Buffer.from("SSHSIG"), sshString(parsed.space), sshString(parsed.reserved),
    sshString(parsed.hash), sshString(createHash(parsed.hash).update(message).digest())]);
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  const data = Buffer.concat([createHash("sha256").update(key.application).digest(), Buffer.from([flags]), count,
    createHash("sha256").update(signed).digest()]);
  let valid: boolean;
  if (key.type === types[0]) valid = raw.length === 64 && verify(null, data, key.key, raw);
  else {
    const pair = new Reader(raw);
    const flat = Buffer.concat([integer(pair.string()), integer(pair.string())]);
    pair.end();
    valid = verify("sha256", data, { key: key.key, dsaEncoding: "ieee-p1363" }, flat);
  }
  return { presence: (flags & 0x01) === 0x01, valid, counter };
}

/**
 * The registered entries for this exact key. A line counts for the key only when it names the key's own type; a revoked
 * or unreadable revocation counts against it however the line is labelled.
 */
function registration(policy: KeyDecisionInput["policy"], actor: string, type: string, blob: Buffer,
  at: number): KeyRefusal | null {
  const state = keyRegistration(policy, actor, type, blob, at);
  return state === "valid" ? null : state === "revoked" ? "revoked" : "key";
}

export function keyRegistration(policy: KeyDecisionInput["policy"], actor: string, type: string, blob: Buffer,
  at: number): "valid" | "unregistered" | "revoked" | "future" {
  const all = (policy.owners ?? []).flatMap((owner) => (owner.keys ?? []).flatMap((entry) => {
    const [label, encoded] = entry.public_key.trim().split(/\s+/u);
    return encoded === blob.toString("base64") ? [{ owner: owner.id, label, entry }] : [];
  }));
  const own = all.filter(({ owner, label }) => owner === actor && label === type);
  if (!own.length) return "unregistered";
  if (all.some(({ entry }) => entry.revoked !== undefined && !(at < keyDate(entry.revoked)))) return "revoked";
  return own.every(({ entry }) => at >= keyDate(entry.added)) ? "valid" : "future";
}

export function verifyKeyDecision(input: KeyDecisionInput): KeyDecisionResult {
  try {
    const { request, actor_id: actor, choice_id: choice, challenge } = input;
    const at = instant(input.received_at);
    // A request without an expiry cannot carry a person-present answer.
    const expires = instant(request.expires_at);
    const author = input.pr_author;
    if (!Number.isFinite(at) || !Number.isFinite(expires) || author !== null && (typeof author !== "string" || !author)) {
      return refuse("unreadable");
    }
    if (makeRequest(request).request_id !== request.request_id || request.repository !== input.repository ||
        !challenge || !request.choices.some(({ id }) => id === choice)) return refuse("request");
    const owners = (input.policy.owners ?? []).filter(({ id }) => id === actor);
    const owner = owners[0];
    if (!owner || owners.length !== 1 || !request.allowed_actors.includes(actor)) return refuse("actor");
    if (request.decision_kind === "approve" || request.decision_kind === "waive") {
      const accounts = owner.forge_accounts ?? [];
      const bots = input.bots ?? input.policy.bots?.flatMap((bot) => bot.forge_accounts ?? []) ?? [];
      if (input.committers === null || input.bots === null ||
          input.level === "assure" && (input.committers === undefined || input.bots === undefined)) return refuse("unreadable");
      const excluded = [author, ...(input.committers ?? []), ...bots].filter((value): value is string => typeof value === "string");
      if (accounts.some((account) => excluded.some((item) => item.toLowerCase() === account.toLowerCase()))) return refuse("self");
    }

    const parsed = readSignature(input.signature);
    if (parsed.space !== namespace || parsed.reserved.length) return refuse("signature");
    const key = readKey(parsed.publicKey);
    if (!key) return refuse("key");
    const registered = registration(input.policy, actor, key.type, parsed.publicKey, at);
    if (registered) return refuse(registered);
    const payload = personPresentPayload(request as unknown as Record<string, unknown>, choice, actor, challenge);
    const checked = checkAuthenticator(parsed, key, payload);
    if (!checked.valid) return refuse("signature");
    if (!checked.presence) return refuse("presence");
    if (at >= expires) return refuse("expired");
    return {
      accepted: true, payload: payload.toString("utf8"), payload_digest: `sha256:${sha256(payload)}`,
      public_key: parsed.publicKey.toString("base64"), application: key.application, counter: checked.counter,
    };
  } catch {
    return refuse("unreadable");
  }
}

type ChallengeStore = Pick<RecordsStore, "read" | "write">;

/** One record per request and actor: what was issued, and what used it. */
export function keyChallengePaths(request: DecisionRequest, actor: string) {
  const id = /^sha256:([a-f0-9]{64})$/u.exec(request.request_id)?.[1];
  if (!id) throw new Error("invalid decision request ID");
  const base = `decisions/challenges/${id}/${sha256(actor).replace(/^sha256:/u, "")}`;
  return { issued: `${base}.json`, used: `${base}.used.json` };
}

/** Write `bytes` only if the path is empty, then return what the path holds; null when nothing could be kept. */
async function keepOnce(store: ChallengeStore, path: string, bytes: string, wait: () => Promise<unknown>) {
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.read([path]);
    const existing = snapshot.files[path];
    if (existing !== undefined) return existing;
    if (await store.write(snapshot, { [path]: bytes }, "tenet: decision challenge")) return bytes;
    if (retry < 8) await wait();
  }
  return null;
}

const pause = () => delay(500 + Math.floor(Math.random() * 2501));

export function newKeyChallenge(): string {
  return `${jcs({ challenge: randomBytes(32).toString("base64url") })}\n`;
}

function readChallenge(bytes: string | null | undefined): string | null {
  try {
    const value = JSON.parse(bytes ?? "") as { challenge?: unknown };
    return typeof value.challenge === "string" && value.challenge ? value.challenge : null;
  } catch {
    return null;
  }
}

/** The fresh random challenge for one request and actor. Asking again returns the one already issued. */
export async function issueKeyChallenge(store: ChallengeStore, request: DecisionRequest, actor: string,
  wait: () => Promise<unknown> = pause): Promise<string | null> {
  const { issued } = keyChallengePaths(request, actor);
  const fresh = newKeyChallenge();
  return readChallenge(await keepOnce(store, issued, fresh, wait));
}

/**
 * Verify against the stored challenge and use it up. The same signature again returns the same answer; any other use of
 * a used challenge is refused. A challenge passed in by the caller is ignored.
 */
export async function acceptKeyDecision(store: ChallengeStore, input: Omit<KeyDecisionInput, "challenge"> & { challenge?: string },
  wait: () => Promise<unknown> = pause): Promise<KeyDecisionResult> {
  try {
    const { issued, used } = keyChallengePaths(input.request, input.actor_id);
    const challenge = readChallenge((await store.read([issued])).files[issued]);
    if (!challenge) return refuse("challenge");
    const result = verifyKeyDecision({ ...input, challenge });
    if (!result.accepted) return result;
    const mine = `${jcs({ payload_digest: result.payload_digest, signature: input.signature })}\n`;
    const held = await keepOnce(store, used, mine, wait);
    if (held === null) return refuse("unreadable");
    return held === mine ? result : refuse("replay");
  } catch {
    return refuse("unreadable");
  }
}

/**
 * Whether a stored decision's bare `proof.strength` may count where a person-present decision is needed. Below `assure`
 * this is the rule as before. At `assure` a word in a record is not proof, and no record carries a signature yet.
 */
export function countsWithoutSignature(strength: string, level: string | undefined): boolean {
  return level !== "assure" && (strength === "person-present" || strength === "forge-verified");
}

/**
 * For a reader that needs only `forge-verified`: at `assure` a bare "person-present" is a claim nobody checked, so it
 * counts for nothing. `forge-verified` counts at every level.
 */
export function attributedStrength(strength: unknown, level: string | undefined): boolean {
  return strength === "forge-verified" || strength === "person-present" && level !== "assure";
}
