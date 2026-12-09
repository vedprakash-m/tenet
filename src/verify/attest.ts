import { KeyObject, type KeyLike } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { jcs, sha256 } from "../core/hash.js";
import {
  verifySignature,
  type ReceiptKey,
} from "../core/sign.js";
import type { RecordsStore } from "./records.js";

export type PersonPresentChoice = string | { id: string };
export type PersonPresentActor = string | { id: string };
export type PersonPresentSubject = string | Record<string, unknown>;
export type PersonPresentRecord = {
  domain: "tenet.decision.person-present.v1";
  repository: string;
  work: string;
  request_id: string;
  evaluation_id: string;
  subject: PersonPresentSubject;
  policy_revision: string;
  decision_kind: string;
  choice_id: string;
  actor_id: string;
  challenge: string;
  expires_at: string;
};
export type PersonPresence = "observed" | "unavailable" | "none";
export type PersonPresentResult = {
  valid: boolean;
  accepted: boolean;
  user_presence: PersonPresence;
  challenge_consumed: boolean;
  error_kind?: "challenge-reused" | "missing-user-presence";
};
export type PersonPresentChallengeResult = PersonPresentResult & {
  payload_digest?: string;
  signature?: string;
};
export type PersonPresentChallengeStore = Map<string, PersonPresentChallengeResult>;
export type PersonPresentInput = {
  request?: Record<string, unknown>;
  choice?: PersonPresentChoice;
  actor?: PersonPresentActor;
  challenge?: string;
  payload?: Uint8Array | string | PersonPresentRecord;
  signature: string | Uint8Array;
  key?: ReceiptKey | KeyLike;
  public_key?: ReceiptKey | KeyLike;
  now?: Date | string | number | (() => Date | string | number);
  expires_at?: string;
  repository?: string;
  actor_id?: string;
  signed_at?: string;
  user_presence?: PersonPresence;
  presence?: PersonPresence;
  challenge_store?: PersonPresentChallengeStore;
  challenge_state?: "fresh" | "consumed";
};

const defaultChallengeStore: PersonPresentChallengeStore = new Map();

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function required(request: Record<string, unknown>, key: string): string {
  const value = request[key];
  if (typeof value !== "string" || !value) throw new Error(`person-present request is missing ${key}`);
  return value;
}

function requiredSubject(request: Record<string, unknown>): PersonPresentSubject {
  const value = request.subject;
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length > 0) {
    return value as Record<string, unknown>;
  }
  throw new Error("person-present request is missing subject");
}

function identifier(value: string | { id: string }, key: string): string {
  const result = typeof value === "string" ? value : record(value).id;
  if (typeof result !== "string" || !result) throw new Error(`person-present ${key} is missing`);
  return result;
}

function keyLike(value: ReceiptKey | KeyLike | undefined, seen = new Set<object>()): KeyLike | undefined {
  if (typeof value === "string" || Buffer.isBuffer(value) || value instanceof KeyObject) return value;
  if (!value || typeof value !== "object" || seen.has(value)) return undefined;
  seen.add(value);
  const details = record(value);
  return keyLike(
    (details.public_key ?? details.publicKey ?? details.private_key ?? details.privateKey) as
      ReceiptKey | KeyLike | undefined,
    seen,
  );
}

export function personPresentPayload(
  request: Record<string, unknown>,
  choice: PersonPresentChoice,
  actor: PersonPresentActor,
  challenge: string,
): Buffer {
  if (typeof challenge !== "string" || !challenge) throw new Error("person-present challenge is missing");
  const value: PersonPresentRecord = {
    domain: "tenet.decision.person-present.v1",
    repository: required(request, "repository"),
    work: required(request, "work"),
    request_id: required(request, "request_id"),
    evaluation_id: required(request, "evaluation_id"),
    subject: requiredSubject(request),
    policy_revision: required(request, "policy_revision"),
    decision_kind: required(request, "decision_kind"),
    choice_id: identifier(choice, "choice"),
    actor_id: identifier(actor, "actor"),
    challenge,
    expires_at: required(request, "expires_at"),
  };
  if (!Number.isFinite(Date.parse(value.expires_at))) throw new Error("person-present expiry is invalid");
  return Buffer.from(jcs(value), "utf8");
}

