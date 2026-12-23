import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { workNew } from "../../dist/work/operations.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");

async function seed(name: string) {
  const repo = await tmpRepo(name);
  await repo.write("tenet.yaml", "standard: 0.1.0-alpha.0\nkit_path: kit\nlevel: observe\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  repo.git(["branch", "-M", "main"]);
  return repo;
}

function invoke(cwd: string, title: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      cli, "--json", "--cwd", cwd, "new", "--title", title, "--type", "feature",
      "--work-type", "feature", "--lane", "careful", "--base", "main",
    ], { cwd, shell: false, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("concurrent new commands reserve distinct aliases and report their own IDs", async (t) => {
  const repo = await seed("new-race");
  t.after(repo.cleanup);
  const results = await Promise.all([invoke(repo.path, "First race"), invoke(repo.path, "Second race")]);
  for (const result of results) assert.equal(result.code, 0, result.stderr || result.stdout);
  const values = results.map(({ stdout }) => JSON.parse(stdout).result);
  assert.deepEqual(values.map((value) => value.work.alias).sort(), ["CP-0001", "CP-0002"]);
  assert.notEqual(values[0].work.id, values[1].work.id);
  assert.deepEqual(values.map((value) => value.events.length), [1, 1]);
  assert.equal(values[0].events[0], values[0].work.id);
  assert.equal(values[1].events[0], values[1].work.id);
  for (const value of values) {
    const packet = await readFile(path.join(repo.path, "tenet", "packets",
      value.branch.slice("tenet/".length), "packet.yaml"), "utf8");
    assert.match(packet, new RegExp(`x-ulid: ${value.work.id}`));
  }
});

test("new skips aliases occupied by local and remote-tracking work branches", async (t) => {
  const repo = await seed("new-branch-alias");
  t.after(repo.cleanup);
  const head = repo.git(["rev-parse", "HEAD"]).trim();
  repo.git(["branch", "tenet/CP-0001-local"]);
  repo.git(["update-ref", "refs/remotes/origin/tenet/CP-0002-remote", head]);
  const result = await workNew({
    title: "Fresh alias", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  assert.equal(result.result.work?.alias, "CP-0003");
  assert.equal(result.result.branch, "tenet/CP-0003-fresh-alias");
});

test("new recovers empty and garbage lock files without waiting", async (t) => {
  const repo = await seed("new-lock-recovery");
  t.after(repo.cleanup);
  const lockDirectory = path.join(repo.path, ".tenet", "runs", "new");
  await mkdir(lockDirectory, { recursive: true });
  const lock = path.join(lockDirectory, ".lock");

  await writeFile(lock, "", "utf8");
  const empty = await workNew({
    title: "Empty lock", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  assert.equal(empty.result.work?.alias, "CP-0001");
  await assert.rejects(readFile(lock, "utf8"), { code: "ENOENT" });

  await writeFile(lock, "garbage-owner", "utf8");
  const garbage = await workNew({
    title: "Garbage lock", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  assert.equal(garbage.result.work?.alias, "CP-0002");
  await assert.rejects(readFile(lock, "utf8"), { code: "ENOENT" });
});

test("new does not steal an empty lock while its owner publishes the PID", async (t) => {
  const repo = await seed("new-lock-publication");
  t.after(repo.cleanup);
  const lockDirectory = path.join(repo.path, ".tenet", "runs", "new");
  await mkdir(lockDirectory, { recursive: true });
  const lock = path.join(lockDirectory, ".lock");
  const owner = await open(lock, "wx");
  const waiter = workNew({
    title: "Waiting change", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(await readFile(lock, "utf8"), "");
    await owner.writeFile(String(process.pid));
    await owner.close();
    let settled = false;
    void waiter.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(settled, false);
    assert.equal(await readFile(lock, "utf8"), String(process.pid));
  } finally {
    await owner.close().catch(() => undefined);
    await rm(lock, { force: true });
    await waiter;
  }
  assert.equal((await waiter).result.work?.alias, "CP-0001");
});
