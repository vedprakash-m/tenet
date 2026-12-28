import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { parseCopilotOutput } from "../../runner/dist/adapters/copilot-cli.js";
import { claudeChangedOutputs, claudeWorktreeSnapshot } from "../../runner/dist/adapters/claude-code.js";
import { clearIgnored, clearStep, refuseIgnored, workingDelta, workingSnapshot } from "../../runner/dist/runner.js";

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

test("a Git setting cannot hide a changed rule or a changed file", async (t) => {
  for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
    const { repo, step, has } = await project(t);
    const result = await step(async () => {
      repo.git(["update-index", flag, ".gitignore", "src/a.ts"]);
      await repo.write(".gitignore", "dist/\n*.log\n.env\n.tenet/*\nhidden.txt\n");
      await repo.write("hidden.txt", "x");
      await repo.write("src/a.ts", "changed\n");
    });
    assert.deepEqual(result, { cleared: [], left: [".gitignore", "hidden.txt", "src/a.ts"] }, flag);
    assert.equal(await has("hidden.txt"), true);
  }
});

test("an unchanged rule file is not listed as changed", async (t) => {
  const { repo } = await project(t);
  const now = await workingSnapshot(repo.path);
  assert.deepEqual([...now.files.keys()], []);
  // State saved by an earlier version holds no such list, and still resumes.
  const { read: _read, ...earlier } = now;
  assert.deepEqual(await workingDelta(repo.path, earlier, now), []);
});

test("a file that already carried such a setting does not stop a step", async (t) => {
  const { repo, step } = await project(t);
  repo.git(["update-index", "--skip-worktree", "src/a.ts", ".gitignore"]);
  await rm(path.join(repo.path, "src", "a.ts"));
  assert.deepEqual(await step(() => repo.write("dist/out.js", "x")), { cleared: ["dist/"], left: [] });
});

test("build output is deleted for every agent host, and only a host that lists its own claims can claim it", async (t) => {
  const listed = ["src/a.ts", "dist/out.js"];
  const receipts = (root: string) => Promise.all(listed.map(async (name) =>
    `${name}@sha256:${createHash("sha256").update(await readFile(path.join(root, name))).digest("hex")}`));
  const hosts = {
    copilot: async (root: string) => parseCopilotOutput(JSON.stringify({ type: "result", exitCode: 0,
      usage: { codeChanges: { filesModified: listed } } }), 0, root).output,
    claude: async (root: string, before: Awaited<ReturnType<typeof claudeWorktreeSnapshot>>) =>
      ({ outputs: await claudeChangedOutputs(root, before), outputs_collected: true }),
    unlisted: async (root: string) => ({ outputs: (await receipts(root)).slice(0, 1) }),
    claimed: async (root: string) => ({ outputs: await receipts(root) }),
  };
  for (const [name, collect] of Object.entries(hosts)) {
    const { repo, has } = await project(t);
    const before = await workingSnapshot(repo.path);
    const seen = await claudeWorktreeSnapshot(repo.path);
    await repo.write("src/a.ts", "b\n");
    await repo.write("dist/out.js", "x");
    const settled = clearStep(repo.path, before, await collect(repo.path, seen));
    if (name === "claimed") {
      await assert.rejects(settled, /Git ignores it/);
      continue;
    }
    assert.deepEqual((await settled).map((receipt) => receipt.split("@")[0]), ["src/a.ts"], name);
    assert.equal(await has("dist"), false, name);
    assert.deepEqual(await workingDelta(repo.path, before, await workingSnapshot(repo.path)), ["src/a.ts"], name);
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
