import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { clearTestLeftovers } from "../../runner/dist/runner.js";

const present = (file: string) => access(file).then(() => true, () => false);

test("the runner clears what running the tests leaves, and nothing else", async (t) => {
  const repo = await tmpRepo("leftovers");
  t.after(repo.cleanup);
  await repo.write(".gitignore", ".tenet/*\nignored.txt\n");
  await repo.write("pkg/__pycache__/tracked.pyc", "tracked");
  repo.git(["add", "--force", "."]);
  repo.git(["commit", "-qm", "base"]);
  const leftovers = [".pytest_cache/.gitignore", ".pytest_cache/v/cache/nodeids", ".tenet/reports/test.xml", "pkg/__pycache__/new.pyc"];
  const kept = ["ignored.txt", "new.txt", "pkg/__pycache__/tracked.pyc", ".tenet/runner.yaml", "docs/.tenet/reports/test.xml"];
  for (const file of [...leftovers, ...kept]) await repo.write(file, "changed");
  assert.deepEqual([...await clearTestLeftovers(repo.path)].sort(), [...leftovers].sort());
  for (const file of leftovers) assert.equal(await present(path.join(repo.path, file)), false, file);
  for (const file of kept) assert.equal(await present(path.join(repo.path, file)), true, file);
});

test("the runner never deletes through a cache folder that is a link", async (t) => {
  const repo = await tmpRepo("leftover-link");
  t.after(repo.cleanup);
  const outside = await mkdtemp(path.join(os.tmpdir(), "tenet-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, "keep.txt"), "mine");
  await mkdir(path.join(repo.path, ".tenet"), { recursive: true });
  for (const link of [".pytest_cache", path.join(".tenet", "reports")]) {
    await symlink(outside, path.join(repo.path, link), process.platform === "win32" ? "junction" : "dir");
  }
  assert.deepEqual([...await clearTestLeftovers(repo.path)], []);
  assert.equal(await readFile(path.join(outside, "keep.txt"), "utf8"), "mine");
});
