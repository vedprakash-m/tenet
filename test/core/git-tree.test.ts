import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { writeRefFiles } from "../../dist/core/git.js";
import { tmpRepo, type TemporaryRepository } from "../helpers/tmpRepo.ts";

const ref = "refs/tenet/records";
type Entry = [mode: string, oid: string];

/** Names that sort differently as files and as folders, and names a shell or an index could mangle. */
const names = ["a", "a.txt", "a-b", "a0", "a b", "ünï", "a+b", "#x", "'q'", "[x]", "-lead", "z"];

function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 16) % limit;
  };
}

/** A file wins over a folder of the same name. */
function settle(files: Map<string, Entry>): Map<string, Entry> {
  return new Map([...files].filter(([name]) => {
    const parts = name.split("/");
    return !parts.slice(1).some((_, index) => files.has(parts.slice(0, index + 1).join("/")));
  }));
}

/** The tree Git itself writes for these files, through a throwaway index. */
function writeTree(repo: TemporaryRepository, files: Map<string, Entry>): string {
  const index = path.join(repo.path, ".git", "oracle-index");
  const run = (args: string[], input?: string) => {
    const child = spawnSync("git", args, { cwd: repo.path, input, encoding: "utf8",
      env: { ...process.env, GIT_INDEX_FILE: index }, windowsHide: true });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  };
  run(["read-tree", "--empty"]);
  run(["update-index", "-z", "--index-info"], [...files].map(([name, [mode, oid]]) => `${mode} ${oid}\t${name}\0`).join(""));
  return run(["write-tree"]);
}

function listed(repo: TemporaryRepository, commit: string): Map<string, Entry> {
  return new Map(repo.git(["ls-tree", "-r", "-z", "--full-tree", commit]).split("\0").filter(Boolean).map((line) => {
    const [meta, name] = line.split("\t") as [string, string];
    const [mode, , oid] = meta.split(" ") as [string, string, string];
    return [name, [mode, oid]];
  }));
}

test("every write gives the tree Git writes for the same files", async (t) => {
  for (const seed of [1, 2]) {
    const repo = await tmpRepo(`tree-oracle-${seed}`);
    t.after(() => repo.cleanup());
    const next = random(seed);
    const name = () => Array.from({ length: 1 + next(4) }, () => names[next(names.length)]).join("/");
    const blob = (text: string) => repo.git(["hash-object", "-w", "--stdin"], text).trim();
    repo.git(["commit", "--allow-empty", "-qm", "root"]);
    const first = repo.git(["rev-parse", "HEAD"]).trim();
    // What the writer does not write itself, it has to keep: executables, links and submodules.
    let files = new Map<string, Entry>([["kept/run.sh", ["100755", blob("run")]], ["kept/link", ["120000", blob("run.sh")]],
      ["kept/sub", ["160000", first]], ["other/deep/er/file", ["100644", blob("deep")]]]);
    repo.git(["update-ref", ref, repo.git(["commit-tree", writeTree(repo, files), "-m", "start"]).trim()]);
    for (let step = 0; step < 6; step += 1) {
      if (step % 3 === 2) {
        // Somebody else's commit removes files, emptying folders.
        files = new Map([...files].filter(() => next(3) > 0));
        repo.git(["update-ref", ref, repo.git(["commit-tree", writeTree(repo, files), "-p", ref, "-m", "remove"]).trim()]);
      }
      const added: Record<string, string> = {};
      for (let count = 1 + next(5); count > 0; count -= 1) added[name()] = `value ${seed} ${step} ${count}`;
      // Half the time, also aim at what is there: replace a file, put a file where a folder is, and the reverse.
      const there = [...files.keys()];
      if (there.length && next(2)) {
        const hit = there[next(there.length)]!;
        const parts = hit.split("/");
        const aim = [hit, parts.slice(0, -1).join("/") || hit, `${hit}/under`][next(3)]!;
        added[aim] = `aimed ${seed} ${step}`;
      }
      // A file that would replace a folder or sit under a file is refused; the rest of the step is then written.
      const merged = new Map(files);
      const accepted: Record<string, string> = {};
      for (const [key, text] of Object.entries(added)) {
        const tried = new Map(merged).set(key, ["100644", blob(text)]);
        if (settle(tried).size !== tried.size) continue;
        merged.set(key, ["100644", blob(text)]);
        accepted[key] = text;
      }
      if (Object.keys(accepted).length < Object.keys(added).length) {
        const before = repo.git(["rev-parse", ref]).trim();
        await assert.rejects(writeRefFiles(ref, added, "step", { cwd: repo.path }), /folder|under the file/u);
        assert.equal(repo.git(["rev-parse", ref]).trim(), before);
      }
      files = merged;
      const commit = await writeRefFiles(ref, accepted, "step", { cwd: repo.path });
      assert.equal(repo.git(["rev-parse", `${commit}^{tree}`]).trim(), writeTree(repo, files), `seed ${seed} step ${step}`);
      assert.deepEqual(listed(repo, commit), new Map([...files].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))));
    }
    await rm(path.join(repo.path, ".git", "oracle-index"), { force: true });
  }
});

