import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { listWorktrees, newWorktree } = await import(pathToFileURL(path.resolve("runner/dist/worktrees.js")).href);
const brokenError = /worktrees.half.commondir: (No error|Success|Undefined error: 0)/u;

async function repository(t: { after: (cleanup: () => unknown) => void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-registry-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const checkout = path.join(root, "checkout");
  await mkdir(checkout);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8", stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("config", "core.safecrlf", "false");
  await writeFile(path.join(checkout, "file"), "content\n");
  git("add", "file");
  git("-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "root");
  const target = (name: string) => path.join(checkout, ".tenet", "runs", "new", name, "worktree");
  return { root, checkout, git, target };
}

/** A registration as Git has it halfway through writing one; `finish` writes the missing part. */
async function halfRegistration(checkout: string) {
  const half = path.join(checkout, ".git", "worktrees", "half");
  await mkdir(half, { recursive: true });
  // Git locks a registration first, so that a prune, also its own background one, leaves it alone.
  await writeFile(path.join(half, "locked"), "initializing\n");
  await writeFile(path.join(half, "gitdir"), `${path.join(checkout, "..", "gone", ".git").replaceAll("\\", "/")}\n`);
  await writeFile(path.join(half, "HEAD"), "ref: refs/heads/main\n");
  await writeFile(path.join(half, "commondir"), "");
  return { finish: () => writeFileSync(path.join(half, "commondir"), "../..\n") };
}

test("list and add succeed once a half-written registration is completed", async (t) => {
  const site = await repository(t);
  for (const call of [
    (pause: () => Promise<void>) => listWorktrees(site.checkout, pause),
    (pause: () => Promise<void>) => newWorktree(site.checkout, "main", site.target("one"), pause),
  ]) {
    const half = await halfRegistration(site.checkout);
    let waits = 0;
    await call(async () => { waits += 1; half.finish(); });
    assert.equal(waits, 1);
  }
  assert.equal(await readFile(path.join(site.target("one"), "file"), "utf8"), "content\n");
});

test("a branch another work makes meanwhile does not stop the retry", async (t) => {
  const site = await repository(t);
  const half = await halfRegistration(site.checkout);
  let waits = 0;
  await newWorktree(site.checkout, "main", site.target("one"), async () => {
    waits += 1;
    if (waits === 1) site.git("branch", "another-work");
    else half.finish();
  });
  assert.equal(waits, 2);
});

test("a registration that stays broken fails with Git's error, in bounded time, and leaves nothing", async (t) => {
  const site = await repository(t);
  await halfRegistration(site.checkout);
  const branches = site.git("for-each-ref", "refs/heads");
  for (const call of [
    (pause: (ms: number) => Promise<void>) => listWorktrees(site.checkout, pause),
    (pause: (ms: number) => Promise<void>) => newWorktree(site.checkout, "main", site.target("one"), pause),
  ]) {
    const waits: number[] = [];
    await assert.rejects(call(async (ms) => { waits.push(ms); }), brokenError);
    assert.ok(waits.length >= 1 && waits.length <= 4, String(waits));
    assert.ok(waits.reduce((sum, ms) => sum + ms, 0) <= 5000);
  }
  assert.equal(existsSync(site.target("one")), false);
  assert.equal(site.git("for-each-ref", "refs/heads"), branches);
  assert.equal(existsSync(path.join(site.checkout, ".git", "worktrees", "worktree")), false);
});

test("another Git error is not tried again", async (t) => {
  const site = await repository(t);
  let waits = 0;
  await assert.rejects(newWorktree(site.checkout, "no-such-base", site.target("one"), async () => { waits += 1; }), /no-such-base/u);
  assert.equal(waits, 0);
});

test("a checkout hook sees the same Git environment as with plain Git", async (t) => {
  const site = await repository(t);
  const seen = path.join(site.root, "seen").replaceAll("\\", "/");
  const hook = path.join(site.checkout, ".git", "hooks", "post-checkout");
  await writeFile(hook, `#!/bin/sh\n{ echo "args=$1 $3"; env | grep '^GIT_' | grep -v '^GIT_EXEC_PATH=' | sort; } > "${seen}"\n`);
  await chmod(hook, 0o755);
  site.git("worktree", "add", "--detach", path.join(site.root, "plain"), "main");
  const plain = await readFile(seen, "utf8");
  await newWorktree(site.checkout, "main", site.target("one"));
  assert.equal(await readFile(seen, "utf8"), plain);
});
