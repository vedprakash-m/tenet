import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { init } from "../../dist/install/init.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");
const local = ".tenet/manifest.local.json";

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }, name: string) {
  const repo = await tmpRepo(name);
  t.after(repo.cleanup);
  const profile = await mkdtemp(path.join(path.dirname(repo.path), "local-manifest-profile-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# Fixture\n");
  await repo.write(".cursor/.keep", "");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  return { repo, profile };
}

function run(cwd: string, profile: string, flags: string[] = []) {
  const env = { ...process.env, USERPROFILE: profile, APPDATA: profile, HOME: profile };
  delete env.TENET_INSTALL_INTEGRITY;
  const child = spawnSync(process.execPath, [cli, "--json", "--cwd", cwd, "init", "--yes", "--offline", ...flags], {
    cwd: process.cwd(), env, encoding: "utf8", shell: false, windowsHide: true,
  });
  return { code: child.status ?? 1, envelope: JSON.parse(child.stdout) as {
    errors: Array<{ code: string; file: string | null; message: string; fix: string }>;
  } };
}

async function snapshot(root: string, excludeGit = false): Promise<Record<string, Buffer>> {
  const output: Record<string, Buffer> = {};
  async function visit(directory: string, relative = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (excludeGit && entry.name === ".git") continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filename, name);
      else if (entry.isFile()) output[name] = await readFile(filename);
    }
  }
  await visit(root);
  return output;
}

function refused(result: ReturnType<typeof run>) {
  assert.equal(result.code, 4, JSON.stringify(result.envelope));
  const [finding] = result.envelope.errors;
  assert.equal(finding?.code, "TN-INIT-EXISTS");
  assert.equal(finding?.file, local);
  assert.match(finding?.message ?? "", /local install manifest.*damaged/i);
  assert.match(finding?.fix ?? "", /back up.*restore.*retry/i);
  assert.match(finding?.fix ?? "", /local ownership records/i);
}

test("[AB-1] init refuses damaged local manifests without writes, including force and local hosts", async (t) => {
  for (const [name, damaged] of [
    ["truncated", '{"schema_version":1,'],
    ["empty", ""],
    ["wrong-shape", '{"schema_version":1,"profile_roots":{},"keys":[null]}'],
  ] as const) {
    const { repo, profile } = await fixture(t, `local-manifest-${name}`);
    assert.equal(run(repo.path, profile).code, 0);
    await repo.write(local, damaged);
    const before = await snapshot(repo.path, true);
    const beforeProfile = await snapshot(profile);
    for (const flags of [[], ["--force"], ["--local-hosts"], ["--force", "--local-hosts"]]) {
      refused(run(repo.path, profile, flags));
      assert.deepEqual(await snapshot(repo.path, true), before, `${name}: ${flags.join(" ")}`);
      assert.deepEqual(await snapshot(profile), beforeProfile, `${name}: ${flags.join(" ")}`);
    }
  }
});

test("[AB-2] init validates the local manifest before replaying a pending plan", async (t) => {
  const { repo, profile } = await fixture(t, "local-manifest-pending");
  await assert.rejects(init({
    cwd: repo.path, yes: true, offline: true, fault: { after: "pending" },
  }), (error: unknown) => (error as { code?: string }).code === "INSTALL_INTERRUPTED");
  await readFile(path.join(repo.path, ".tenet", "manifest.pending.json"));
  await repo.write(local, "{");
  const before = await snapshot(repo.path, true);
  refused(run(repo.path, profile, ["--force", "--local-hosts"]));
  assert.deepEqual(await snapshot(repo.path, true), before);
  assert.deepEqual(await snapshot(profile), {});
});
