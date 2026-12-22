import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fail, readSchemas, run, schemaIdProblems, schemaSite } from "./pair.mjs";

export function releaseTag(value) {
  if (typeof value !== "string" || !/^v\d+\.\d+\.\d+$/.test(value)) fail("Invalid release tag");
  return value;
}

export function schemaOutput(schema) {
  const problems = schemaIdProblems([schema]);
  if (problems.length) fail(problems.join("\n"));
  const suffix = schema.id.slice(schemaSite.length);
  const parts = suffix.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || !/^[A-Za-z0-9_.-]+$/.test(part)) ||
      parts.length < 2 || !/^\d+\.\d+$/.test(parts[0]) || !parts.at(-1).endsWith(".json")) {
    fail(`${schema.path}: unsafe schema output path`);
  }
  if (parts.slice(1).join("/") !== schema.path) fail(`${schema.path}: $id is outside its file path`);
  return `schemas/${suffix}`;
}

function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export async function buildSchemaSite(source, output) {
  const schemas = await readSchemas(source);
  if (!schemas.length) fail("No schemas found");
  const seen = new Set();
  const targets = new Set();
  for (const schema of schemas) {
    if (seen.has(schema.id)) fail(`duplicate $id: ${schema.id}`);
    seen.add(schema.id);
    const target = schemaOutput(schema);
    if (targets.has(target)) fail(`duplicate schema output: ${target}`);
    targets.add(target);
  }
  const root = path.resolve(output);
  await mkdir(path.dirname(root), { recursive: true });
  const temporary = await mkdtemp(path.join(path.dirname(root), ".tenet-schema-site-"));
  try {
    for (const schema of schemas) {
      const target = path.join(temporary, ...schemaOutput(schema).split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(schema.value, null, 2)}\n`);
    }
    const links = [...targets].sort().map((target) => `<li><a href="${escapeHtml(target)}">${escapeHtml(target)}</a></li>`).join("\n");
    await writeFile(path.join(temporary, "index.html"), `<!doctype html>\n<html lang="en"><meta charset="utf-8"><title>Tenet schemas</title><h1>Tenet schemas</h1><ul>\n${links}\n</ul></html>\n`);
    await mkdir(path.dirname(root), { recursive: true });
    await rm(root, { recursive: true, force: true });
    await rename(temporary, root);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return [...targets].sort();
}

export async function buildTaggedSchemaSite(tag, output, cwd = process.cwd()) {
  releaseTag(tag);
  const directory = await mkdtemp(path.join(os.tmpdir(), "tenet-schema-tag-"));
  try {
    const revision = run("git", ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`], { cwd }).trim();
    const tree = run("git", ["rev-parse", `${revision}:kit/schemas`], { cwd }).trim();
    const list = run("git", ["ls-tree", "-r", "--name-only", tree], { cwd }).trim().split("\n").filter(Boolean);
    for (const name of list) {
      if (name.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) fail(`unsafe tagged schema path: ${name}`);
      const target = path.join(directory, "kit", "schemas", ...name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      const value = run("git", ["cat-file", "blob", `${tree}:${name}`], { cwd });
      await writeFile(target, value);
    }
    return await buildSchemaSite(directory, output);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key !== "--tag" && key !== "--output" && key !== "--source") fail(`Unknown argument: ${key}`);
    options[key.slice(2)] = args[++index];
  }
  if (!options.output || options.tag && options.source) fail("Pass --output and either --tag or --source");
  const files = options.tag ? await buildTaggedSchemaSite(options.tag, options.output) :
    await buildSchemaSite(options.source ?? process.cwd(), options.output);
  console.log(`Published ${files.length} schemas`);
}
