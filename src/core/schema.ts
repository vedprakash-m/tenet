import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";

const schemaNames = [
  "actor",
  "agent-card",
  "assignment",
  "board",
  "bundle",
  "claim",
  "criteria",
  "decision",
  "durability-state",
  "event",
  "evidence",
  "factory",
  "finding",
  "health-baseline",
  "health-input",
  "health-overlay",
  "interview",
  "intake-disposition",
  "inventory",
  "lock",
  "loop",
  "manifest",
  "manifest-local",
  "pack",
  "proof-card",
  "spec-front-matter",
  "step-assignment",
  "step-result",
  "subject",
  "tenet-yaml",
  "test-report",
  "work",
] as const;

export type SchemaName = (typeof schemaNames)[number];

export type SchemaError = {
  pointer: string;
  keyword: string;
  message: string;
};

export type ValidationResult = {
  ok: boolean;
  errors: SchemaError[];
};

const factorySecret = /(?:^|[-_.:/@])(?:gh[pousr]_[A-Za-z0-9]{4,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|sk-(?:proj|ant|svcacct|admin)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9]{16,}|[sr]k_(?:live|test)_[A-Za-z0-9]{8,}|npm_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{16,}\.)/i;

export function safeFactoryText(value: unknown, _reference = false): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) return false;
  const grammar = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/;
  return grammar.test(value) && !factorySecret.test(value);
}

function factoryReferences(value: unknown): SchemaError[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const factory = value as Record<string, unknown>;
  const workers = factory.workers;
  if (!workers || typeof workers !== "object" || Array.isArray(workers)) return [];
  const routing = factory.routing;
  const errors: SchemaError[] = [];
  const error = (pointer: string, message: string) => errors.push({ pointer, keyword: "reference", message });
  const exists = (value: unknown, key: string) => value !== null && typeof value === "object" &&
    !Array.isArray(value) && Object.hasOwn(value, key);
  const worker = (id: unknown, pointer: string) => {
    if (typeof id === "string" && !exists(workers, id)) error(pointer, "unknown worker");
  };
  if (routing && typeof routing === "object" && !Array.isArray(routing)) {
    const routes = routing as Record<string, unknown>;
    worker(routes.default, "/routing/default");
    const selectors = new Map<string, string>();
    if (Array.isArray(routes.rules)) routes.rules.forEach((rule: unknown, index) => {
      if (!rule || typeof rule !== "object" || Array.isArray(rule)) return;
      const route = rule as Record<string, unknown>;
      worker(route.worker, `/routing/rules/${index}/worker`);
      for (const field of ["role", "complexity"] as const) {
        if (route[field] !== undefined && !safeFactoryText(route[field])) error(`/routing/rules/${index}/${field}`, `invalid ${field}`);
      }
      if (typeof route.worker !== "string") return;
      const key = JSON.stringify([route.lane, route.role, route.complexity]);
      const prior = selectors.get(key);
      if (prior !== undefined && prior !== route.worker) error(`/routing/rules/${index}`, "conflicting workers for the same selectors");
      selectors.set(key, route.worker);
    });
  }
  for (const [id, item] of Object.entries(workers)) {
    if (typeof id !== "string" || !safeFactoryText(id)) error("/workers", "invalid worker name");
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    for (const field of ["role", "agent_definition", "model", "harness"] as const) {
      if (entry[field] !== undefined && !safeFactoryText(entry[field], field !== "role")) {
        error(`/workers/${field}`, `invalid ${field}`);
      }
    }
    for (const [field, collection] of [["environment", "environments"], ["identity", "identities"]] as const) {
      const reference = entry[field];
      if (typeof reference === "string" && !exists(factory[collection], reference)) {
        error(`/workers/${field}`, `unknown ${field}`);
      }
    }
    if (Array.isArray(entry.channels)) for (const channel of entry.channels) {
      if (typeof channel === "string" && !exists(factory.channels, channel)) error("/workers/channels", "unknown channel");
    }
  }
  return errors;
}

type JsonSchema = {
  $id?: string;
  $defs?: Record<string, JsonSchema>;
  $ref?: string;
  additionalProperties?: boolean | JsonSchema;
  allOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  const?: unknown;
  enum?: unknown[];
  items?: JsonSchema;
  oneOf?: JsonSchema[];
  patternProperties?: Record<string, JsonSchema>;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  type?: string | string[];
};

const schemaRoot = fileURLToPath(new URL("../../kit/schemas/", import.meta.url));
const typeOutput = fileURLToPath(new URL("../types/generated.ts", import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true });
const addFormats = formatsModule as unknown as (instance: Ajv2020) => Ajv2020;
addFormats(ajv);

