import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseAcceptance } from "../../dist/reports/acceptance.js";
import { kitDigest } from "../../scripts/release/pair.mjs";
import { packageVersion } from "../helpers/packageVersion.ts";
import { tmpRepo } from "../helpers/tmpRepo.ts";

const cli = path.resolve("dist/cli.js");
const templatePath = ".github/pull_request_template.md";
const managed = /<!-- tenet:begin v[^\r\n]* -->[\s\S]*?<!-- tenet:end -->/;

function run(cwd: string, ...args: string[]) {
  const env = { ...process.env };
  delete env.TENET_INSTALL_INTEGRITY;
  const result = spawnSync(process.execPath, [cli, "--json", "--cwd", cwd, ...args], {
    cwd: process.cwd(), env, encoding: "utf8", shell: false, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

async function repository(name: string) {
  const repo = await tmpRepo(name);
  repo.git(["config", "user.name", "Fixture Owner"]);
  repo.git(["config", "user.email", "fixture@example.invalid"]);
  repo.git(["remote", "add", "origin", "https://github.com/fixture/checkout.git"]);
  await repo.write("README.md", "# Fixture\n");
  return repo;
}

function visible(template: string) {
  assert.match(template, /<!-- tenet:begin v[^\r\n]* -->\n## Acceptance\n\n<!--\nReplace this comment with:/);
  assert.doesNotMatch(template, /<!--\n## Acceptance/);
  const unchanged = parseAcceptance(template);
  assert.deepEqual(unchanged.problems, []);
  assert.deepEqual(unchanged.implements, []);
  assert.deepEqual(unchanged.items, []);
  const filled = parseAcceptance(template.replace(
    /<!--\nReplace this comment with:[\s\S]*?\n-->/,
    "Implements: R-12\n- [AB-1] one retry after a timeout",
  ));
  assert.deepEqual(filled.problems, []);
  assert.deepEqual(filled.implements, ["R-12"]);
  assert.deepEqual(filled.items, [{ id: "AB-1", text: "one retry after a timeout" }]);
}

test("[AB-1] init creates a visible acceptance template without counting its instructions", async (t) => {
  const repo = await repository("pr-template-new");
  t.after(repo.cleanup);
  repo.git(["add", "README.md"]);
  repo.git(["commit", "-qm", "fixture"]);
  run(repo.path, "init", "--yes", "--offline");
  visible(await readFile(path.join(repo.path, templatePath), "utf8"));
});

test("[AB-2] init and upgrade keep an existing template and expose the managed acceptance heading", async (t) => {
  const repo = await repository("pr-template-existing");
  t.after(repo.cleanup);
  const user = "## Why\n\nKeep this repository guidance.\n";
  await repo.write(templatePath, user);
  repo.git(["add", "."]);
  repo.git(["commit", "-qm", "fixture"]);
  run(repo.path, "init", "--yes", "--offline");
  const first = await readFile(path.join(repo.path, templatePath), "utf8");
  assert.ok(first.startsWith(user));
  visible(first);

  const old = `<!-- tenet:begin v${packageVersion} -->\n<!--\n## Acceptance\nImplements: <requirement IDs>\n- [AB-1] <what must hold>\n-->\n<!-- tenet:end -->`;
  assert.match(first, managed);
  await repo.write(templatePath, first.replace(managed, old));
  run(repo.path, "upgrade", "--offline");
  const upgraded = await readFile(path.join(repo.path, templatePath), "utf8");
  assert.ok(upgraded.startsWith(user));
  visible(upgraded);
});

test("[AB-3] kit and starter templates expose acceptance and keep starter hashes current", async () => {
  const kit = await readFile("kit/templates/pull-request.md", "utf8");
  visible(kit.replaceAll("{version}", packageVersion));
  const starter = await readFile("examples/starter/.github/pull_request_template.md", "utf8");
  visible(starter);
  const manifest = JSON.parse(await readFile("examples/starter/.tenet/manifest.json", "utf8")) as {
    created: Array<{ path: string; sha256: string }>;
  };
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  assert.equal(manifest.created.find((item) => item.path === templatePath)?.sha256, hash(starter));
  const lock = await readFile("examples/starter/tenet.lock", "utf8");
  assert.equal(JSON.parse(lock).kit_sha256, await kitDigest("kit"));
  assert.equal(manifest.created.find((item) => item.path === "tenet.lock")?.sha256, hash(lock));
});