function parsePayload(input: PersonPresentInput): { bytes: Buffer; value: PersonPresentRecord } {
  const bytes = input.payload instanceof Uint8Array
    ? Buffer.from(input.payload)
    : typeof input.payload === "string"
      ? Buffer.from(input.payload, "utf8")
      : input.request && input.choice !== undefined && input.actor !== undefined && input.challenge !== undefined
        ? personPresentPayload(input.request, input.choice, input.actor, input.challenge)
        : Buffer.from(jcs(input.payload ?? {}), "utf8");
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as PersonPresentRecord;
  if (Buffer.from(jcs(value), "utf8").compare(bytes) !== 0) throw new Error("person-present payload is not canonical");
  const fields = [
    "domain", "repository", "work", "request_id", "evaluation_id", "subject", "policy_revision",
    "decision_kind", "choice_id", "actor_id", "challenge", "expires_at",
  ] as const;
  if (Object.keys(value).some((key) => !fields.includes(key as typeof fields[number]))) {
    throw new Error("person-present payload has unexpected fields");
  }
  for (const field of fields.filter((field) => field !== "subject")) {
    if (typeof value[field] !== "string" || !value[field]) throw new Error(`person-present payload is missing ${field}`);
  }
  const subjectIsString = typeof value.subject === "string" && value.subject.length > 0;
  const subjectIsObject = value.subject !== null && typeof value.subject === "object" &&
    !Array.isArray(value.subject) && Object.keys(value.subject).length > 0;
  if (!subjectIsString && !subjectIsObject) throw new Error("person-present payload is missing subject");
  if (value.domain !== "tenet.decision.person-present.v1") throw new Error("person-present domain differs");
  if (!Number.isFinite(Date.parse(value.expires_at))) throw new Error("person-present expiry is invalid");
  return { bytes, value };
}

function clock(input: PersonPresentInput): number {
  const raw = typeof input.now === "function" ? input.now() : input.now;
  const value = raw === undefined ? Date.now() : raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  if (!Number.isFinite(value)) throw new Error("person-present clock is invalid");
  return value;
}

function signatureText(signature: string | Uint8Array): string {
  return typeof signature === "string" ? signature : Buffer.from(signature).toString("base64");
}

function presenceOf(input: PersonPresentInput): PersonPresence {
  const selectedKey = input.public_key ?? input.key;
  const supplied = input.user_presence ?? input.presence ?? record(selectedKey).user_presence ??
    record(selectedKey).presence;
  if (supplied === "observed" || supplied === "unavailable" || supplied === "none") return supplied;
  const key = record(selectedKey);
  const type = typeof key.type === "string" ? key.type
    : input.key instanceof KeyObject ? input.key.asymmetricKeyType : undefined;
  if (type === "sk-ssh-ed25519@openssh.com" || type === "sk") return "none";
  return "unavailable";
}

function keyAuthority(
  input: PersonPresentInput,
  value: PersonPresentRecord,
  signedAt: number,
  selectedKey: ReceiptKey | KeyLike | undefined,
): boolean {
  const key = record(selectedKey);
  if (input.actor_id !== undefined && input.actor_id !== value.actor_id) return false;
  if (typeof key.actor_id === "string" && key.actor_id !== value.actor_id) return false;
  if (input.repository && input.repository !== value.repository) return false;
  const allowed = key.allowed_actor_ids;
  if (Array.isArray(allowed) && !allowed.includes(value.actor_id)) return false;
  const revoked = key.revoked_at ?? key.revoked;
  if (revoked !== undefined) {
    if (typeof revoked !== "string" && typeof revoked !== "number") return false;
    const revokedAt = typeof revoked === "number" ? revoked : Date.parse(revoked);
    if (!Number.isFinite(revokedAt) || signedAt >= revokedAt) return false;
  }
  return true;
}

