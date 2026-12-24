import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "yaml";
import { sha256 } from "../core/hash.js";
import { fail } from "../core/output.js";
import { validate } from "../core/schema.js";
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

function invalid(detail: string): never {
  throw { ...fail("TN-SCHEMA", `Invalid factory.yaml: ${detail}.`, "Repair factory.yaml and retry."), file: "factory.yaml" };
}

function invalidYaml(error: unknown): never {
  if (error instanceof Error) invalid(error.message);
  throw error;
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
  const filename = path.join(cwd, "factory.yaml");
  let bytes: Buffer;
  try {
    bytes = await readFile(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let data: unknown;
  try {
    const document = parseDocument(bytes.toString("utf8"), { merge: false, uniqueKeys: true, prettyErrors: true });
    if (document.errors.length) invalid(document.errors.map((error) => error.message).join("; "));
    data = document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "TN-SCHEMA") throw error;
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
      if (typeof entry !== "string" || !entry.trim()) invalid(`${key} must be a nonempty string`);
      selectors[key] = entry;
    }
  }
  if (Object.keys(value).some((key) => !["lane", "role", "complexity"].includes(key))) invalid("route selectors contain an unsupported key");
  return selectors;
}
