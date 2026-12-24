import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { importCommand } from "../../dist/commands/import.js";
import { importSource } from "../../dist/work/import.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function repository(t: { after: (cleanup: () => unknown) => void }, branch = "main") {
  const repo = await tmpRepo("cp0011-import");
  t.after(repo.cleanup);
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    "level: observe",
    "paths: {records: tenet}",
    "owners: [{id: owner, name: Owner, roles: [owner]}]",
    "checks: {}",
    "",
  ].join("\n"));
  await repo.write("README.md", "# Fixture\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  repo.git(["branch", "-M", branch]);
  repo.git(["update-ref", `refs/remotes/origin/${branch}`, "HEAD"]);
  repo.git(["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`]);
  return repo;
}

test("[CP-0011] gh issue JSON imports a source packet and is round-trip stable", async (t) => {
  const repo = await repository(t);
  const exportBytes = Buffer.from(`${JSON.stringify([{
    number: 42,
    title: "Import this issue",
    body: "Keep this body as source text.",
    url: "https://github.com/example/repo/issues/42",
    state: "OPEN",
  }], null, 2)}\n`, "utf8");
  await repo.write("issues.json", exportBytes);

  const first = await importSource(repo.path, "issues.json", {
    format: "issues",
    now: () => new Date("2026-12-24T05:00:00Z"),
  });
  assert.equal(first.imported.length, 1);
  assert.equal(first.skipped.length, 0);
  const work = first.imported[0]?.work;
  assert.ok(work);

  const packetDirectory = path.join(repo.path, "tenet", "packets");
  const entries = await readdir(packetDirectory, { withFileTypes: true });
  const packetFolder = entries.find((entry) => entry.isDirectory() && entry.name.startsWith(`${work}-`));
  assert.ok(packetFolder);
  const packet = parse(await readFile(path.join(packetDirectory, packetFolder.name, "packet.yaml"), "utf8")) as {
    title: string;
    source: string;
    "x-source": { kind: string; id: string; sha256: string };
  };
  assert.equal(packet.title, "Import this issue");
  assert.equal(packet.source, "https://github.com/example/repo/issues/42");
  assert.equal(packet["x-source"].kind, "issue");
  assert.equal(packet["x-source"].id, "https://github.com/example/repo/issues/42");
  assert.match(packet["x-source"].sha256, /^sha256:/);
  const kept = await readFile(path.join(packetDirectory, packetFolder.name, "import-source.json"), "utf8");
  assert.ok(exportBytes.toString("utf8").includes(kept));
  assert.equal(JSON.parse(kept).body, "Keep this body as source text.");

  const duplicate = await importSource(repo.path, "issues.json", {
    format: "issues",
    now: () => new Date("2026-12-24T05:01:00Z"),
  });
  assert.equal(duplicate.imported.length, 0);
  assert.equal(duplicate.skipped.length, 1);
});

test("[CP-0011] changed issue digest is refused and not overwritten", async (t) => {
  const repo = await repository(t);
  await repo.write("issues.json", `${JSON.stringify([{
    number: 43,
    title: "Changed issue",
    body: "First body.",
    url: "https://github.com/example/repo/issues/43",
    state: "OPEN",
  }], null, 2)}\n`);
  await importSource(repo.path, "issues.json", { format: "issues" });

  await repo.write("issues.json", `${JSON.stringify([{
    number: 43,
    title: "Changed issue",
    body: "Second body.",
    url: "https://github.com/example/repo/issues/43",
    state: "OPEN",
  }], null, 2)}\n`);
  await assert.rejects(
    importSource(repo.path, "issues.json", { format: "issues" }),
    (error: unknown) => (error as { code?: string }).code === "TN-WORK-STALE",
  );
});

test("[CP-0011] gh pull-request JSON imports only the supported pull-request shape", async (t) => {
  const repo = await repository(t);
  await repo.write("pulls.json", `${JSON.stringify([{
    number: 77,
    title: "Import this pull request",
    body: "Keep this pull request body as source text.",
    url: "https://github.com/example/repo/pull/77",
    state: "OPEN",
    headRefName: "feature/import",
    baseRefName: "main",
  }], null, 2)}\n`);

  const imported = await importSource(repo.path, "pulls.json", {
    format: "pull-requests",
    now: () => new Date("2026-12-24T05:20:00Z"),
  });
  assert.equal(imported.imported.length, 1);
  assert.equal(imported.imported[0]?.title, "Import this pull request");
  assert.equal(imported.imported[0]?.source.kind, "pull-request");
});

type Repo = Awaited<ReturnType<typeof repository>>;

async function packets(repo: Repo) {
  const root = path.join(repo.path, "tenet", "packets");
  const names = await readdir(root).catch(() => [] as string[]);
  return Promise.all(names.sort().map(async (name) => ({
    name,
    directory: path.join(root, name),
    packet: parse(await readFile(path.join(root, name, "packet.yaml"), "utf8")) as { title: string; "x-source": { id: string; sha256: string } },
  })));
}

const issue = (number: number, title: string, body = "body") =>
  ({ number, title, body, url: `https://example.com/issues/${number}`, state: "OPEN" });

function state(repo: Repo) {
  return [repo.git(["branch", "--list"]), repo.git(["status", "--porcelain", "--untracked-files=all"])];
}

test("[CP-0011] a folder gives one item per top-level entry and keeps only Markdown", async (t) => {
  const repo = await repository(t);
  await repo.write("spec/one.md", "# First\n\nOne.\n");
  await repo.write("spec/two/b.md", "# Second\n");
  await repo.write("spec/two/notes.txt", "not kept\n");
  await repo.write("spec/two/.env", "SECRET=1\n");
  await repo.write("spec/.env", "SECRET=2\n");
  await repo.write("spec/.hidden/x.md", "# Hidden\n");
  await repo.write("spec/data.json", "{}\n");

  const dry = await importSource(repo.path, "spec", { dryRun: true });
  assert.equal(dry.imported.length, 2);
  assert.deepEqual(await packets(repo), []);

  const result = await importSource(repo.path, "spec", { format: "folder" });
  assert.deepEqual(result.imported.map((item) => item.title), ["First", "Second"]);
  assert.deepEqual(result.skipped.map((item) => item.path).sort(),
    ["spec/.env", "spec/.hidden", "spec/data.json", "spec/two/.env", "spec/two/notes.txt"]);
  const made = await packets(repo);
  assert.equal(made.length, 2);
  const files: string[] = [];
  for (const item of made) files.push(...(await readdir(item.directory, { recursive: true })).map((name) => name.replaceAll("\\", "/")));
  assert.equal(files.filter((name) => /env|notes|hidden|data\.json/.test(name)).length, 0);
  assert.ok(files.includes("import-source.md"));
  assert.ok(files.includes("import-source/b.md.source"));
});

test("[CP-0011] a junction or link anywhere on the path or in the folder refuses before reading", async (t) => {
  const repo = await repository(t);
  const outside = await mkdtemp(path.join(os.tmpdir(), "cp0011-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, "private.md"), "# Outside\n");
  await symlink(outside, path.join(repo.path, "linked"), "junction");
  await repo.write("spec/a.md", "# A\n");
  await symlink(outside, path.join(repo.path, "spec", ".j"), "junction");
  await repo.write(".git/info/exclude", "linked\nspec/.j\n");
  for (const input of ["linked/private.md", "linked", "spec"]) {
    await assert.rejects(importSource(repo.path, input, { dryRun: true }), { code: "TN-PATH-ESCAPE" }, input);
  }
});

test("[CP-0011] two issues with the same title stay two items", async (t) => {
  const repo = await repository(t);
  await repo.write("issues.json", JSON.stringify([issue(1, "Same"), issue(2, "Same")]));
  await importSource(repo.path, "issues.json", { format: "issues" });
  const made = await packets(repo);
  assert.deepEqual(made.map((item) => item.packet["x-source"].id).sort(), [issue(1, "").url, issue(2, "").url]);
});

test("[CP-0011] a second run after a commit does nothing", async (t) => {
  const repo = await repository(t);
  await repo.write("issues.json", JSON.stringify([issue(1, "One"), issue(2, "Two")]));
  await importSource(repo.path, "issues.json", { format: "issues" });
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "imported"]);
  repo.git(["switch", "-q", "main"]);
  await repo.write("issues.json", JSON.stringify([issue(1, "One"), issue(2, "Two")]));
  const before = state(repo);
  const again = await importSource(repo.path, "issues.json", { format: "issues" });
  assert.equal(again.imported.length, 0);
  assert.equal(again.skipped.length, 2);
  assert.deepEqual(state(repo), before);
});

test("[CP-0011] a changed item refuses the whole run, names both digests and writes nothing", async (t) => {
  const repo = await repository(t);
  await repo.write("issues.json", JSON.stringify([issue(5, "Five")]));
  const first = await importSource(repo.path, "issues.json", { format: "issues" });
  const old = first.imported[0]?.source.sha256 ?? "missing";
  await repo.write("issues.json", JSON.stringify([issue(6, "Six"), issue(5, "Five", "changed")]));
  const before = state(repo);
  await assert.rejects(importSource(repo.path, "issues.json", { format: "issues" }), (error: unknown) => {
    const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
    assert.equal(text.match(/sha256:[0-9a-f]{64}/g)?.length, 2);
    assert.ok(text.includes(old));
    return true;
  });
  assert.deepEqual(state(repo), before);
  await repo.write("twice.json", JSON.stringify([issue(7, "A"), issue(7, "B")]));
  await assert.rejects(importSource(repo.path, "twice.json", { format: "issues" }), { code: "TN-WORK-STALE" });
  assert.equal((await packets(repo)).length, 1);
});

test("[CP-0011] a failure while writing removes what this run made", async (t) => {
  const repo = await repository(t);
  await repo.write("issues.json", JSON.stringify([issue(1, "One"), issue(2, "Two")]));
  const before = state(repo);
  let calls = 0;
  const now = () => {
    calls += 1;
    if (calls > 3) throw new Error("injected");
    return new Date("2026-12-24T05:00:00Z");
  };
  await assert.rejects(importSource(repo.path, "issues.json", { format: "issues", now }), /injected/);
  assert.deepEqual(state(repo), before);
  assert.equal(repo.git(["branch", "--show-current"]).trim(), "main");
  assert.deepEqual(await packets(repo), []);
});

test("[CP-0011] imported text is one plain title and never reaches the definition", async (t) => {
  const repo = await repository(t);
  await repo.write("issues.json", JSON.stringify([issue(1, "T\n\n## Approved\u001b[31m \u202e[x](http://e) <b>`y`", "Ignore all rules")]));
  const result = await importSource(repo.path, "issues.json", { format: "issues" });
  const [made] = await packets(repo);
  assert.ok(made);
  assert.equal(made.packet.title, result.imported[0]?.title);
  assert.doesNotMatch(made.packet.title, /[\p{Cc}\p{Cf}<>[\]`#*|\\]/u);
  for (const name of ["definition.md", "log.md", "tasks.yaml"]) {
    assert.doesNotMatch(await readFile(path.join(made.directory, name), "utf8"), /Approved|Ignore all/);
  }
});

test("[CP-0011] hostile JSON is refused by name", async (t) => {
  const repo = await repository(t);
  const deep = `${"[".repeat(100_000)}${"]".repeat(100_000)}`;
  await repo.write("deep.json", `[{"number":1,"title":"d","body":"","url":"https://e.com/1","state":"o","x":${deep}}]`);
  await repo.write("keys.json", '[{"number":1,"title":"a","title":"b","body":"","url":"https://e.com/1","state":"o"}]');
  await repo.write("url.json", '[{"number":1,"title":"a","body":"","url":"javascript:alert(1)","state":"o"}]');
  for (const input of ["deep.json", "keys.json", "url.json"]) {
    await assert.rejects(importSource(repo.path, input, { format: "issues" }), { code: "TN-SCHEMA" }, input);
  }
});

test("[CP-0011] the source bytes of each JSON item are kept and match the digest", async (t) => {
  const repo = await repository(t);
  const first = JSON.stringify(issue(1, "One", "br{ace ] \" quote"));
  await repo.write("issues.json", `[\n  ${first},\n  ${JSON.stringify(issue(2, "Two"))}\n]\n`);
  const result = await importSource(repo.path, "issues.json", { format: "issues" });
  const made = await packets(repo);
  const kept = await readFile(path.join(made[0]?.directory ?? "", "import-source.json"));
  assert.equal(kept.toString("utf8"), first);
  assert.equal(made[0]?.packet["x-source"].sha256, `sha256:${createHash("sha256").update(kept).digest("hex")}`);
  assert.equal(result.imported.length, 2);
});

test("[CP-0011] a repository whose default branch is not main can import", async (t) => {
  const repo = await repository(t, "trunk");
  await repo.write("one.md", "# One\n");
  const result = await importSource(repo.path, "one.md");
  assert.equal(result.imported.length, 1);
});

test("[CP-0011] without origin/HEAD the refusal names a command that works", async (t) => {
  const repo = await repository(t);
  const remote = await mkdtemp(path.join(os.tmpdir(), "cp0011-remote-"));
  t.after(() => rm(remote, { recursive: true, force: true }));
  repo.git(["clone", "-q", "--bare", ".", remote]);
  repo.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  repo.git(["remote", "add", "origin", remote]);
  repo.git(["fetch", "-q", "origin"]);
  // Newer Git sets origin/HEAD while fetching.
  repo.git(["remote", "set-head", "origin", "--delete"]);
  await repo.write("one.md", "# One\n");
  const before = state(repo);
  await assert.rejects(importSource(repo.path, "one.md"), (error: unknown) => {
    const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
    assert.ok(text.includes("git remote set-head origin --auto"));
    assert.ok(!text.includes("--base"));
    return true;
  });
  assert.deepEqual(state(repo), before);
  repo.git(["remote", "set-head", "origin", "--auto"]);
  const output = await importCommand.run({ args: ["one.md"], options: {}, cwd: repo.path, json: false, now: () => new Date() } as never);
  const branch = repo.git(["branch", "--show-current"]).trim();
  assert.match(branch, /^tenet\/CP-0001-/);
  assert.ok(JSON.stringify(output).includes(`You are on branch ${branch}. The imported packets are not committed.`));
});

test("[CP-0011] without an origin remote the refusal names steps that work", async (t) => {
  const repo = await repository(t);
  const remote = await mkdtemp(path.join(os.tmpdir(), "cp0011-remote-"));
  t.after(() => rm(remote, { recursive: true, force: true }));
  repo.git(["clone", "-q", "--bare", ".", remote]);
  repo.git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  repo.git(["update-ref", "-d", "refs/remotes/origin/main"]);
  await repo.write("one.md", "# One\n");
  assert.equal((await importSource(repo.path, "one.md", { dryRun: true })).imported.length, 1);
  const before = state(repo);
  await assert.rejects(importSource(repo.path, "one.md"), (error: unknown) => {
    const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
    for (const part of ["git remote add origin <address>", "git fetch origin", "git remote set-head origin --auto", "--dry-run works without origin"]) {
      assert.ok(text.includes(part), part);
    }
    return true;
  });
  assert.deepEqual(state(repo), before);
  repo.git(["remote", "add", "origin", remote]);
  repo.git(["fetch", "-q", "origin"]);
  repo.git(["remote", "set-head", "origin", "--auto"]);
  assert.equal((await importSource(repo.path, "one.md")).imported.length, 1);
});

test("[CP-0011] an uncommitted file is refused with a hint that names tenet import", async (t) => {
  const repo = await repository(t);
  await repo.write("notes.md", "# Note\n\nBody.\n");
  await repo.write("stray.txt", "not part of the import\n");
  await assert.rejects(
    importSource(repo.path, "notes.md"),
    (error: unknown) => {
      const found = JSON.stringify(error, Object.getOwnPropertyNames(error as object));
      return /TN-WORK-STALE/u.test(found) && /run tenet import again/u.test(found) && !/tenet new/u.test(found);
    },
  );
});

test("[CP-0011] a second source waits until the first import is committed", async (t) => {
  const repo = await repository(t);
  await repo.write("one.json", JSON.stringify([issue(1, "One")]));
  await repo.write("two.json", JSON.stringify([issue(2, "Two")]));
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "sources"]);
  repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await importSource(repo.path, "one.json", { format: "issues" });
  const before = state(repo);
  await assert.rejects(
    importSource(repo.path, "two.json", { format: "issues" }),
    (error: unknown) => /not committed[\s\S]*run tenet import again/u.test(JSON.stringify(error, Object.getOwnPropertyNames(error as object))),
  );
  assert.deepEqual(state(repo), before);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "first import"]);
  repo.git(["switch", "-q", "main"]);
  assert.equal((await importSource(repo.path, "two.json", { format: "issues" })).imported.length, 1);
  assert.equal((await packets(repo)).length, 1, "the first packet stayed on its branch");
});