function expectedScope(input: PersonPresentInput, value: PersonPresentRecord): boolean {
  const expectedRequest = input.request ?? {};
  const fields = [
    ["repository", "repository"],
    ["work", "work"],
    ["request_id", "request_id"],
    ["evaluation_id", "evaluation_id"],
    ["subject", "subject"],
    ["policy_revision", "policy_revision"],
    ["decision_kind", "decision_kind"],
    ["expires_at", "expires_at"],
  ] as const;
  for (const [inputField, payloadField] of fields) {
    const expected = expectedRequest[inputField];
    if (expected !== undefined && (
      inputField === "subject"
        ? jcs(expected) !== jcs(value[payloadField])
        : expected !== value[payloadField]
    )) return false;
  }
  const choice = input.choice === undefined ? undefined : identifier(input.choice, "choice");
  if (choice !== undefined && choice !== value.choice_id) return false;
  const actor = input.actor === undefined ? undefined : identifier(input.actor, "actor");
  if (actor !== undefined && actor !== value.actor_id) return false;
  if (input.challenge !== undefined && input.challenge !== value.challenge) return false;
  if (input.expires_at !== undefined && input.expires_at !== value.expires_at) return false;
  if (input.repository !== undefined && input.repository !== value.repository) return false;
  if (input.actor_id !== undefined && input.actor_id !== value.actor_id) return false;
  return true;
}

export function verifyPersonPresent(input: PersonPresentInput): PersonPresentResult {
  let parsed: ReturnType<typeof parsePayload>;
  try {
    parsed = parsePayload(input);
  } catch {
    return { valid: false, accepted: false, user_presence: presenceOf(input), challenge_consumed: false };
  }
  const { bytes, value } = parsed;
  const now = clock(input);
  const signedAt = input.signed_at ? Date.parse(input.signed_at) : now;
  const key = input.public_key ?? input.key;
  const selected = record(key);
  const explicitKeyId = selected.key_id ?? selected.keyId;
  const rawVerificationKey = keyLike(key);
  const signatureKey = explicitKeyId || selected.verify || selected.algorithm === "sigstore" ||
    selected.algorithm === "oidc" || selected.backend === "sigstore" || selected.backend === "oidc"
    ? key
    : rawVerificationKey
      ? {
        public_key: rawVerificationKey,
        key_id: "person-present",
      }
      : undefined;
  const validSignature = Boolean(key) && expectedScope(input, value) &&
    Number.isFinite(signedAt) && keyAuthority(input, value, signedAt, key) &&
    now < Date.parse(value.expires_at) &&
    verifySignature(bytes, input.signature, {
      algorithm: selected.algorithm === "sigstore" || selected.algorithm === "oidc"
        ? selected.algorithm
        : selected.backend === "sigstore" || selected.backend === "oidc"
          ? selected.backend
          : "ed25519",
      key_id: typeof selected.key_id === "string"
        ? selected.key_id
        : typeof selected.keyId === "string"
          ? selected.keyId
        : "person-present",
    }, signatureKey);
  const presence = presenceOf(input);
  const digest = sha256(bytes);
  const signature = signatureText(input.signature);
  const scope = `${value.repository}/${value.request_id}/${value.actor_id}/${value.challenge}`;
  const resultBase: PersonPresentChallengeResult = {
    valid: validSignature,
    accepted: validSignature && presence === "observed",
    user_presence: presence,
    challenge_consumed: false,
    payload_digest: digest,
    signature,
  };
  if (!validSignature) return stripChallengeData(resultBase);
  const challengeStore = input.challenge_store ?? defaultChallengeStore;
  const previous = challengeStore.get(scope);
  if (input.challenge_state === "consumed" || previous) {
    if (previous?.payload_digest === digest && previous.signature === signature) {
      return stripChallengeData(previous);
    }
    return {
      valid: false,
      accepted: false,
      user_presence: presence,
      challenge_consumed: false,
      error_kind: "challenge-reused",
    };
  }
  if (presence !== "observed") {
    return {
      valid: true,
      accepted: false,
      user_presence: presence,
      challenge_consumed: false,
      error_kind: "missing-user-presence",
    };
  }
  resultBase.challenge_consumed = true;
  challengeStore.set(scope, resultBase);
  return stripChallengeData(resultBase);
}

