import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

test("init points an existing older installation to upgrade instead of force", async (t) => {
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
  manifest.version = "0.1.2";
  await repo.write(".tenet/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const lock = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(repo.path, "tenet.lock"), "utf8"));
  lock.version = "0.1.2";
  await repo.write("tenet.lock", `${JSON.stringify(lock, null, 2)}\n`);
  const repeated = invoke();
  assert.equal(repeated.status, 4);
  const envelope = JSON.parse(repeated.stdout);
  const collision = envelope.errors.find((error: { code: string }) => error.code === "TN-INIT-EXISTS");
  assert.ok(collision);
  assert.match(collision.fix, /tenet upgrade/i);
});
