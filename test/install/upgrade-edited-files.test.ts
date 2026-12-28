import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { init } from "../../dist/install/init.js";
import { sha256Bytes } from "../../dist/install/manifest.js";
import { upgrade } from "../../dist/install/upgrade.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

type Manifest = { version: string; created: Array<{ path: string; sha256: string }> };

/** A project set up by an earlier version, whose skills all differ from today's. */
async function older(t: { after: (cleanup: () => Promise<void>) => void }) {
  const repo = await tmpRepo("upgrade-edited");
  t.after(repo.cleanup);
  repo.git(["commit", "--allow-empty", "-qm", "start"]);
  const options = { cwd: repo.path, yes: true, offline: true, environment: { registry: { package: "@vedprakash-m/tenet" } } };
  await init(options);
  const at = (name: string) => path.join(repo.path, name);
  const manifest = JSON.parse(await readFile(at(".tenet/manifest.json"), "utf8")) as Manifest;
  const current = manifest.version;
  manifest.version = "0.4.1";
  const skills = manifest.created.filter((item) => item.path.endsWith("/SKILL.md"));
  assert.ok(skills.length > 2);
  for (const item of skills) {
    await writeFile(at(item.path), "an earlier text\n");
    item.sha256 = sha256Bytes(Buffer.from("an earlier text\n"));
  }
  await writeFile(at(".tenet/manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  for (const name of ["tenet.lock", "tenet.yaml"]) {
    await writeFile(at(name), (await readFile(at(name), "utf8")).replaceAll(current, "0.4.1"));
  }
  return { repo, options, at, skills: skills.map((item) => item.path) };
}

test("upgrade names only the files it left alone because they were edited", async (t) => {
  const { options, at, skills } = await older(t);
  const [mine = "", ...others] = skills;
  await writeFile(at(mine), "my own text\n");
  const edited: string[] = [];
  await upgrade({ ...options, onEdited: (file) => { edited.push(file); } });
  assert.deepEqual(edited, [mine]);
  assert.equal(await readFile(at(mine), "utf8"), "my own text\n");
  for (const name of others) assert.notEqual(await readFile(at(name), "utf8"), "an earlier text\n", name);
});

test("repeating an upgrade changes nothing and keeps the intent draft's line endings", async (t) => {
  const { repo, options, at } = await older(t);
  // A project with code of its own no longer gets an intent draft planned.
  await repo.write("src/app.ts", "export const app = 1;\n");
  repo.git(["add", "-A"]);
  repo.git(["-c", "core.safecrlf=false", "commit", "-qm", "work"]);
  await writeFile(at("tenet/intent.md"), (await readFile(at("tenet/intent.md"), "utf8")) + "\nOurs.\n");
  await upgrade(options);
  const first = await readFile(at(".gitattributes"), "utf8");
  assert.match(first, /^tenet\/intent\.md text eol=lf$/m);
  const again = await upgrade(options);
  assert.deepEqual(again.changed, []);
  assert.equal(await readFile(at(".gitattributes"), "utf8"), first);
});
