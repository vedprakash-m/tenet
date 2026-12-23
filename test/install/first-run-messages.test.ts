import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");

function run(cwd: string, args: string[]) {
  const env = { ...process.env, TENET_TEST_REGISTRY_INTEGRITY: "not-found" };
  delete env.TENET_INSTALL_INTEGRITY;
  return spawnSync(process.execPath, [cli, "--cwd", cwd, ...args], {
    cwd: process.cwd(), env, encoding: "utf8", windowsHide: true,
  });
}

async function repository(t: { after: (cleanup: () => Promise<void>) => void }) {
  const repo = await tmpRepo("first-run-messages");
  t.after(repo.cleanup);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/first-run.git"]);
  await repo.write("README.md", "# Fixture\n");
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);
  return repo;
}

test("[AB-1] init explains decision capture instead of calling it an existing test workflow edit", async (t) => {
  const repo = await repository(t);
  const output = run(repo.path, ["init", "--yes", "--offline"]);
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /\.github\/workflows\/tenet-decision-capture\.yml — captures Owner decisions from pull request comments/);
  assert.doesNotMatch(output.stdout, /tenet-decision-capture\.yml — adds the Tenet step to the existing test workflow/);
});

test("[AB-2] second init lists no managed paths as edits when nothing changed", async (t) => {
  const repo = await repository(t);
  assert.equal(run(repo.path, ["init", "--yes", "--offline"]).status, 0);
  const output = run(repo.path, ["init", "--yes", "--offline"]);
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /Will create:\n- none\nWill edit:\n- none\n/);
  assert.match(output.stdout, /Set up Tenet \(already current\)/);
});

test("[AB-3] doctor never claims offline init proved a version absent from the registry", async (t) => {
  const repo = await repository(t);
  const installed = run(repo.path, ["init", "--yes", "--offline"]);
  assert.equal(installed.status, 0, installed.stderr);
  const doctor = run(repo.path, ["doctor"]);
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.match(doctor.stderr, /Registry not checked, so Tenet used local package integrity/);
  assert.doesNotMatch(doctor.stderr, /Registry not checked \(offline\)/);
  assert.doesNotMatch(doctor.stderr, /not on the registry/i);
});
