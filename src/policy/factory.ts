import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { LineCounter, parseDocument } from "yaml";
import { confine } from "../core/fs.js";
import { sha256 } from "../core/hash.js";
import { fail } from "../core/output.js";
import { safeFactoryText, validate } from "../core/schema.js";
import type { Factory } from "../types/generated.js";

export type FactoryDefinition = Factory;
export type FactoryRoute = {
  worker: string;
  role: string;
  agent_definition: string;
  model?: string;
  harness?: string;
};
export type FactorySelectors = { lane?: string; role?: string; complexity?: string };
export type LoadedFactory = { path: string; digest: string; definition: FactoryDefinition };
const maxFactoryBytes = 64 * 1024;

function invalid(detail: string): never {
  throw { ...fail("TN-SCHEMA", `Invalid factory.yaml: ${detail}.`, "Repair factory.yaml and retry."), file: "factory.yaml" };
}

function invalidYaml(error: unknown): never {
  if (error && typeof error === "object" && "code" in error && error.code === "TN-SCHEMA") throw error;
  invalid("YAML document could not be resolved");
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateFactory(value: unknown): FactoryDefinition {
  const result = validate("factory", value);
  if (!result.ok) invalid(result.errors.map((error) => `${error.pointer || "/"}: ${error.message}`).join("; "));
  const factory = value as FactoryDefinition;
  return factory;
}

export async function loadFactory(cwd: string): Promise<LoadedFactory | null> {
  const filename = await confine("factory.yaml", cwd).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "TN-PATH-ESCAPE") {
      invalid("factory.yaml must be a regular file inside the repository");
    }
    throw error;
  });
  let bytes: Buffer;
  try {
    const entry = await lstat(filename);
    if (!entry.isFile() || entry.isSymbolicLink()) invalid("factory.yaml must be a regular file");
    if (entry.size > maxFactoryBytes) invalid(`factory.yaml exceeds ${maxFactoryBytes} bytes`);
    const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) invalid("factory.yaml must remain a regular file");
      if (opened.size > maxFactoryBytes) invalid(`factory.yaml exceeds ${maxFactoryBytes} bytes`);
      const buffer = Buffer.alloc(maxFactoryBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > maxFactoryBytes) invalid(`factory.yaml exceeds ${maxFactoryBytes} bytes`);
      bytes = buffer.subarray(0, length);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as NodeJS.ErrnoException).code === "ELOOP") invalid("factory.yaml must be a regular file");
    throw error;
  }
  let data: unknown;
  try {
    const lineCounter = new LineCounter();
    const document = parseDocument(bytes.toString("utf8"), { merge: false, uniqueKeys: true, prettyErrors: false, lineCounter });
    if (document.errors.length) {
      const error = document.errors[0];
      const offset = error?.pos[0];
      const position = error?.linePos?.[0] ?? (offset !== undefined ? lineCounter.linePos(offset) : undefined);
      invalid(position ? `YAML syntax at line ${position.line}, column ${position.col}` : "YAML syntax is invalid");
    }
    data = document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    return invalidYaml(error);
  }
  return { path: "factory.yaml", digest: `sha256:${sha256(bytes)}`, definition: validateFactory(data) };
}

export function routeFactory(value: unknown, selectors: FactorySelectors = {}): FactoryRoute | null {
  const factory = validateFactory(value);
  const rules = factory.routing?.rules ?? [];
  const matching = rules.map((rule) => {
    const fields = (["lane", "role", "complexity"] as const).filter((key) => rule[key] !== undefined);
    return { rule, fields, matches: fields.every((key) => selectors[key] === rule[key]) };
  }).filter((candidate) => candidate.matches);
  const specificity = Math.max(0, ...matching.map((candidate) => candidate.fields.length));
  const best = matching.filter((candidate) => candidate.fields.length === specificity);
  const unique = new Set(best.map((candidate) => candidate.rule.worker));
  if (unique.size > 1) invalid("routing is ambiguous for the selected lane, role or complexity");
  const worker = best[0]?.rule.worker ?? factory.routing?.default;
  if (worker === undefined) return null;
  const definition = factory.workers[worker];
  if (!definition) invalid(`routing references unknown worker ${worker}`);
  return {
    worker,
    role: definition.role,
    agent_definition: definition.agent_definition,
    ...(definition.model !== undefined ? { model: definition.model } : {}),
    ...(definition.harness !== undefined ? { harness: definition.harness } : {}),
  };
}

export function factorySelectors(value: unknown): FactorySelectors {
  if (!record(value)) invalid("route selectors must be an object");
  const selectors: FactorySelectors = {};
  for (const key of ["lane", "role", "complexity"] as const) {
    const entry = value[key];
    if (entry !== undefined) {
      if (key === "lane" ? !["express", "quick", "careful", "deep"].includes(String(entry)) : !safeFactoryText(entry)) {
        invalid(`${key} must be a supported factory name`);
      }
      if (typeof entry !== "string") invalid(`${key} must be a supported factory name`);
      selectors[key] = entry;
    }
  }
  if (Object.keys(value).some((key) => !["lane", "role", "complexity"].includes(key))) invalid("route selectors contain an unsupported key");
  return selectors;
}
