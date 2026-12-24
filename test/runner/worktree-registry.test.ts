import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const module = pathToFileURL(path.resolve("runner/dist/worktrees.js")).href;

/** One runner process of its own, so what holds it back cannot be anything kept in memory. */
function runner(script: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e",
      `import { listWorktrees, newWorktree } from ${JSON.stringify(module)};\n${script}`], { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

for (const second of ["add", "list"] as const) {
  test(`a second runner's worktree ${second} waits while the first one registers`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "tenet-registry-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const checkout = path.join(root, "checkout");
    await mkdir(checkout);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "root");
    // While the first add registers, its ref hook leaves a registration as Git has it halfway through writing one.
    const [inside, started] = ["inside", "started"].map((name) => path.join(root, name).replaceAll("\\", "/"));
    const half = `${checkout.replaceAll("\\", "/")}/.git/worktrees/half`;
    const hook = path.join(checkout, ".git", "hooks", "reference-transaction");
    await writeFile(hook, `#!/bin/sh
if mkdir "${inside}" 2>/dev/null; then
  mkdir -p "${half}"
  echo "${inside}/gone/.git" > "${half}/gitdir"
  echo "ref: refs/heads/main" > "${half}/HEAD"
  : > "${half}/commondir"
  i=0; while [ ! -f "${started}" ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done
  sleep 5
  rm -rf "${half}"
fi
`);
    await chmod(hook, 0o755);
    const add = (name: string) => `await newWorktree(${JSON.stringify(checkout)}, "main", ${JSON.stringify(
      path.join(checkout, ".tenet", "runs", "new", name, "worktree"))});`;

    const first = runner(add("first"));
    while (!existsSync(inside!)) await new Promise((resolve) => setTimeout(resolve, 50));
    const next = runner(`(await import("node:fs")).writeFileSync(${JSON.stringify(started)}, "");\n` +
      (second === "add" ? add("second") : `await listWorktrees(${JSON.stringify(checkout)});`));

    for (const result of await Promise.all([first, next])) assert.equal(result.code, 0, result.stderr);
  });
}

test("a claim left by a runner that died does not block the next one", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-registry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "root"], { cwd: root });
  const claims = path.join(root, ".git", "tenet-runner-claims");
  const state = pathToFileURL(path.resolve("runner/dist/state.js")).href;
  const died = await runner(`const { withReservationStateLock } = await import(${JSON.stringify(state)});\n` +
    `await withReservationStateLock(${JSON.stringify(root)}, "git-worktree", async () => process.exit(0), ` +
    `{ claims: ${JSON.stringify(claims)}, waitMs: 1000 });`);
  assert.equal(died.code, 0, died.stderr);
  assert.equal((await readdir(claims)).length, 1, "the dead runner left its claim");
  const next = await runner(`await listWorktrees(${JSON.stringify(root)});`);
  assert.equal(next.code, 0, next.stderr);
  assert.deepEqual(await readdir(claims), []);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const slashed = (value: string) => value.replaceAll("\\", "/");

/** A repository whose first checkout hook waits for a `release` file; every run adds a line to `runs`. */
async function hooked(t: { after: (cleanup: () => unknown) => void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-fill-"));
  const release = path.join(root, "release");
  const started: Array<Promise<unknown>> = [];
  t.after(async () => {
    writeFileSync(release, "");
    await Promise.all(started);
    await pause(2000);
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  });
  const checkout = path.join(root, "checkout");
  await mkdir(checkout);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  await writeFile(path.join(checkout, "file"), "content\n");
  git("add", "file");
  git("-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "root");
  const [inside, runs] = [path.join(root, "inside"), path.join(root, "runs")];
  const hook = path.join(checkout, ".git", "hooks", "post-checkout");
  await writeFile(hook, `#!/bin/sh
echo "$1 $3 [\${GIT_DIR-unset}]" >> "${slashed(runs)}"
if mkdir "${slashed(inside)}" 2>/dev/null; then
  i=0; while [ ! -f "${slashed(release)}" ] && [ $i -lt 3000 ]; do sleep 0.1; i=$((i+1)); done
fi
`);
  await chmod(hook, 0o755);
  const target = (name: string) => path.join(checkout, ".tenet", "runs", "new", name, "worktree");
  const call = (name: string) =>
    `await newWorktree(${JSON.stringify(checkout)}, "main", ${JSON.stringify(target(name))});`;
  const waitFor = async (file: string) => { while (!existsSync(file)) await pause(100); };
  const run = (name: string) => {
    const result = runner(call(name));
    started.push(result);
    return result;
  };
  return { checkout, inside, release, runs, target, call, run, waitFor,
    hookRuns: () => readFileSync(runs, "utf8").trim().split("\n") };
}

test("a checkout hook that never ends does not delay a second runner", async (t) => {
  const site = await hooked(t);
  const first = site.run("first");
  await site.waitFor(site.inside);
  const second = await Promise.race([site.run("second"), pause(120_000).then(() => null)]);
  assert.ok(second, "the second runner waited for the first one's hook");
  assert.equal(second.code, 0, second.stderr);
  assert.equal(readFileSync(path.join(site.target("second"), "file"), "utf8"), "content\n");
  writeFileSync(site.release, "");
  assert.equal((await first).code, 0);
  // As `git worktree add` runs it: from the null object, as a branch checkout, without GIT_DIR.
  assert.deepEqual(site.hookRuns(), Array(2).fill(`${"0".repeat(40)} 1 [unset]`));
});

test("a folder left unfinished by a killed runner is not handed on as ready", async (t) => {
  const site = await hooked(t);
  const script = `import { newWorktree } from ${JSON.stringify(module)};\n${site.call("one")}`;
  const killed = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore", windowsHide: true });
  await site.waitFor(site.inside);
  killed.kill("SIGKILL");
  await new Promise((resolve) => killed.once("close", resolve));
  const again = await site.run("one");
  if (again.code === 0) assert.equal(site.hookRuns().length, 2, "handed on without being filled again");
  else assert.match(again.stderr, /TN-RUNNER-BUSY/u);
  writeFileSync(site.release, "");
  await pause(3000);
  const last = await site.run("one");
  assert.equal(last.code, 0, last.stderr);
  assert.equal(readFileSync(path.join(site.target("one"), "file"), "utf8"), "content\n");
  assert.equal(existsSync(`${site.target("one")}.unfinished`), false);
});

test("a dead runner's claim stands while the Git process it started is alive", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tenet-claim-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { cleanStateClaims } = await import(pathToFileURL(path.resolve("runner/dist/state.js")).href);
  const { captureProcessIdentity } = await import(pathToFileURL(path.resolve("runner/dist/process.js")).href);
  const gone = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { windowsHide: true });
  const identity = await captureProcessIdentity(gone.pid!, "node", root, false, false);
  gone.kill("SIGKILL");
  await new Promise((resolve) => gone.once("close", resolve));
  const claim = path.join(root, "one.json");
  await writeFile(claim, JSON.stringify({ work: "git-worktree", identity, claim_id: "one", ticket: 1 }));
  await writeFile(path.join(root, `one.${process.pid}.child`), JSON.stringify({ pid: process.pid }));
  assert.equal((await cleanStateClaims(root, root)).length, 1);
  await rm(path.join(root, `one.${process.pid}.child`));
  await writeFile(path.join(root, `one.${gone.pid}.child`), JSON.stringify({ pid: gone.pid }));
  assert.deepEqual(await cleanStateClaims(root, root), []);
  assert.deepEqual(await readdir(root), []);
});
