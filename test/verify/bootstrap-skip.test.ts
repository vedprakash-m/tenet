// The first setup pull request: the test workflow skips only when the base commit has no Tenet files at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { parse } from "yaml";
import { tmpRepo } from "../helpers/tmpRepo.ts";

type Step = { id?: string; name?: string; uses?: string; if?: string; run?: string };
const templates = {
  "kit tenet-tests": "kit/workflows/tenet-tests.yml",
  "kit existing-ci-step": "kit/workflows/existing-ci-step.yml",
  "starter tenet-tests": "examples/starter/.github/workflows/tenet-tests.yml",
};

function steps(file: string): Step[] {
  const parsed = parse(readFileSync(file, "utf8"));
  return Array.isArray(parsed) ? parsed : parsed.jobs.test.steps;
}
const installStep = (file: string) => steps(file).find((step) => step.name === "Install Tenet from the target lock")!;
function script(file: string): string {
  return installStep(file).run!.split("\n").slice(1, -2).join("\n");
}

const tarball = "fake tarball\n";
const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
const lock = JSON.stringify({ schema_version: 1, package: "@vedprakash-m/tenet", version: "0.4.2", integrity });

/** A stand-in npm, so a run that reaches the install needs no network. */
async function fakeNpm(t: TestContext): Promise<string> {
  const bin = await tmpRepo("fake-npm");
  t.after(bin.cleanup);
  await bin.write("fake-npm.cjs", `const fs = require("node:fs");
if (process.argv[2] === "pack") {
  fs.writeFileSync("vedprakash-m-tenet-0.4.2.tgz", ${JSON.stringify(tarball)});
  process.stdout.write(JSON.stringify([{ filename: "vedprakash-m-tenet-0.4.2.tgz" }]));
}
`);
  await bin.write("npm.cmd", `@node "%~dp0fake-npm.cjs" %*\r\n`);
  await bin.write("npm", `#!/bin/sh\nexec node "$(dirname "$0")/fake-npm.cjs" "$@"\n`);
  await chmod(path.join(bin.path, "npm"), 0o755);
  return bin.path;
}

/** An origin with a base commit holding `base`, then a head commit, cloned at depth 1 like the CI checkout. */
async function scenario(t: TestContext, base: Record<string, string>, head: { remove?: string[] } = {}) {
  const origin = await tmpRepo("skip-origin");
  t.after(origin.cleanup);
  origin.git(["config", "uploadpack.allowFilter", "true"]);
  origin.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
  await origin.write("README.md", "project\n");
  for (const [name, content] of Object.entries(base)) await origin.write(name, content);
  origin.git(["add", "-A"]);
  origin.git(["commit", "-qm", "base"]);
  const baseSha = origin.git(["rev-parse", "HEAD"]).trim();
  if (head.remove?.length) origin.git(["rm", "-rqf", ...head.remove]);
  await origin.write("tenet.yaml.new", "head\n");
  origin.git(["add", "-A"]);
  origin.git(["commit", "-qm", "head"]);
  const runner = await tmpRepo("skip-runner");
  t.after(runner.cleanup);
  runner.git(["clone", "-q", "--depth", "1", pathToFileURL(origin.path).href, "checkout"]);
  return { base: baseSha, runner, checkout: path.join(runner.path, "checkout") };
}

async function bootstrap(t: TestContext, file: string, at: Awaited<ReturnType<typeof scenario>>, event: unknown) {
  const bin = await fakeNpm(t);
  await at.runner.write("event.json", JSON.stringify(event));
  await at.runner.write("output.txt", "");
  const output = path.join(at.runner.path, "output.txt");
  const env = { ...process.env };
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  env[key] = `${bin}${path.delimiter}${env[key] ?? ""}`;
  const child = spawnSync(process.execPath, ["--input-type=module"], {
    cwd: at.checkout, input: script(file), encoding: "utf8", windowsHide: true,
    env: { ...env, GITHUB_EVENT_PATH: path.join(at.runner.path, "event.json"), GITHUB_OUTPUT: output,
      RUNNER_TEMP: at.runner.path },
  });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr, output: await readFile(output, "utf8") };
}

const pull = (sha: string) => ({ pull_request: { base: { sha } }, before: "b".repeat(40) });
const group = (sha: string) => ({ merge_group: { base_sha: sha } });
const push = (sha: string, branch = "main") =>
  ({ ref: `refs/heads/${branch}`, before: sha, repository: { default_branch: "main" } });

type Result = Awaited<ReturnType<typeof bootstrap>>;
function skipped(result: Result): void {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, "skip=true\n");
  assert.match(result.stdout, /Tenet isn't on the base branch yet, so nothing was checked\. Checks start after this merges\./);
}
function refused(result: Result): void {
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(result.output, "");
}

for (const [label, file] of Object.entries(templates)) {
  test(`${label}: a base without Tenet files skips for pull request, merge group and default-branch push`, async (t) => {
    const at = await scenario(t, {});
    for (const event of [pull(at.base), group(at.base), push(at.base)]) skipped(await bootstrap(t, file, at, event));
  });

  test(`${label}: any Tenet file on the base without a valid lock fails`, async (t) => {
    const cases: Record<string, string>[] = [{ "tenet.yaml": "level: observe\n" }, { ".tenet/manifest.json": "{}\n" },
      { "tenet.lock": "not a lock\n" }];
    for (const base of cases) {
      const at = await scenario(t, base);
      refused(await bootstrap(t, file, at, pull(at.base)));
    }
  });

  test(`${label}: a base with a lock installs as before, even when the pull request deletes it`, async (t) => {
    for (const remove of [[], ["tenet.lock"]]) {
      const at = await scenario(t, { "tenet.lock": lock }, { remove });
      const result = await bootstrap(t, file, at, pull(at.base));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.output, "");
      assert.doesNotMatch(result.stdout, /nothing was checked/);
    }
  });

  test(`${label}: an unreadable or all-zero base fails`, async (t) => {
    const at = await scenario(t, {});
    refused(await bootstrap(t, file, at, pull("a".repeat(40))));
    refused(await bootstrap(t, file, at, push("a".repeat(40))));
    refused(await bootstrap(t, file, at, push("0".repeat(40))));
  });

  test(`${label}: a commit that is not the base branch's never skips`, async (t) => {
    const at = await scenario(t, {});
    // No base in the event: the checked-out commit is used to find the lock, never to skip.
    refused(await bootstrap(t, file, at, {}));
    refused(await bootstrap(t, file, at, push(at.base, "feature")));
    refused(await bootstrap(t, file, at, { pull_request: {}, before: at.base }));
  });

  test(`${label}: Tenet's later steps do not run after a skip`, () => {
    const all = steps(file);
    const install = all.find((step) => step.name === "Install Tenet from the target lock")!;
    assert.ok(install.id);
    const condition = `steps.${install.id}.outputs.skip != 'true'`;
    const later = all.slice(all.indexOf(install) + 1);
    assert.equal(later.length, 2);
    for (const step of later) {
      assert.equal(step.if, step.name === "Run contracted checks" ? condition : `always() && ${condition}`);
    }
  });
}
