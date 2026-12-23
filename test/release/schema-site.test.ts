import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readSchemas } from "../../scripts/release/pair.mjs";
import { buildSchemaSite, buildTaggedSchemaSite, releaseTag, schemaOutput } from "../../scripts/release/schema-site.mjs";

async function scratch(t: import("node:test").TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-schema-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function write(root: string, name: string, value: unknown) {
  const file = path.join(root, "kit", "schemas", name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}

async function paths(root: string, relative = ""): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const item = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await paths(root, item));
    else result.push(item);
  }
  return result.sort();
}

test("[AB-1] every checked-in schema is published at its own ID path with a single index", async (t) => {
  const root = await scratch(t);
  const schemas = await readSchemas(process.cwd());
  const output = await buildSchemaSite(process.cwd(), root);
  assert.equal(output.length, schemas.length);
  assert.deepEqual(await paths(root), ["index.html", ...output].sort());
  assert.match(await readFile(path.join(root, "index.html"), "utf8"), /0\.1\/results\/board\.json/);
  for (const schema of schemas) {
    const target = schemaOutput(schema);
    assert.deepEqual(JSON.parse(await readFile(path.join(root, target), "utf8")), schema.value);
  }
});

test("[AB-2] wrong and duplicate IDs are refused without writing a partial site", async (t) => {
  const root = await scratch(t);
  const source = path.join(root, "source");
  const output = path.join(root, "output");
  await write(source, "one.json", { $id: "https://wrong.test/one.json" });
  await assert.rejects(buildSchemaSite(source, output), /stable schema site/);
  await assert.rejects(readdir(output), /ENOENT/);
  await write(source, "one.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/one.json" });
  await write(source, "nested/one.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/nested/one.json" });
  assert.deepEqual(await buildSchemaSite(source, output), ["schemas/0.1/nested/one.json", "schemas/0.1/one.json"]);
  assert.throws(() => schemaOutput({ path: "one.json", id: "https://vedprakash-m.github.io/tenet/schemas/0.1/nested/one.json" }), /outside its file path/);
});

test("[AB-3] traversal and unsafe IDs are refused and release tags are exact", async (t) => {
  assert.equal(releaseTag("v0.4.0"), "v0.4.0");
  assert.throws(() => releaseTag("v0.4.0-rc.1"), /release tag/);
  assert.throws(() => releaseTag("../main"), /release tag/);
  for (const id of ["https://vedprakash-m.github.io/tenet/schemas/0.1/../../one.json",
    "https://vedprakash-m.github.io/tenet/schemas/0.1/%2e%2e/one.json",
    "https://vedprakash-m.github.io/tenet/schemas/0.1/a/../one.json"]) {
    assert.throws(() => schemaOutput({ path: "one.json", id }), /outside|unsafe|stable schema site/);
  }
  const root = await scratch(t);
  const source = path.join(root, "source");
  const output = path.join(root, "output");
  await write(source, "one.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/one.json" });
  await write(source, "nested/index.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/nested/index.json" });
  await buildSchemaSite(source, output);
  await writeFile(path.join(source, "kit/schemas/index.html"), '{"$id":"https://vedprakash-m.github.io/tenet/schemas/0.1/index.html"}');
  assert.deepEqual(await paths(output), ["index.html", "schemas/0.1/nested/index.json", "schemas/0.1/one.json"]);
  const child = spawnSync(process.execPath, ["scripts/release/schema-site.mjs", "--tag", "", "--output", path.join(root, "empty")], { encoding: "utf8" });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /release tag/);
});

test("[AB-1] tagged schemas use their own IDs and the site never publishes extra files", async (t) => {
  const root = await scratch(t);
  const source = path.join(root, "source");
  await mkdir(source);
  const git = (args: string[]) => {
    const child = spawnSync("git", args, { cwd: source, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  };
  git(["init", "-q"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "user.email", "fixture@example.invalid"]);
  await write(source, "one.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/one.json" });
  git(["add", "."]);
  git(["commit", "-qm", "fixture"]);
  git(["tag", "v1.2.3"]);
  await write(source, "extra.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/extra.json" });
  git(["add", "."]);
  git(["commit", "-qm", "unreleased"]);
  const output = path.join(root, "site");
  assert.deepEqual(await buildTaggedSchemaSite("v1.2.3", output, source), ["schemas/0.1/one.json"]);
  assert.deepEqual(await paths(output), ["index.html", "schemas/0.1/one.json"]);
});

test("[AB-1] publishing an older stable tag preserves all newer IDs and their newest content", async (t) => {
  const root = await scratch(t);
  const source = path.join(root, "source");
  await mkdir(source);
  const git = (args: string[]) => {
    const child = spawnSync("git", args, { cwd: source, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  };
  git(["init", "-q"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "user.email", "fixture@example.invalid"]);
  const id = "https://vedprakash-m.github.io/tenet/schemas/0.1/one.json";
  await write(source, "one.json", { $id: id, title: "older" });
  git(["add", "."]); git(["commit", "-qm", "v1"]); git(["tag", "v1.0.0"]);
  await write(source, "one.json", { $id: id, title: "newer" });
  await write(source, "new.json", { $id: "https://vedprakash-m.github.io/tenet/schemas/0.1/new.json" });
  git(["add", "."]); git(["commit", "-qm", "v2"]); git(["tag", "v2.0.0"]);
  const output = path.join(root, "site");
  assert.deepEqual(await buildTaggedSchemaSite("v1.0.0", output, source), ["schemas/0.1/new.json", "schemas/0.1/one.json"]);
  assert.equal(JSON.parse(await readFile(path.join(output, "schemas/0.1/one.json"), "utf8")).title, "newer");
});
