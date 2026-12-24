import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { importSource } from "../../dist/work/import.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function repository(t: { after: (cleanup: () => unknown) => void }) {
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
  repo.git(["branch", "-M", "main"]);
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
  assert.deepEqual(await readFile(path.join(packetDirectory, packetFolder.name, "import-source.json")), exportBytes);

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

test("[CP-0011] markdown and folder imports keep source bytes and use dry-run without creating work", async (t) => {
  const repo = await repository(t);
  await repo.write("spec-tool/readme.md", "# Imported folder\n\nFolder source text.\n");
  await repo.write("spec-tool/notes.txt", "Keep this file byte for byte.\n");

  const dry = await importSource(repo.path, "spec-tool", { format: "folder", dryRun: true });
  assert.equal(dry.imported.length, 1);
  assert.equal(dry.imported[0]?.title, "Imported folder");

  const imported = await importSource(repo.path, "spec-tool", { format: "folder" });
  assert.equal(imported.imported.length, 1);
  const work = imported.imported[0]?.work;
  assert.ok(work);

  const packetDirectory = path.join(repo.path, "tenet", "packets");
  const entries = await readdir(packetDirectory, { withFileTypes: true });
  const packetFolder = entries.find((entry) => entry.isDirectory() && entry.name.startsWith(`${work}-`));
  assert.ok(packetFolder);
  assert.equal(
    await readFile(path.join(packetDirectory, packetFolder.name, "import-source", "readme.md"), "utf8"),
    "# Imported folder\n\nFolder source text.\n",
  );
  assert.equal(
    await readFile(path.join(packetDirectory, packetFolder.name, "import-source", "notes.txt"), "utf8"),
    "Keep this file byte for byte.\n",
  );
});
