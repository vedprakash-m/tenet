import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { makeInitCommand } from "../../dist/commands/init.js";
import { init } from "../../dist/install/init.js";
import { localIntegrityWarning } from "../../dist/install/integrity.js";
import { preflight } from "../../dist/install/preflight.js";
import { remove } from "../../dist/install/remove.js";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const packageName = "@vedprakash-m/tenet";
const fixtureIntegrity = async () => ({
  customRegistry: false,
  release: {
    package: packageName,
    version: packageVersion,
    integrity: `sha512-${"A".repeat(86)}==`,
    warning: localIntegrityWarning(packageName, packageVersion, true),
  },
});

async function fixture(t: { after: (cleanup: () => Promise<void> | void) => void }) {
  const repo = await tmpRepo("init-local-keys");
  t.after(repo.cleanup);
  const profile = await mkdtemp(path.join(path.dirname(repo.path), "init-local-profile-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const oldProfile = process.env.USERPROFILE;
  const oldAppData = process.env.APPDATA;
  process.env.USERPROFILE = profile;
  process.env.APPDATA = profile;
  t.after(() => {
    if (oldProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = oldProfile;
    if (oldAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = oldAppData;
  });
  await repo.write("package.json", '{"scripts":{"test":"node --test"}}\n');
  repo.git(["add", "package.json"]);
  repo.git(["commit", "-qm", "fixture"]);
  const environment = { platform: "win32", windowsCommandShimRequired: ["cursor", "vscode"] };
  // Runs after every prompt about local settings and before the final plan.
  const during: { change?: () => Promise<void>; detectHosts?: boolean; localHostsFlag?: boolean } = {};
  const command = makeInitCommand({
    terminal: true,
    integrity: async () => {
      await during.change?.();
      return fixtureIntegrity();
    },
    preflight: (options) => {
      options.environment = environment;
      return preflight(options);
    },
    init: (options, integrity) => init({ ...options, environment }, integrity),
  });
  const run = async (interactive = false, input = ["y\n", "y\n"], localHosts = true, codes: string[] = [], force = false) => {
    let stdout = "";
    let stderr = "";
    const outcome = await command.run?.({
      args: [],
      options: {
        ...(interactive ? {} : { "--yes": true, ...(localHosts ? { "--local-hosts": true } : {}) }),
        ...(during.detectHosts ? {} : { "--host": ["cursor", "vscode"] }),
        ...(during.localHostsFlag ? { "--local-hosts": true } : {}),
        ...(force ? { "--force": true } : {}),
      },
      cwd: repo.path,
      stdin: Readable.from(input),
      stdout: { write: (value) => { stdout += String(value); } },
      stderr: { write: (value) => { stderr += String(value); } },
      now: () => new Date("2026-12-23T02:30:00Z"),
      json: false,
      quiet: false,
      verbose: false,
      offline: true,
    });
    assert.deepEqual(outcome?.findings.map(({ code }) => code), codes);
    return { stdout, stderr };
  };
  const vscode = path.join(profile, "Code", "User", "mcp.json");
  const cursor = path.join(profile, "Cursor", "User", "mcp.json");
  const driftVscode = () => rm(vscode);
  return { run, during, vscode, cursor, driftVscode, repo, environment };
}

test("[AB-1] repeat init omits unchanged local MCP keys from its edit list", async (t) => {
  const setup = await fixture(t);
  const first = await setup.run();
  assert.match(first.stdout, /Will edit locally \(outside repository\):/);
  assert.match(first.stdout, /cursor:/);
  assert.match(first.stdout, /vscode:/);
  const repeat = await setup.run();
  assert.doesNotMatch(repeat.stdout, /Will edit locally \(outside repository\):/);
  assert.doesNotMatch(repeat.stdout, /cursor:|vscode:/);
  assert.match(repeat.stdout, /Set up Tenet \(already current\)/);
});

test("[AB-2] repeat init lists only local MCP keys that will change", async (t) => {
  const setup = await fixture(t);
  await setup.run();
  await setup.driftVscode();
  const repeat = await setup.run();
  assert.match(repeat.stdout, /Will edit locally \(outside repository\):/);
  assert.match(repeat.stdout, /vscode:/);
  assert.doesNotMatch(repeat.stdout, /cursor:/);
});

test("[AB-3] interactive repeat init omits matching local MCP keys and skips an empty prompt", async (t) => {
  const setup = await fixture(t);
  await setup.run();
  const repeat = await setup.run(true);
  assert.doesNotMatch(repeat.stdout, /Will edit locally \(outside repository\):/);
  assert.doesNotMatch(repeat.stdout, /Edit local host settings outside the repository\?/);
  await setup.driftVscode();
  const drifted = await setup.run(true);
  assert.match(drifted.stdout, /Will edit locally \(outside repository\):/);
  assert.match(drifted.stdout, /vscode:/);
  assert.doesNotMatch(drifted.stdout, /cursor:/);
  assert.match(drifted.stdout, /Edit local host settings outside the repository\?/);
});

test("[AB-4] invalid local settings do not fail repeat init without consent to edit them", async (t) => {
  const setup = await fixture(t);
  await setup.run(false, undefined, false);
  await mkdir(path.dirname(setup.vscode), { recursive: true });
  await writeFile(setup.vscode, '{"servers": { // half edited\n');
  const repeat = await setup.run(true, ["n\n", "y\n"]);
  assert.match(repeat.stdout, /Edit local host settings outside the repository\?/);
  assert.match(repeat.stdout, /No local host settings changed/);
  assert.equal(await readFile(setup.vscode, "utf8"), '{"servers": { // half edited\n');
});

test("[AB-5] skipped unchanged local consent preserves ownership for remove", async (t) => {
  const setup = await fixture(t);
  await setup.run();
  await setup.run(true);
  const manifest = JSON.parse(await readFile(
    path.join(setup.repo.path, ".tenet", "manifest.local.json"),
    "utf8",
  )) as { keys: Array<{ host: string }> };
  assert.deepEqual(manifest.keys.map(({ host }) => host).sort(), ["cursor", "vscode"]);
  const result = await remove({ cwd: setup.repo.path, environment: setup.environment });
  assert.ok(result.removed.some(({ path: filename }) =>
    filename.replaceAll("\\", "/") === setup.vscode.replaceAll("\\", "/")));
  assert.ok(result.removed.some(({ path: filename }) =>
    filename.replaceAll("\\", "/") === setup.cursor.replaceAll("\\", "/")));
  await assert.rejects(readFile(setup.vscode), { code: "ENOENT" });
  await assert.rejects(readFile(setup.cursor), { code: "ENOENT" });
});

test("[AB-6] forced init refuses to edit a matching local setting that changed after its unlisted preview", async (t) => {
  const setup = await fixture(t);
  await setup.run();
  const lock = await readFile(path.join(setup.repo.path, "tenet.lock"), "utf8");
  const theirs = '{"servers":{"tenet":{"command":"their-own"}}}\n';
  setup.during.change = () => writeFile(setup.vscode, theirs);
  const repeat = await setup.run(true, ["y\n"], true, ["TN-INIT-EXISTS"], true);
  assert.doesNotMatch(repeat.stdout, /Will edit locally \(outside repository\):/);
  assert.equal(await readFile(setup.vscode, "utf8"), theirs);
  assert.equal(await readFile(path.join(setup.repo.path, "tenet.lock"), "utf8"), lock);
});

test("[AB-7] with --force, consent to one listed local setting does not cover an unlisted one that changed", async (t) => {
  const setup = await fixture(t);
  await setup.run();
  await setup.driftVscode();
  const theirs = '{"mcpServers":{"tenet":{"command":"their-own"}}}\n';
  setup.during.change = () => writeFile(setup.cursor, theirs);
  const repeat = await setup.run(true, ["y\n", "y\n"], true, ["TN-INIT-EXISTS"], true);
  assert.match(repeat.stdout, /vscode:/);
  assert.doesNotMatch(repeat.stdout, /cursor:/);
  assert.equal(await readFile(setup.cursor, "utf8"), theirs);
  await assert.rejects(readFile(setup.vscode), { code: "ENOENT" });
});

test("[AB-8] consent does not cover a host that appears after the preview", async (t) => {
  const setup = await fixture(t);
  setup.during.detectHosts = true;
  await mkdir(path.join(setup.repo.path, ".cursor"));
  setup.during.change = async () => { await mkdir(path.join(setup.repo.path, ".vscode")); };
  const result = await setup.run(true, ["y\n", "y\n", "y\n", "y\n"], true, ["TN-INIT-EXISTS"]);
  assert.match(result.stdout, /cursor:/);
  assert.doesNotMatch(result.stdout, /vscode:/);
  await assert.rejects(readFile(setup.vscode), { code: "ENOENT" });
  await assert.rejects(readFile(setup.cursor), { code: "ENOENT" });
});

test("[AB-9] answering no wins over --local-hosts", async (t) => {
  const setup = await fixture(t);
  setup.during.localHostsFlag = true;
  const result = await setup.run(true, ["n\n", "y\n"]);
  assert.match(result.stdout, /No local host settings changed/);
  await assert.rejects(readFile(setup.vscode), { code: "ENOENT" });
  await assert.rejects(readFile(setup.cursor), { code: "ENOENT" });
});
