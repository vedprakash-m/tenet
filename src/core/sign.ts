import {
  createPrivateKey,
  createPublicKey,
  KeyObject,
  sign,
  verify,
  type KeyLike,
} from "node:crypto";
import { jcs, sha256 } from "./hash.js";

export type SigningAlgorithm = "sigstore" | "ed25519" | "oidc";
export type SigningCapabilities = {
  visibility: "public" | "private";
  sigstore_ok: boolean;
  ed25519_key: boolean;
  oidc_ok: boolean;
};
export type ReceiptEnvelope = {
  algorithm: SigningAlgorithm;
  key_id: string;
  signature: string;
  store_path: string;
};
export type SignedReceipt<T extends Record<string, unknown> = Record<string, unknown>> = {
  receipt: T;
  envelope: ReceiptEnvelope;
};
export type ReceiptKey = {
  algorithm?: SigningAlgorithm;
  backend?: SigningAlgorithm;
  key_id?: string;
  keyId?: string;
  private_key?: KeyLike | string | Buffer;
  privateKey?: KeyLike | string | Buffer;
  public_key?: KeyLike | string | Buffer;
  publicKey?: KeyLike | string | Buffer;
  sign?: (payload: Uint8Array, envelope: Omit<ReceiptEnvelope, "signature">) => string | Uint8Array;
  verify?: (payload: Uint8Array, signature: Uint8Array, envelope: ReceiptEnvelope) => boolean;
};
export type ReceiptVerification = {
  valid: boolean;
  evidence_state: "signed" | "unsigned";
  backend: SigningAlgorithm;
  store_path: string;
};

const algorithms = new Set<SigningAlgorithm>(["sigstore", "ed25519", "oidc"]);
const evidencePrefix = "refs/tenet/evidence/";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function algorithmOf(key: ReceiptKey | KeyLike | undefined): SigningAlgorithm {
  const details = object(key);
  const value = details.algorithm ?? details.backend;
  if (value !== undefined && (typeof value !== "string" || !algorithms.has(value as SigningAlgorithm))) {
    throw new Error(`Unsupported signing backend: ${String(value)}`);
  }
  if (typeof value === "string") return value as SigningAlgorithm;
  return "ed25519";
}

function rawPrivate(key: ReceiptKey | KeyLike): KeyLike | string | Buffer | undefined {
  const details = object(key);
  const value = details.private_key ?? details.privateKey ?? (typeof details.algorithm === "string" ||
    typeof details.backend === "string" || "sign" in details || "key_id" in details || "keyId" in details
    ? undefined
    : key);
  return value as KeyLike | string | Buffer | undefined;
}

function rawPublic(key: ReceiptKey | KeyLike): KeyLike | string | Buffer | undefined {
  const details = object(key);
  return (details.public_key ?? details.publicKey ?? rawPrivate(key)) as KeyLike | string | Buffer | undefined;
}

function keyIdOf(key: ReceiptKey | KeyLike, publicKey?: KeyObject): string {
  const details = object(key);
  const explicit = details.key_id ?? details.keyId;
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  if (!publicKey) throw new Error("Signing key ID is unavailable.");
  return "sha256:" + sha256(publicKey.export({ format: "der", type: "spki" }));
}

function publicObject(key: ReceiptKey | KeyLike): KeyObject | undefined {
  const raw = rawPublic(key);
  if (raw === undefined) return undefined;
  if (raw instanceof KeyObject) return raw.type === "public" ? raw : createPublicKey(raw);
  try {
    return createPublicKey(raw);
  } catch {
    const privateKey = typeof raw === "string" || Buffer.isBuffer(raw)
      ? createPrivateKey(raw)
      : createPrivateKey(raw);
    return createPublicKey(privateKey);
  }
}

function pathSegment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_.:-]+$/.test(value) || value === "." || value === "..") {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

export function receiptStorePath(receipt: Record<string, unknown>): string {
  const subject = object(receipt.subject);
  const tested = object(receipt.tested);
  const explicitSubject = receipt.subject_digest ?? subject.digest ?? tested.commit ?? receipt.subject;
  const rawSubject = typeof explicitSubject === "string" && explicitSubject
    ? explicitSubject
    : sha256(jcs(receipt));
  const subjectDigest = pathSegment(rawSubject, "receipt subject digest");
  const rawId = receipt.id ?? receipt.receipt_id ?? receipt.evaluation_id ?? receipt.candidate_id;
  const id = pathSegment(typeof rawId === "string" && rawId ? rawId : sha256(jcs(receipt)).slice(0, 16), "receipt ID");
  return `${evidencePrefix}${subjectDigest}/${id}.json`;
}

export function selectSigningBackend(input: SigningCapabilities): SigningAlgorithm | null {
  if (input.visibility === "public" && input.sigstore_ok) return "sigstore";
  if (input.ed25519_key) return "ed25519";
  if (input.oidc_ok) return "oidc";
  return null;
}

function envelopeBase(receipt: Record<string, unknown>, key: ReceiptKey | KeyLike): Omit<ReceiptEnvelope, "signature"> {
  const algorithm = algorithmOf(key);
  const publicKey = publicObject(key);
  return {
    algorithm,
    key_id: keyIdOf(key, publicKey),
    store_path: receiptStorePath(receipt),
  };
}

export function signReceipt<T extends Record<string, unknown>>(
  receipt: T,
  key: ReceiptKey | KeyLike,
): SignedReceipt<T> {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) throw new TypeError("receipt must be an object");
  if (key === undefined || key === null) {
    throw new Error("Signing key is unavailable.");
  }
  const payload = Buffer.from(jcs(receipt), "utf8");
  const envelope = envelopeBase(receipt, key);
  let signature: string;
  const adapter = object(key);
  const signer = adapter.sign as ReceiptKey["sign"] | undefined;
  if (signer) {
    const value = signer(payload, envelope);
    signature = typeof value === "string" ? value : Buffer.from(value).toString("base64");
  } else {
    const privateKey = rawPrivate(key);
    if (envelope.algorithm !== "ed25519" || privateKey === undefined) {
      throw Object.assign(new Error("Signing key does not support the selected backend."), {
        code: "ERR_SIGNING_KEY",
      });
    }
    const parsed = typeof privateKey === "string" || Buffer.isBuffer(privateKey)
      ? createPrivateKey(privateKey)
      : privateKey;
    signature = sign(null, payload, parsed).toString("base64");
  }
  return { receipt, envelope: { ...envelope, signature } };
}

