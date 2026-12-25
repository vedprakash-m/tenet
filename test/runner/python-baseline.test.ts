import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { sharedApproval } from "../helpers/sharedApproval.ts";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const python = process.platform === "win32" ? "python" : "python3";
const built = spawnSync(npm, ["run", "build", "--workspace", "runner"], {
  cwd: process.cwd(), encoding: "utf8", shell: process.platform === "win32",
});
assert.equal(built.status, 0, built.stdout + built.stderr);
const { loadCoreApi, start, stop } = await import("../../runner/dist/index.js");
const sink = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
const streams = (cwd: string) => ({ cwd, stdin: process.stdin, stdout: sink(), now: () => new Date() });

test("[AB-1] a Python question reaches a ready PR through the real command-adapter runner", async (t) => {
  const repo = await tmpRepo("python-runner");
  t.after(repo.cleanup);
  const external = await mkdtemp(path.join(os.tmpdir(), "tenet-python-runner-"));
  t.after(() => rm(external, { recursive: true, force: true, maxRetries: 5 }));
  const bin = path.join(external, "bin");
  await mkdir(bin, { recursive: true });
  const cli = path.resolve("dist", "cli.js");
  if (process.platform === "win32") {
    await writeFile(path.join(bin, "tenet.cmd"), `@"${process.execPath}" "${cli}" %*\r\n`);
  } else {
    await writeFile(path.join(bin, "tenet"), `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  }
  const priorPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + (priorPath ?? "");
  t.after(() => { if (priorPath === undefined) delete process.env.PATH; else process.env.PATH = priorPath; });
  await cp(path.resolve("kit"), path.join(repo.path, "kit"), { recursive: true });
  await repo.write("tenet.yaml", "standard: 0.4.1\nkit_path: kit\nlevel: observe\npaths: {records: tenet}\nchecks:\n  test:\n    setup: []\n    run: python -m pytest --junitxml=.tenet/reports/test.xml\n    report: junit\n    report_from: file\n");
  await repo.write(".gitignore", ".tenet/\n.venv/\n__pycache__/\n");
  await repo.write("pyproject.toml", "[project]\nname = 'greet'\nversion = '1.0'\n");
  await repo.write("src/greet.py", "def greeting():\n    return 'old'\n");
  repo.git(["add", "."]); repo.git(["commit", "-qm", "initial"]); repo.git(["branch", "-m", "main"]);
  const remote = path.join(external, "origin.git");
  assert.equal(spawnSync("git", ["init", "--bare", remote], { encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("git", [`--git-dir=${remote}`, "symbolic-ref", "HEAD", "refs/heads/main"], { encoding: "utf8" }).status, 0);
  const url = "https://github.com/test/project.git";
  const local = remote.replaceAll("\\", "/");
  repo.git(["remote", "add", "origin", url]);
  repo.git(["config", `url.${local}.insteadOf`, url]);
  repo.git(["push", "origin", "main"]); repo.git(["remote", "set-head", "origin", "main"]);
  const venv = spawnSync(python, ["-m", "venv", "--without-pip", "--system-site-packages", path.join(repo.path, ".venv")],
    { encoding: "utf8", windowsHide: true });
  assert.equal(venv.status, 0, venv.stderr);
  const marker = path.join(external, "steps");
  const host = path.join(external, "host.mjs");
  await writeFile(host, `
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
const assignment = JSON.parse(await readFile(process.argv[4], "utf8"));
await appendFile(${JSON.stringify(marker)}, assignment.step + "\\n");
const packets = "tenet/packets";
const packet = (await readdir(packets)).find((name) => name.startsWith(assignment.work + "-"));
if (!packet) throw new Error("packet missing");
const directory = path.join(packets, packet);
const outputs = [];
async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  outputs.push(file.replaceAll("\\\\", "/") + "@sha256:" + createHash("sha256").update(text).digest("hex"));
}
if (assignment.step === "shape") {
  await put(path.join(directory, "definition.md"), "---\\nallowed_paths: [src/**, tests/**]\\n---\\n# Definition\\n\\nImplements: R-1\\n\\n- AB-1 The greeting changes.\\n");
  await put(path.join(directory, "criteria.json"), JSON.stringify({schema_version:1,work:assignment.work,implements:["R-1"],acceptance:[{id:"AB-1",text:"The greeting changes.",class:"behavior",methods:["test"],pass_rule:"binary",test_ids:["AB-1"]}]},null,2)+"\\n");
}
if (assignment.step === "tests") await put("tests/test_greet.py", "def test_tenet_AB_1():\\n    from greet import greeting\\n    assert greeting() == 'new'\\n");
if (assignment.step === "work") await put("src/greet.py", "def greeting():\\n    return 'new'\\n");
const summary = assignment.step === "review" ? {findings:[],status:"complete"} : {step:assignment.step};
console.log(JSON.stringify({outputs,summary,...(assignment.step==="tests"?{evidence:["AB-1 fails on the base"]}:{}),...(assignment.step==="shape"?{"x-judge":{judged_commit:"a".repeat(40),judged_tree:"b".repeat(40),verdict:"accept",findings:[]}}:{})}));
`);
  await repo.write(".tenet/runner.yaml", JSON.stringify({ schema_version: 1, default_adapter: "command",
    adapters: { command: { argv: [process.execPath, host, "{card}", "{skill}", "{assignment}"] } } }));
  const core = await loadCoreApi();
  const created = await core.workNew({ ...streams(repo.path), title: "Python question", type: "feature",
    work_type: "feature", lane: "careful", base: "main" });
  assert.ok(created.work?.alias); assert.ok(created.branch);
  const work = created.work.alias;
  repo.git(["add", "tenet"]); repo.git(["commit", "-qm", "packet"]); repo.git(["push", "origin", created.branch]); repo.git(["switch", "main"]);
  const packet = repo.git(["show", `${created.branch}:tenet/packets/${work}-python-question/packet.yaml`]);
  assert.match(packet, /^lane: careful$/m, JSON.stringify({ created, packet }));
  assert.match(repo.git(["ls-remote", "origin"]), new RegExp(created.branch.replaceAll("/", "\\/")));
  let approved = false, ready = 0;
  const forge = {
    async findPullRequests(input: { cwd: string; head: string; base: string }) {
      const steps = await readFile(marker, "utf8").catch(() => "");
      if (!approved && steps.split("\n").includes("review")) {
        const parent = path.join(input.cwd, "tenet", "packets");
        const folder = (await readdir(parent)).find((name) => name.startsWith(`${work}-`));
        if (folder) {
          await sharedApproval({ ...repo, path: input.cwd }, `tenet/packets/${folder}`);
          approved = true;
        }
      }
      return [{ number: 1, head: input.head, base: input.base }];
    },
    async createDraft(input: { head: string; base: string }) { return { number: 1, head: input.head, base: input.base }; },
    async ready() { ready += 1; },
    async headForPullRequest() { return created.branch ?? ""; },
  };
  const states: unknown[] = [];
  let moved = false;
  for (let index = 0; index < 15 && ready === 0; index += 1) {
    const errors: string[] = [];
    const result = await start({ cwd: repo.path, adapter: "command", works: [work], until: "pull-request", core, forge,
      onError: (error) => errors.push(error.message) });
    states.push({ result, errors });
    if (result.works[0]?.state === "refused") assert.fail(JSON.stringify({ result, errors }));
    const linked = path.join(repo.path, ".tenet", "runs", work, "worktree");
    if (!moved) {
      const folder = path.join(linked, "tenet", "packets", `${work}-python-question`);
      const pins = await readdir(path.join(folder, "pins")).catch(() => []);
      if (pins.length) {
        const pin = JSON.parse(await readFile(path.join(folder, "pins", pins[0]!), "utf8"));
        assert.equal(pin.baseline.result, "fail", JSON.stringify(pin));
        assert.ok(core.workMove);
        await core.workMove({ ...streams(linked), work, target: "build" });
        const run = (args: string[]) => {
          const child = spawnSync("git", args, { cwd: linked, encoding: "utf8" });
          assert.equal(child.status, 0, child.stderr);
        };
        run(["add", `tenet/packets/${work}-python-question`]);
        run(["commit", "-qm", "move to build"]);
        run(["push", "origin", `HEAD:refs/heads/${created.branch}`]);
        moved = true;
      }
    }
    if (ready === 0 && result.works[0]?.state !== "refused") await stop({ cwd: repo.path, work });
    if (result.works[0]?.state === "failed" || errors.some((message) => /inconclusive|not supported|baseline/i.test(message))) {
      assert.fail(JSON.stringify({ result, errors }));
    }
  }
  const steps = (await readFile(marker, "utf8").catch(() => "")).trim().split("\n");
  assert.equal(ready, 1, JSON.stringify({ states, steps, approved }));
  assert.equal(approved, true);
  assert.ok(steps.includes("shape")); assert.ok(steps.includes("review")); assert.ok(steps.includes("tests")); assert.ok(steps.includes("work"));
});