function stripChallengeData(value: PersonPresentChallengeResult): PersonPresentResult {
  return {
    valid: value.valid,
    accepted: value.accepted,
    user_presence: value.user_presence,
    challenge_consumed: value.challenge_consumed,
    ...(value.error_kind ? { error_kind: value.error_kind } : {}),
  };
}

export type CandidateRecord = {
  schema_version: 1;
  repository: string;
  candidate_id: string;
  candidate_revision: string;
  target_revision: string;
  member_work: string[];
  status: "verified" | "failed" | "stale";
};
export type CandidateInput = {
  repository: string;
  candidate_id: string;
  candidate_revision: string;
  target_revision: string;
  member_work: string[];
  status?: CandidateRecord["status"];
  verification?: "verified" | "failed";
  current_candidate_revision?: string;
  superseded_by?: string;
  required_observations?: unknown[];
  observations?: unknown[];
};

function candidateStatus(input: CandidateInput): CandidateRecord["status"] {
  if (input.status === "stale" || input.superseded_by ||
    input.current_candidate_revision && input.current_candidate_revision !== input.candidate_revision) return "stale";
  if (input.status) return input.status;
  if (Array.isArray(input.required_observations)) {
    const observations = new Set((input.observations ?? []).map((value) => jcs(value)));
    if (input.required_observations.some((value) => !observations.has(jcs(value)))) return "failed";
  }
  return input.verification === "failed" ? "failed" : "verified";
}

export function validCandidateId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[A-Za-z0-9_.-]+$/.test(value) &&
    value !== "." &&
    value !== "..";
}

function candidateRecord(input: CandidateInput): CandidateRecord {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(input.repository)) {
    throw new Error("invalid candidate repository");
  }
  if (!validCandidateId(input.candidate_id)) {
    throw new Error("invalid candidate ID");
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.candidate_revision)) throw new Error("invalid candidate revision");
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.target_revision)) throw new Error("invalid target revision");
  if (!Array.isArray(input.member_work) || input.member_work.length === 0 ||
    input.member_work.some((work) => typeof work !== "string" || !work)) {
    throw new Error("invalid candidate work list");
  }
  return {
    schema_version: 1,
    repository: input.repository,
    candidate_id: input.candidate_id,
    candidate_revision: input.candidate_revision,
    target_revision: input.target_revision,
    member_work: [...new Set(input.member_work)].sort(),
    status: candidateStatus(input),
  };
}

export function candidateRecordPath(candidate: Pick<CandidateRecord, "candidate_id" | "candidate_revision">): string {
  if (!validCandidateId(candidate.candidate_id)) {
    throw new Error("invalid candidate ID");
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(candidate.candidate_revision)) throw new Error("invalid candidate revision");
  return `candidates/${candidate.candidate_id}/${candidate.candidate_revision}.json`;
}

export async function recordCandidate(
  store: RecordsStore,
  input: CandidateInput,
  wait?: () => Promise<unknown>,
): Promise<boolean>;
export async function recordCandidate(
  input: CandidateInput & { store: RecordsStore },
  wait?: () => Promise<unknown>,
): Promise<boolean>;
export async function recordCandidate(
  storeOrInput: RecordsStore | (CandidateInput & { store: RecordsStore }),
  inputOrWait?: CandidateInput | (() => Promise<unknown>),
  suppliedWait?: () => Promise<unknown>,
): Promise<boolean> {
  const store = "store" in storeOrInput ? storeOrInput.store : storeOrInput;
  const input = "store" in storeOrInput ? storeOrInput : inputOrWait as CandidateInput;
  const wait = typeof inputOrWait === "function" ? inputOrWait : suppliedWait ??
    (() => delay(500 + Math.floor(Math.random() * 2501)));
  const value = candidateRecord(input);
  const path = candidateRecordPath(value);
  const content = `${jcs(value)}\n`;
  for (let retry = 0; retry <= 8; retry += 1) {
    const snapshot = await store.read([path]);
    const existing = snapshot.files[path];
    if (existing !== undefined) {
      if (existing === content) return true;
      throw new Error("candidate record key already holds different content");
    }
    if (await store.write(snapshot, { [path]: content }, `tenet: candidate ${value.candidate_id} ${value.candidate_revision}`)) {
      return true;
    }
    if (retry < 8) await wait();
  }
  return false;
}