/** A records tree as `merges` merged pull requests leave it, made in one go. */
function history(repo: TemporaryRepository, merges: number): void {
  const paths = Array.from({ length: merges }, (_, index) => {
    const id = index.toString(16).padStart(16, "0");
    return [`proof/pr-${index}/${id}/1-1.json`, `proof/pr-${index}/latest`, `observations/pr-${index}/${id}.json`,
      `works/pr-${index}/events/${id}.json`, `decisions/${id}.json`];
  }).flat();
  const body = paths.map((name) => `M 100644 inline ${name}\ndata 2\n{}\n`).join("");
  repo.git(["fast-import", "--quiet"],
    `commit ${ref}\ncommitter T <t@example.invalid> 0 +0000\ndata 7\nhistory\n${body}\n`);
}

test("one append starts the same few Git processes at 2 merges and at 280", async (t) => {
  const processes: number[] = [];
  for (const merges of [2, 280]) {
    const repo = await tmpRepo(`tree-count-${merges}`);
    t.after(() => repo.cleanup());
    repo.git(["commit", "--allow-empty", "-qm", "root"]);
    history(repo, merges);
    let count = 0;
    await writeRefFiles(ref, { "proof/pr-1/abc/2-1.json": "{}\n" }, "append", { cwd: repo.path, onStderr: () => { count += 1; } });
    processes.push(count);
  }
  assert.equal(processes[1], processes[0]);
  assert.ok(processes[1]! <= 14, `${processes[1]} processes`);
});

test("a write from a folder inside the project keeps every earlier record", async (t) => {
  const repo = await tmpRepo("tree-subfolder");
  t.after(() => repo.cleanup());
  await repo.write("inner/file", "x");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "root"]);
  await writeRefFiles(ref, { "proof/one.json": "1" }, "one", { cwd: repo.path });
  const commit = await writeRefFiles(ref, { "proof/two.json": "2" }, "two", { cwd: path.join(repo.path, "inner") });
  assert.deepEqual([...listed(repo, commit).keys()], ["inner/file", "proof/one.json", "proof/two.json"]);
});

test("a path with an empty or dot segment is refused and nothing is written", async (t) => {
  const repo = await tmpRepo("tree-segments");
  t.after(() => repo.cleanup());
  repo.git(["commit", "--allow-empty", "-qm", "root"]);
  for (const name of ["a//b", "a/", "./a", "a/./b", "."]) {
    await assert.rejects(writeRefFiles(ref, { [name]: "x" }, "bad", { cwd: repo.path }), /invalid ref path/u, name);
  }
  assert.throws(() => repo.git(["rev-parse", "--verify", ref]));
});

test("a file that would replace a folder or sit under a file is refused, not dropped", async (t) => {
  const repo = await tmpRepo("tree-collide");
  t.after(() => repo.cleanup());
  repo.git(["commit", "--allow-empty", "-qm", "root"]);
  const start = await writeRefFiles(ref, { "a/b": "1", "c": "2" }, "start", { cwd: repo.path });
  for (const files of [{ a: "x" }, { "c/d": "x" }, { e: "x", "e/f": "y" }]) {
    await assert.rejects(writeRefFiles(ref, files as Record<string, string>, "bad", { cwd: repo.path }), /folder|under the file/u);
  }
  assert.equal(repo.git(["rev-parse", ref]).trim(), start);
});

test("two creators of a new ref do not overwrite each other", async (t) => {
  const repo = await tmpRepo("tree-create");
  t.after(() => repo.cleanup());
  repo.git(["commit", "--allow-empty", "-qm", "root"]);
  let other: string | undefined;
  await assert.rejects(writeRefFiles(ref, { mine: "1" }, "mine", { cwd: repo.path, onStderr: () => {
    if (other) return;
    other = repo.git(["rev-parse", "HEAD"]).trim();
    repo.git(["update-ref", ref, other]);
  } }));
  assert.equal(repo.git(["rev-parse", ref]).trim(), other);
});

test("a name with a newline is kept", async (t) => {
  const repo = await tmpRepo("tree-newline");
  t.after(() => repo.cleanup());
  const blob = repo.git(["hash-object", "-w", "--stdin"], "x").trim();
  const tree = repo.git(["mktree", "-z"], `100644 blob ${blob}\tline\nbreak\0`).trim();
  repo.git(["update-ref", ref, repo.git(["commit-tree", tree, "-m", "start"]).trim()]);
  const commit = await writeRefFiles(ref, { other: "y" }, "add", { cwd: repo.path });
  assert.deepEqual([...listed(repo, commit).keys()], ["line\nbreak", "other"]);
});
