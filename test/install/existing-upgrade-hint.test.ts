import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { version } from "../../dist/core/output.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const parts = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?/.exec(version);
assert.ok(parts);
const major = Number(parts[1]);
const minor = Number(parts[2]);
const patch = Number(parts[3]);
const core = `${major}.${minor}.${patch}`;
const older = patch > 0 ? `${major}.${minor}.${patch - 1}`
  : minor > 0 ? `${major}.${minor - 1}.0` : `${core}-0`;
const newer = `${major}.${minor}.${patch + 1}-rc.1`;
const newerMajor = `${major + 1}.0.0`;
const newerMinor = `${major}.${minor + 10}.0`;
const olderPrerelease = parts[4] === "0" ? older : `${core}-${parts[4] ? "0" : "rc.1"}`;

async function collision(version: string) {
  const repo = await tmpRepo("existing-install-version");
  try {
    repo.git(["config", "user.name", "Fixture Owner"]);
    repo.git(["config", "user.email", "fixture@example.invalid"]);
    await repo.write("README.md", "# Example\n");
    repo.git(["add", "."]);
    repo.git(["commit", "-qm", "base"]);
    const invoke = () => spawnSync(process.execPath, [cli, "--json", "--cwd", repo.path, "init", "--yes", "--offline"], {
      cwd: process.cwd(), encoding: "utf8", shell: false, windowsHide: true,
    });
    const first = invoke();
    assert.equal(first.status, 0, first.stderr);
    await repo.write(".agents/skills/tenet-draft-specs/SKILL.md", "edited managed skill\n");
    for (const filename of [".tenet/manifest.json", "tenet.lock"]) {
      const manifest = JSON.parse(await readFile(path.join(repo.path, filename), "utf8"));
      manifest.version = version;
      await repo.write(filename, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    const repeated = invoke();
    assert.equal(repeated.status, 4, repeated.stderr);
    const envelope = JSON.parse(repeated.stdout);
    const finding = envelope.errors.find((error: { code: string }) => error.code === "TN-INIT-EXISTS");
    assert.ok(finding);
    return finding.fix as string;
  } finally {
    await repo.cleanup();
  }
}

test("[AB-1] init points an existing older installation to upgrade instead of force", async (t) => {
  const repo = await tmpRepo("existing-install-hint");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  await repo.write("README.md", "# Example\n");
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "base"]);
  const invoke = () => spawnSync(process.execPath, [cli, "--json", "--cwd", repo.path, "init", "--yes", "--offline"], {
    cwd: process.cwd(), encoding: "utf8", shell: false, windowsHide: true,
  });
  const first = invoke();
  assert.equal(first.status, 0, first.stderr);
  const skill = ".agents/skills/tenet-draft-specs/SKILL.md";
  await repo.write(skill, "older managed skill\n");
  const manifest = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(repo.path, ".tenet/manifest.json"), "utf8"));
  manifest.version = older;
  await repo.write(".tenet/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const lock = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(repo.path, "tenet.lock"), "utf8"));
  lock.version = older;
  await repo.write("tenet.lock", `${JSON.stringify(lock, null, 2)}\n`);
  const repeated = invoke();
  assert.equal(repeated.status, 4);
  const envelope = JSON.parse(repeated.stdout);
  const collision = envelope.errors.find((error: { code: string }) => error.code === "TN-INIT-EXISTS");
  assert.ok(collision);
  assert.match(collision.fix, /tenet upgrade/i);
});

test("[AB-2] init omits the upgrade hint for newer, equal, and unrecognized installs", async () => {
  for (const candidate of [newerMajor, newerMinor, newer, version, "not-a-version"]) {
    const fix = await collision(candidate);
    assert.doesNotMatch(fix, /tenet upgrade/i, candidate);
    assert.match(fix, /--force/i, candidate);
  }
});

test("[AB-3] init retains the upgrade hint for an older prerelease", async () => {
  assert.match(await collision(olderPrerelease), /tenet upgrade/i);
});
