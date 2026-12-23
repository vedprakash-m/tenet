import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { makeInitCommand } from "../../dist/commands/init.js";
import { init } from "../../dist/install/init.js";
import { localIntegrityWarning } from "../../dist/install/integrity.js";
import { preflight } from "../../dist/install/preflight.js";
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
  const command = makeInitCommand({
    terminal: true,
    integrity: fixtureIntegrity,
    preflight: (options) => preflight({ ...options, environment }),
    init: (options, integrity) => init({ ...options, environment }, integrity),
  });
  const run = async (interactive = false, input = ["y\n", "y\n"]) => {
    let stdout = "";
    let stderr = "";
    const outcome = await command.run?.({
      args: [],
      options: {
        ...(interactive ? {} : { "--yes": true, "--local-hosts": true }),
        "--host": ["cursor", "vscode"],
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
    assert.deepEqual(outcome?.findings, []);
    return { stdout, stderr };
  };
  const vscode = path.join(profile, "Code", "User", "mcp.json");
  const cursor = path.join(profile, "Cursor", "User", "mcp.json");
  const driftVscode = () => rm(vscode);
  return { run, vscode, cursor, driftVscode };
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
