// Builds the OpenSSH signature a security key would produce, with a key made inside the test.
// The layout follows OpenSSH PROTOCOL.sshsig and PROTOCOL.u2f. No hardware and no real key is used.
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

const u32 = (value: number) => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
export const str = (value: Buffer | string) => {
  const bytes = Buffer.from(value);
  return Buffer.concat([u32(bytes.length), bytes]);
};
const sha = (value: Buffer | string) => createHash("sha256").update(value).digest();
const mpint = (value: Buffer) => {
  let at = 0;
  while (at < value.length - 1 && value[at] === 0) at += 1;
  const trimmed = value.subarray(at);
  return str(trimmed[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed);
};

export type TestKey = { type: string; blob: Buffer; line: string; application: string; privateKey: KeyObject };

export function securityKey(kind: "ed25519" | "ecdsa" = "ed25519", application = "ssh:"): TestKey {
  const pair = kind === "ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const b = (value: string | undefined) => Buffer.from(value!, "base64url");
  const type = kind === "ed25519" ? "sk-ssh-ed25519@openssh.com" : "sk-ecdsa-sha2-nistp256@openssh.com";
  const blob = kind === "ed25519"
    ? Buffer.concat([str(type), str(b(jwk.x)), str(application)])
    : Buffer.concat([str(type), str("nistp256"), str(Buffer.concat([Buffer.from([4]), b(jwk.x), b(jwk.y)])), str(application)]);
  return { type, blob, line: `${type} ${blob.toString("base64")} test`, application, privateKey: pair.privateKey };
}

export function sshsig(key: TestKey, message: Buffer | string, options: {
  flags?: number; counter?: number; namespace?: string; application?: string; publicKey?: Buffer; padR?: number;
} = {}): string {
  const namespace = options.namespace ?? "tenet-decision";
  const flags = options.flags ?? 0x01;
  const counter = options.counter ?? 7;
  const signed = Buffer.concat([Buffer.from("SSHSIG"), str(namespace), str(""), str("sha512"),
    str(createHash("sha512").update(message).digest())]);
  const data = Buffer.concat([sha(options.application ?? key.application), Buffer.from([flags]), u32(counter), sha(signed)]);
  let inner: Buffer;
  if (key.privateKey.asymmetricKeyType === "ed25519") inner = str(sign(null, data, key.privateKey));
  else {
    const raw = sign("sha256", data, { key: key.privateKey, dsaEncoding: "ieee-p1363" });
    let r = mpint(raw.subarray(0, 32));
    // Extra leading zeros, which a minimal encoding never has.
    if (options.padR) {
      const body = r.subarray(4);
      const zeros = (body[0] === 0 ? 1 : 0) + options.padR;
      r = str(Buffer.concat([Buffer.alloc(zeros), body.subarray(body[0] === 0 ? 1 : 0)]));
    }
    inner = str(Buffer.concat([r, mpint(raw.subarray(32))]));
  }
  const signature = Buffer.concat([str(key.type), inner, Buffer.from([flags]), u32(counter)]);
  const body = Buffer.concat([Buffer.from("SSHSIG"), u32(1), str(options.publicKey ?? key.blob), str(namespace),
    str(""), str("sha512"), str(signature)]).toString("base64");
  return `-----BEGIN SSH SIGNATURE-----\n${body.match(/.{1,70}/g)!.join("\n")}\n-----END SSH SIGNATURE-----\n`;
}
