import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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

async function secondWorktree(repo: Awaited<ReturnType<typeof seed>>) {
  const other = path.join(path.dirname(repo.path), `${path.basename(repo.path)}-linked`);
  repo.git(["worktree", "add", "--detach", other, "HEAD"]);
  return other;
}

function lockDirectory(cwd: string) {
  const common = gitCommon(cwd);
  return path.join(common, "tenet", "runs", "new");
}

function gitCommon(cwd: string) {
  const result = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd, encoding: "utf8", shell: false, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return path.resolve(cwd, result.stdout.trim());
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

test("concurrent new commands in linked worktrees reserve distinct aliases", async (t) => {
  const repo = await seed("new-linked-race");
  const other = await secondWorktree(repo);
  t.after(async () => {
    await rm(other, { recursive: true, force: true });
    repo.git(["worktree", "prune"]);
    await repo.cleanup();
  });
  const results = await Promise.all([invoke(repo.path, "One"), invoke(other, "Two")]);
  for (const result of results) assert.equal(result.code, 0, result.stderr || result.stdout);
  const values = results.map(({ stdout }) => JSON.parse(stdout).result);
  assert.deepEqual(values.map((value) => value.work.alias).sort(), ["CP-0001", "CP-0002"]);
  assert.equal(values[0].branch, `tenet/${values[0].work.alias}-one`);
  assert.equal(values[1].branch, `tenet/${values[1].work.alias}-two`);
});

test("linked worktrees share the Git common-directory new lock", async (t) => {
  const repo = await seed("new-linked-lock");
  const other = await secondWorktree(repo);
  t.after(async () => {
    await rm(other, { recursive: true, force: true });
    repo.git(["worktree", "prune"]);
    await repo.cleanup();
  });
  const directory = lockDirectory(repo.path);
  await mkdir(directory, { recursive: true });
  const lock = path.join(directory, ".lock");
  await writeFile(lock, String(process.pid));
  const calls = [repo.path, other].map((cwd, index) => workNew({
    title: `Linked ${index}`, type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" }));
  let settled = false;
  void Promise.allSettled(calls).then(() => { settled = true; });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(settled, false);
    assert.equal(await readFile(lock, "utf8"), String(process.pid));
  } finally {
    await rm(lock, { force: true });
    await Promise.allSettled(calls);
  }
  const results = await Promise.all(calls);
  assert.deepEqual(results.map((result) => result.result.work?.alias).sort(), ["CP-0001", "CP-0002"]);
});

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

test("new refuses a stray branch for the lowest free alias and matching slug without leaving intent", async (t) => {
  const repo = await seed("new-stray-branch");
  t.after(repo.cleanup);
  repo.git(["branch", "tenet/CP-0001-stray-change"]);
  await assert.rejects(workNew({
    title: "Stray change", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" }), (error: unknown) => {
    const finding = error as { code?: string; message?: string; fix?: string };
    assert.equal(finding.code, "TN-WORK-EXISTS");
    assert.equal(finding.message, "Branch tenet/CP-0001-stray-change exists but holds no creation intent or packet for CP-0001.");
    assert.equal(finding.fix, "Choose another title, or remove the stray branch.");
    return true;
  });
  assert.equal(repo.git(["branch", "--show-current"]).trim(), "main");
  const intents = await (await import("node:fs/promises")).readdir(path.join(repo.path, ".tenet", "runs", "new"))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
  assert.deepEqual(intents.filter((name) => name.endsWith(".json")), []);
});

test("new skips a matching branch that already holds a packet for its alias", async (t) => {
  const repo = await seed("new-packet-branch");
  t.after(repo.cleanup);
  repo.git(["switch", "-c", "tenet/CP-0001-existing-packet"]);
  await repo.write("tenet/packets/CP-0001-existing-packet/packet.yaml", "id: CP-0001\ntitle: Existing packet\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "existing packet"]);
  repo.git(["switch", "main"]);
  const result = await workNew({
    title: "Existing packet", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  assert.equal(result.result.work?.alias, "CP-0002");
  assert.equal(result.result.branch, "tenet/CP-0002-existing-packet");
});

test("new recovers empty and garbage lock files without waiting", async (t) => {
  const repo = await seed("new-lock-recovery");
  t.after(repo.cleanup);
  const directory = lockDirectory(repo.path);
  await mkdir(directory, { recursive: true });
  const lock = path.join(directory, ".lock");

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
  const directory = lockDirectory(repo.path);
  await mkdir(directory, { recursive: true });
  const lock = path.join(directory, ".lock");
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

test("new recovers abandoned invalid and dead-owner stale claims", async (t) => {
  for (const [index, [owner, claimOwner]] of [
    ["garbage-owner", ""], ["2147483647", ""], ["garbage-owner", "2147483647"],
  ].entries()) {
    const repo = await seed(`new-stale-claim-${index}`);
    try {
      const directory = lockDirectory(repo.path);
      await mkdir(directory, { recursive: true });
      const lock = path.join(directory, ".lock");
      const claim = path.join(directory, index === 1 ? `.lock.stale-${owner}` : ".lock.stale-invalid");
      await writeFile(lock, owner ?? "");
      await writeFile(claim, claimOwner ?? "");
      const waiter = workNew({
        title: `Claim recovery ${index}`, type: "feature", workType: "feature", lane: "careful", base: "main",
      }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
      // A blocked command gives up after 60 s, so 30 s still tells recovery from blocking on a busy machine.
      const timeout = Symbol("timeout");
      try {
        const result = await Promise.race([waiter, new Promise<typeof timeout>((resolve) => setTimeout(() => resolve(timeout), 30_000))]);
        assert.notEqual(result, timeout, `abandoned claim ${claim} blocked new`);
        if (result !== timeout) assert.equal(result.result.work?.alias, "CP-0001");
        await assert.rejects(readFile(claim), { code: "ENOENT" });
      } finally {
        await rm(claim, { force: true });
        await waiter;
      }
    } finally {
      await repo.cleanup();
    }
  }
});

test("new waits for a stale claim owned by a live process", async (t) => {
  const repo = await seed("new-live-stale-claim");
  t.after(repo.cleanup);
  const directory = lockDirectory(repo.path);
  await mkdir(directory, { recursive: true });
  const lock = path.join(directory, ".lock");
  const claim = path.join(directory, ".lock.stale-invalid");
  await writeFile(lock, "garbage-owner");
  await writeFile(claim, String(process.pid));
  const waiter = workNew({
    title: "Live stale claim", type: "feature", workType: "feature", lane: "careful", base: "main",
  }, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  let settled = false;
  void waiter.then(() => { settled = true; }, () => { settled = true; });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(settled, false);
    assert.equal(await readFile(claim, "utf8"), String(process.pid));
  } finally {
    await rm(claim, { force: true });
    await waiter;
  }
});

test("new names the common lock file when a reused PID blocks creation", async (t) => {
  const repo = await seed("new-reused-pid-message");
  t.after(repo.cleanup);
  const directory = lockDirectory(repo.path);
  await mkdir(directory, { recursive: true });
  const lock = path.join(directory, ".lock");
  await writeFile(lock, String(process.pid));
  const start = Date.now();
  let calls = 0;
  t.mock.method(Date, "now", () => start + (++calls > 1 ? 60_001 : 0));
  try {
    await assert.rejects(workNew({
      title: "Reused pid", type: "feature", workType: "feature", lane: "careful", base: "main",
    }, { cwd: repo.path, now: () => new Date(start), actor: "Owner" }), (error: unknown) => {
      const finding = error as { code?: string; fix?: string };
      assert.equal(finding.code, "TN-WORK-ATTEMPT");
      assert.ok(finding.fix?.includes(lock), finding.fix);
      assert.match(finding.fix ?? "", /wait/i);
      return true;
    });
  } finally {
    await rm(lock, { force: true });
  }
});

test("new names the linked worktree holding the same uncommitted title", async (t) => {
  const repo = await seed("new-linked-title");
  const other = await secondWorktree(repo);
  t.after(async () => {
    await rm(other, { recursive: true, force: true });
    repo.git(["worktree", "prune"]);
    await repo.cleanup();
  });
  const input = { title: "Linked title", type: "feature", workType: "feature", lane: "careful", base: "main" };
  await workNew(input, { cwd: repo.path, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" });
  await assert.rejects(workNew(input, { cwd: other, now: () => new Date("2026-12-23T00:00:00Z"), actor: "Owner" }), (error: unknown) => {
    const finding = error as { code?: string; message?: string; fix?: string };
    assert.equal(finding.code, "TN-WORK-EXISTS");
    assert.match(finding.message ?? "", /linked worktree/i);
    assert.ok(finding.message?.includes(repo.path), finding.message);
    assert.match(finding.fix ?? "", /use that worktree/i);
    assert.doesNotMatch(finding.fix ?? "", /remove the stray branch/i);
    return true;
  });
});
