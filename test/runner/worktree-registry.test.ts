import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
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
    // While the first add runs, the hook leaves a registration as Git has it halfway through writing one.
    const [inside, started] = ["inside", "started"].map((name) => path.join(root, name).replaceAll("\\", "/"));
    const half = `${checkout.replaceAll("\\", "/")}/.git/worktrees/half`;
    const hook = path.join(checkout, ".git", "hooks", "post-checkout");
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
