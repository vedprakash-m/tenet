import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { clearIgnored, refuseIgnored, workingDelta, workingSnapshot } from "../../runner/dist/runner.js";

const present = (file: string) => access(file).then(() => true, () => false);

async function project(t: { after(cleanup: () => Promise<void>): void }, rules = "dist/\n*.log\n.env\n.tenet/*\n") {
  const repo = await tmpRepo("ignored-files");
  t.after(repo.cleanup);
  await repo.write(".gitignore", rules);
  await repo.write("src/a.ts", "a\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  /** Runs one agent step: what was cleared, and what the runner would still refuse. */
  const step = async (agent: () => Promise<unknown>, declared: string[] = []) => {
    const before = await workingSnapshot(repo.path);
    await agent();
    const cleared = await clearIgnored(repo.path, before, declared);
    return { cleared: cleared.sort(), left: await workingDelta(repo.path, before, await workingSnapshot(repo.path)) };
  };
  return { repo, step, has: (name: string) => present(path.join(repo.path, name)) };
}

test("new ignored files are deleted, whole folders and single files alike", async (t) => {
  const { repo, step, has } = await project(t);
  const result = await step(async () => {
    await repo.write("dist/deep/er/out.js", "x");
    await repo.write("dist/.gitignore", "*\n");
    await repo.write("pkg/dist/out with space.js", "x");
    await repo.write("src/build.log", "x");
  });
  assert.deepEqual(result, { cleared: ["dist/", "pkg/dist/", "src/build.log"], left: [] });
  for (const name of ["dist", "pkg/dist", "src/build.log"]) assert.equal(await has(name), false, name);
  assert.equal(await has("src/a.ts"), true);
});

test("a new file that Git does not ignore is still refused", async (t) => {
  const { repo, step, has } = await project(t);
  assert.deepEqual(await step(() => repo.write("notes.txt", "x")), { cleared: [], left: ["notes.txt"] });
  assert.equal(await has("notes.txt"), true);
});

test("an ignored file that was there before is kept, and a change to it is refused", async (t) => {
  const { repo, step, has } = await project(t);
  await repo.write("dist/old.js", "old");
  await repo.write(".env", "mine");
  const added = await step(() => repo.write("dist/new.js", "x"));
  assert.deepEqual(added, { cleared: ["dist/new.js"], left: [] });
  const changed = await step(async () => {
    await repo.write("dist/old.js", "changed");
    await rm(path.join(repo.path, ".env"));
  });
  assert.deepEqual(changed, { cleared: [], left: [".env", "dist/old.js"] });
  assert.equal(await has("dist/old.js"), true);
});

test("an ignored file that the agent hands in as its result is refused", async (t) => {
  const { repo, step } = await project(t);
  await assert.rejects(step(() => repo.write("dist/out.js", "x"), ["dist/out.js"]), /Git ignores it/);
  await assert.rejects(step(() => repo.write("src/run.log", "x"), ["src/run.log"]), /Git ignores it/);
});

test("a result hidden by a new rule or by the computer's own settings is refused, whoever listed it", async (t) => {
  const { repo } = await project(t);
  await repo.write("lib/.gitignore", "*\n");
  await repo.write("lib/more.txt", "x");
  await repo.write("private.txt", "x");
  await repo.write("notes.txt", "x");
  await writeFile(path.join(repo.path, ".git", "info", "exclude"), "private.txt\n");
  await assert.rejects(refuseIgnored(repo.path, ["src/a.ts", "lib/more.txt"]), /lib\/more\.txt.*Git ignores it/s);
  await assert.rejects(refuseIgnored(repo.path, ["private.txt"]), /Git ignores it/);
  await refuseIgnored(repo.path, ["src/a.ts", "notes.txt", ".tenet/runner/results/a.json"]);
});

test("a rule the agent added or changed does not hide a file", async (t) => {
  for (const commit of [false, true]) {
    const { repo, step, has } = await project(t);
    const result = await step(async () => {
      await repo.write(".gitignore", "dist/\n*.log\n.env\n.tenet/*\nhidden.txt\n");
      await repo.write("hidden.txt", "x");
      await repo.write("lib/.gitignore", "*\n");
      await repo.write("lib/more.txt", "x");
      if (commit) {
        repo.git(["add", ".gitignore"]);
        repo.git(["commit", "-qm", "agent"]);
      }
    });
    assert.deepEqual(result.cleared, []);
    for (const name of [".gitignore", "hidden.txt", "lib/more.txt"]) {
      assert.ok(result.left.includes(name), name);
      assert.equal(await has(name), true, name);
    }
  }
});

test("a file ignored only by the computer's own Git settings is still refused", async (t) => {
  const { repo, step } = await project(t);
  await writeFile(path.join(repo.path, ".git", "info", "exclude"), "private.txt\n");
  assert.deepEqual(await step(() => repo.write("private.txt", "x")), { cleared: [], left: ["private.txt"] });
});

test("files under .tenet are never deleted by an ignore rule", async (t) => {
  const { repo, step, has } = await project(t);
  assert.deepEqual(await step(() => repo.write(".tenet/other.json", "x")), { cleared: [], left: [".tenet/other.json"] });
  assert.equal(await has(".tenet/other.json"), true);
});

test("deleting an ignored folder never reaches through a link", async (t) => {
  const { repo, step, has } = await project(t, "dist\nnode_modules/\n");
  const outside = await mkdtemp(path.join(os.tmpdir(), "tenet-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, "keep.txt"), "mine");
  const type = process.platform === "win32" ? "junction" : "dir";
  await step(async () => {
    await mkdir(path.join(repo.path, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(repo.path, "node_modules", "pkg", "index.js"), "x");
    await symlink(outside, path.join(repo.path, "node_modules", "pkg", "linked"), type);
    await symlink(outside, path.join(repo.path, "dist"), type);
  });
  assert.equal(await readFile(path.join(outside, "keep.txt"), "utf8"), "mine");
  assert.equal(await has("node_modules/pkg/index.js"), false);
});