function decodeSignature(value: unknown): Buffer | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const bytes = Buffer.from(value, "base64");
    return bytes.length > 0 && bytes.toString("base64") === value ? bytes : null;
  } catch {
    return null;
  }
}

export function verifySignature(
  payload: Uint8Array,
  signature: string | Uint8Array,
  envelope: Pick<ReceiptEnvelope, "algorithm" | "key_id"> & { store_path?: string },
  key: ReceiptKey | KeyLike | undefined,
): boolean {
  if (!key) return false;
  try {
    const bytes = Buffer.from(payload);
    const decoded = typeof signature === "string" ? decodeSignature(signature) : Buffer.from(signature);
    if (!decoded) return false;
    const adapter = object(key);
    const verifier = adapter.verify as ReceiptKey["verify"] | undefined;
    if (verifier) {
      if (!algorithms.has(envelope.algorithm)) return false;
      const configuredAlgorithm = adapter.algorithm ?? adapter.backend;
      if (typeof configuredAlgorithm === "string" && configuredAlgorithm !== envelope.algorithm) return false;
      const configuredKeyId = adapter.key_id ?? adapter.keyId;
      if (typeof configuredKeyId === "string" && configuredKeyId !== envelope.key_id) return false;
      return verifier(bytes, decoded, {
        ...envelope,
        signature: typeof signature === "string" ? signature : Buffer.from(signature).toString("base64"),
        store_path: envelope.store_path ?? "",
      });
    }
    if (envelope.algorithm !== "ed25519") return false;
    const publicKey = publicObject(key);
    if (!publicKey) return false;
    const details = object(key);
    const explicitKeyId = details.key_id ?? details.keyId;
    const expectedKeyId = typeof explicitKeyId === "string" && explicitKeyId
      ? explicitKeyId
      : keyIdOf(key, publicKey);
    if (expectedKeyId !== envelope.key_id) return false;
    return verify(null, bytes, publicKey, decoded);
  } catch {
    return false;
  }
}

export function verifyReceipt(input: {
  receipt: Record<string, unknown>;
  envelope: ReceiptEnvelope;
  key?: ReceiptKey | KeyLike;
  public_key?: ReceiptKey | KeyLike;
  publicKey?: ReceiptKey | KeyLike;
}): ReceiptVerification {
  const envelope = input?.envelope;
  const backend = envelope && algorithms.has(envelope.algorithm) ? envelope.algorithm : "ed25519";
  const storePath = envelope?.store_path ?? "";
  if (!envelope || !algorithms.has(envelope.algorithm)) {
    return { valid: false, evidence_state: "unsigned", backend, store_path: storePath };
  }
  let expectedPath = "";
  try {
    expectedPath = receiptStorePath(input?.receipt ?? {});
  } catch {
    return { valid: false, evidence_state: "unsigned", backend, store_path: storePath };
  }
  const key = input?.key ?? input?.public_key ?? input?.publicKey;
  let valid = false;
  try {
    valid = Boolean(
      typeof envelope.key_id === "string" &&
      envelope.key_id &&
      envelope.store_path === expectedPath &&
      verifySignature(
        Buffer.from(jcs(input.receipt), "utf8"),
        envelope.signature,
        envelope,
        key,
      ),
    );
  } catch {
    valid = false;
  }
  return {
    valid,
    evidence_state: valid ? "signed" : "unsigned",
    backend,
    store_path: storePath,
  };
}

export function signingKeyFromEnvironment(env: NodeJS.ProcessEnv): ReceiptKey | null {
  const algorithm = env.TENET_SIGNING_BACKEND || undefined;
  if (algorithm !== undefined && !algorithms.has(algorithm as SigningAlgorithm)) return null;
  const privateKey = env.TENET_SIGNING_KEY?.replaceAll("\\n", "\n");
  if (!privateKey) return null;
  return {
    algorithm: (algorithm as SigningAlgorithm | undefined) ?? "ed25519",
    private_key: privateKey,
    ...(env.TENET_SIGNING_KEY_ID ? { key_id: env.TENET_SIGNING_KEY_ID } : {}),
  };
}
