import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { makeUpgradeCommand } from "../../dist/commands/upgrade.js";
import { init } from "../../dist/install/init.js";
import { sha256Bytes } from "../../dist/install/manifest.js";
import { upgrade } from "../../dist/install/upgrade.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const packageName = "@vedprakash-m/tenet";

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
  const repo = await tmpRepo("upgrade-same-version");
  t.after(repo.cleanup);
  await repo.write("README.md", "# Fixture\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  const options = { cwd: repo.path, yes: true, offline: true, environment: { registry: { package: packageName } } };
  await init(options);
  return { repo, options };
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const visit = async (directory: string, relative = "") => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filename, name);
      else if (entry.isFile()) files[name] = (await readFile(filename)).toString("base64");
    }
  };
  await visit(root);
  return files;
}

test("[AB-1] same-version offline upgrade refuses a different local package before any file is changed", async (t) => {
  const { repo, options } = await fixture(t);
  const lock = path.join(repo.path, "tenet.lock");
  const manifest = path.join(repo.path, ".tenet", "manifest.json");
  const previous = JSON.parse(await readFile(lock, "utf8")) as Record<string, unknown>;
  assert.equal(previous["x-integrity-source"], "local");
  previous.integrity = `sha512-${"B".repeat(86)}==`;
  await writeFile(lock, JSON.stringify(previous, null, 2) + "\n");
  const managed = JSON.parse(await readFile(manifest, "utf8")) as { created: Array<{ path: string; sha256: string }> };
  const entry = managed.created.find((item) => item.path === "tenet.lock");
  assert.ok(entry);
  entry.sha256 = sha256Bytes(await readFile(lock));
  await writeFile(manifest, JSON.stringify(managed, null, 2) + "\n");

  const revision = repo.git(["rev-parse", "HEAD"]).trim();
  const copy = "tenet/blessed/intent/requirements.md";
  const body = "- R-1 Retry once. {origin: observed; cites: src/retry.ts:1}\n";
  await repo.write("tenet/intent.md", [
    "---", "tenet: {spec: 1, doc: intent, level: L1}",
    `sections: {requirements: {state: blessed, digest: "sha256:copy", blessed_digest: "sha256:copy", blessed_at_rev: "${revision}", blessed_copy: "${copy}", anchors: {"src/retry.ts:1": "sha256:9a74cf030d03b1a7ce2bb020957fe891795bd801afad57ba43ed64776d2afced"}, flags: []}}`,
    "---", "## Requirements", body,
  ].join("\n"));
  await repo.write(copy, body);
  await repo.write(copy + ".anchors.json", '{"src/retry.ts:1":"export const retries = 1;"}\n');
  const refreshed = path.join(repo.path, ".agent-notes", "refreshed-kit");
  await cp(path.resolve("kit"), refreshed, { recursive: true });
  await writeFile(path.join(refreshed, "schemas", "results", "same-version-refresh.json"), '{"type":"object"}\n');
  const before = await snapshot(repo.path);

  await assert.rejects(upgrade({ ...options, environment: { ...options.environment, kitPath: refreshed } }),
    (error: unknown) => {
      const failure = error as { code?: string; finding?: { code?: string; file?: string; message?: string; fix?: string } };
      assert.equal(failure.code, "TN-LOCK-INVALID");
      assert.equal(failure.finding?.file, "tenet.lock");
      assert.match(failure.finding?.message ?? "", /installed package integrity.*does not match/i);
      assert.match(failure.finding?.fix ?? "", /restore.*package.*match/i);
      return true;
    });
  assert.deepEqual(await snapshot(repo.path), before);
});

test("[AB-2] same-version offline upgrade refreshes a pristine kit pin when the installed package matches", async (t) => {
  const { repo, options } = await fixture(t);
  const lock = path.join(repo.path, "tenet.lock");
  const before = JSON.parse(await readFile(lock, "utf8")) as Record<string, unknown>;
  const refreshed = path.join(repo.path, ".agent-notes", "refreshed-kit");
  await cp(path.resolve("kit"), refreshed, { recursive: true });
  await writeFile(path.join(refreshed, "schemas", "results", "same-version-refresh.json"), '{"type":"object"}\n');
  const upgraded = await upgrade({ ...options, environment: { ...options.environment, kitPath: refreshed } });
  assert.ok(upgraded.changed.some(({ path: filename }) => filename === "tenet.lock"));
  const after = JSON.parse(await readFile(lock, "utf8")) as Record<string, unknown>;
  assert.equal(after.integrity, before.integrity);
  assert.notEqual(after.kit_sha256, before.kit_sha256);
});

test("[AB-3] same-version upgrade refuses an unreadable lock before changing files", async (t) => {
  const { repo, options } = await fixture(t);
  await repo.write("tenet.lock", "{ broken\n");
  const before = await snapshot(repo.path);
  await assert.rejects(upgrade(options), (error: unknown) => {
    const failure = error as { code?: string; finding?: { file?: string; message?: string } };
    assert.equal(failure.code, "TN-LOCK-INVALID");
    assert.equal(failure.finding?.file, "tenet.lock");
    assert.match(failure.finding?.message ?? "", /could not be read/i);
    return true;
  });
  assert.deepEqual(await snapshot(repo.path), before);
});

test("upgrade warns when it leaves an edited lock naming another version", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "tenet-upgrade-warn-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "tenet.lock"), JSON.stringify({ version: "0.4.4" }));
  let errors = "";
  const command = makeUpgradeCommand({ upgrade: async () => ({ from: "0.4.5", to: "0.4.5", changed: [] }) });
  await command.run({
    cwd: directory, args: [], options: {}, offline: true, json: true,
    stdout: { write: () => true }, stderr: { write: (text: string) => { errors += text; return true; } },
  } as never);
  assert.match(errors, /tenet\.lock still names 0\.4\.4/u);
});