for (const name of schemaNames) {
  const schema = JSON.parse(readFileSync(path.join(schemaRoot, `${name}.json`), "utf8")) as JsonSchema;
  ajv.addSchema(schema, name);
}
export function validate(name: SchemaName, data: unknown, options: { propertyPointers?: boolean } = {}): ValidationResult {
  const validator = ajv.getSchema(name);
  if (!validator) throw new RangeError(`Unknown schema: ${name}`);
  const ok = validator(data);
  if (ok) {
    const errors = name === "factory" ? factoryReferences(data) : [];
    return { ok: errors.length === 0, errors };
  }
  return {
    ok: false,
    errors: (validator.errors ?? []).map((error) => {
      const property: unknown = error.params.missingProperty ?? error.params.additionalProperty;
      const suffix = options.propertyPointers && typeof property === "string"
        ? "/" + property.replaceAll("~", "~0").replaceAll("/", "~1") : "";
      return {
        pointer: error.instancePath + suffix,
        keyword: error.keyword,
        message: error.message ?? "Validation failed",
      };
    }),
  };
}

function pascalCase(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join("");
}

function propertyName(value: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : JSON.stringify(value);
}

function literal(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}

function schemaType(schema: JsonSchema, root: JsonSchema, schemas: ReadonlyMap<string, JsonSchema>): string {
  if (schema.const !== undefined) return literal(schema.const);
  if (schema.enum) return [...new Set(schema.enum.map(literal))].join(" | ");
  if (schema.$ref?.startsWith("#/$defs/")) {
    const name = schema.$ref.slice("#/$defs/".length);
    const target = root.$defs?.[name];
    return target ? schemaType(target, root, schemas) : "unknown";
  }
  if (schema.$ref) {
    const [id, fragment] = schema.$ref.split("#", 2);
    const target = id ? schemas.get(id) : undefined;
    if (!target) return "unknown";
    return schemaType(fragment ? { $ref: `#${fragment}` } : target, target, schemas);
  }
  if (schema.anyOf) return schema.anyOf.map((part) => schemaType(part, root, schemas)).join(" | ");
  if (schema.oneOf) return schema.oneOf.map((part) => schemaType(part, root, schemas)).join(" | ");
  if (schema.allOf) {
    const { allOf, ...base } = schema;
    const parts = [schemaType(base, root, schemas), ...allOf.map((part) => schemaType(part, root, schemas))].filter(
      (part) => part !== "unknown",
    );
    return parts.length > 0 ? parts.join(" & ") : "unknown";
  }

  if (Array.isArray(schema.type)) {
    return [...new Set(schema.type.map((type) => schemaType({ ...schema, type }, root, schemas)))].join(" | ");
  }

  if (schema.type === "string") return "string";
  if (schema.type === "integer" || schema.type === "number") return "number";
  if (schema.type === "boolean") return "boolean";
  if (schema.type === "null") return "null";
  if (schema.type === "array") return `Array<${schema.items ? schemaType(schema.items, root, schemas) : "unknown"}>`;
  if (schema.type === "object") {
    const required = new Set(schema.required ?? []);
    const properties = Object.entries(schema.properties ?? {}).map(([name, property]) => {
      const optional = required.has(name) ? "" : "?";
      return `  ${propertyName(name)}${optional}: ${schemaType(property, root, schemas)};`;
    });
    if (schema.additionalProperties && typeof schema.additionalProperties !== "boolean") {
      const valueType = schemaType(schema.additionalProperties, root, schemas);
      if (properties.length === 0) return `Record<string, ${valueType}>`;
      properties.push(`  [key: string]: ${valueType};`);
    } else {
      const indexedType = Object.entries(schema.patternProperties ?? {}).find(([pattern]) => !pattern.startsWith("^x-"))?.[1];
      if (indexedType) properties.push(`  [key: string]: ${schemaType(indexedType, root, schemas)};`);
    }
    return properties.length === 0 ? "Record<string, never>" : `{\n${properties.join("\n")}\n}`;
  }
  return "unknown";
}

export function generateTypes(): void {
  const names = readdirSync(schemaRoot)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -5))
    .sort();
  const sections = [
    "// Generated by the pinned internal schema type generator v1.",
    "// Do not edit. Run `npm run gen:types` to regenerate.",
  ];
  const documents = names.map((name) => {
    const schema = JSON.parse(readFileSync(path.join(schemaRoot, `${name}.json`), "utf8")) as JsonSchema;
    return { name, schema };
  });
  const schemas = new Map(documents.flatMap(({ schema }) => schema.$id ? [[schema.$id, schema] as const] : []));
  for (const { name, schema } of documents) {
    sections.push(`\nexport type ${pascalCase(name)} = ${schemaType(schema, schema, schemas)};`);
  }
  mkdirSync(path.dirname(typeOutput), { recursive: true });
  writeFileSync(typeOutput, `${sections.join("\n")}\n`, "utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === "--generate-types") {
    generateTypes();
  } else {
    throw new Error("Pass --generate-types to generate schema types");
  }
}
