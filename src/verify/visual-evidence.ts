import { confine } from "../core/fs.js";
import { fail } from "../core/output.js";
import { BoundedReadError, hashBounded } from "../reports/registry.js";

export type VisualArtifact = { kind: "screenshot" | "recording" | "trace"; path: string; digest: string };

type VisualEvidence = { kind: "attestation"; method?: string; payload: { artifacts: VisualArtifact[] } };
const artifactLimit = 200;

function invalid(message: string, fix: string): never {
  throw fail("TN-EVIDENCE-HASH", message, fix);
}

function digestBytes(value: string): { algorithm: string; expected: string } | undefined {
  const match = /^(sha256|sha512|sha1)([:-])(.+)$/.exec(value);
  if (!match?.[1] || !match[3]) return undefined;
  const algorithm = match[1];
  if (algorithm === "sha512" && match[2] === "-") {
    if (!/^[A-Za-z0-9+/]{86}==$/.test(match[3])) return undefined;
    return { algorithm, expected: Buffer.from(match[3], "base64").toString("hex") };
  }
  if (match[2] !== ":" && !(match[2] === "-" && (algorithm === "sha256" || algorithm === "sha1"))) return undefined;
  if (!(algorithm === "sha256" ? /^[a-f0-9]{64}$/ : algorithm === "sha512" ? /^[a-f0-9]{128}$/ : /^[a-f0-9]{40}$/).test(match[3])) return undefined;
  return { algorithm, expected: match[3] };
}

export async function verifyVisualEvidence(value: unknown, cwd = process.cwd()): Promise<VisualArtifact[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Visual evidence must be an attestation.", "Record kind attestation and method visual-runtime.");
  const evidence = value as Partial<VisualEvidence>;
  if (evidence.kind !== "attestation" || !evidence.payload ||
      !Array.isArray(evidence.payload.artifacts)) {
    invalid("Visual evidence must be an attestation with artifacts.", "Record kind attestation, method visual-runtime and payload.artifacts.");
  }
  const artifacts = evidence.payload!.artifacts;
  if (artifacts.length > artifactLimit) invalid(`Visual evidence exceeds the ${artifactLimit} artifact limit.`, "Split the evidence into at most 200 artifacts.");
  if (evidence.method === "visual-runtime" && !artifacts.length) invalid("Visual evidence has no artifacts.", "Add at least one screenshot, recording or trace.");
  const visual = artifacts.filter((artifact) => artifact && ["screenshot", "recording", "trace"].includes(artifact.kind));
  if (evidence.method !== "visual-runtime" && visual.length === 0) return [];
  for (const artifact of artifacts) {
    if (evidence.method !== "visual-runtime" && !visual.includes(artifact)) continue;
    if (!artifact || typeof artifact !== "object" || !["screenshot", "recording", "trace"].includes(artifact.kind) ||
        typeof artifact.path !== "string" || typeof artifact.digest !== "string" || !digestBytes(artifact.digest)) {
      invalid("A visual artifact has an invalid kind, path or digest.", "Use screenshot, recording or trace and a full algorithm-tagged digest.");
    }
    const digest = digestBytes(artifact.digest)!;
    const filename = await confine(artifact.path, cwd);
    let actual: string;
    try { actual = await hashBounded(filename, digest.algorithm); }
    catch (error) {
      if (error instanceof BoundedReadError) invalid(`Visual artifact ${artifact.path} exceeds the 50 MiB size limit.`, "Use an artifact no larger than 50 MiB.");
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "EISDIR") {
        invalid(`Visual artifact ${artifact.path} is missing or is not a file.`, "Supply the attested file and retry.");
      }
      throw error;
    }
    if (actual !== digest.expected) {
      invalid(`Visual artifact ${artifact.path} does not match its ${digest.algorithm} digest.`, "Restore the attested bytes or record the new digest.");
    }
  }
  return visual;
}
