import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import { sharedApproval } from "../helpers/sharedApproval.ts";
import { buildVerify } from "../verify/build.ts";

// Other test files make baseline checkouts at the same time. A temporary folder of its own means every
// leftover the checks below find was made by this file.
const temporaryRoot = await mkdtemp(path.join(tmpdir(), "pin-baseline-tmp-"));
for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = temporaryRoot;
after(() => rm(temporaryRoot, { recursive: true, force: true, maxRetries: 5 }));

buildVerify();
const { sha256 } = await import("../../dist/core/hash.js");
const { runBaseline } = await import("../../dist/work/baseline.js");
const { recordPinTests, workAssign, workResult } = await import("../../dist/work/assignments.js");

const folder = "tenet/packets/CP-0001-greeting";
const testFile = `${folder}/greeting.test.js`;
const definition = "## Acceptance\nImplements: R-1\n- [AB-1] returns a greeting\n";
const criteria = JSON.stringify({ schema_version: 1, work: "CP-0001", implements: ["R-1"],
  acceptance: [{ id: "AB-1", text: "returns a greeting", class: "behavior", methods: ["test"],
    pass_rule: "binary", test_ids: ["AB-1"] }] }) + "\n";
const run = `node --test --test-reporter=junit --test-reporter-destination=.tenet/reports/test.xml`;
const policy = (command: string) => "standard: 0.1.0-alpha.0\nlevel: observe\nchecks:\n  test:\n" +
  `    setup: []\n    run: ${JSON.stringify(command)}\n    report: junit\n    report_from: file\n`;

const header = 'const test = require("node:test");\n';

/** Runs in the test itself, so a missing module fails the case and not the file. */
const failsOnBase = header +
  'test("[AB-1] returns a greeting", () => { require("../../../greet.js"); });\n';

/** Pins `source` as the test writer's file, over a base without greet.js. */
async function pinned(source: string, options: { evidence?: string; command?: string; base?: Record<string, string>;
  installed?: Record<string, string>; linked?: Record<string, string>; minutes?: number; checks?: string; changed?: Record<string, string>;
  outside?: (external: string, root: string) => Promise<void>; shared?: boolean } = {}) {
  const repo = await tmpRepo("pin-baseline");
  await repo.write("tenet.yaml", policy(options.command ?? run) + (options.checks ?? "") +
    (options.minutes === undefined ? "" : `    timeout_minutes: ${options.minutes}\n`));
  await repo.write(".gitignore", ".tenet/\nnode_modules/\n");
  for (const [name, text] of Object.entries(options.base ?? {})) await repo.write(name, text);
  repo.git(["add", "-A"]); repo.git(["commit", "-qm", "base"]);
  for (const [name, text] of Object.entries(options.installed ?? {})) await repo.write(`node_modules/${name}`, text);
  for (const [name, target] of Object.entries(options.linked ?? {})) {
    await mkdir(path.join(repo.path, "node_modules"), { recursive: true });
    await symlink(path.join(repo.path, target), path.join(repo.path, "node_modules", name), "junction");
  }
  const external = await mkdtemp(path.join(tmpdir(), "pin-external-"));
  await options.outside?.(external, repo.path);
  const installed = async () => (await readdir(path.join(repo.path, "node_modules"), { recursive: true })
    .catch(() => [] as string[])).sort();
  const dependencies = await installed();
  await repo.write(`${folder}/packet.yaml`,
    "id: CP-0001\ntitle: Greeting\ntype: feature\nlane: careful\nstage: define\nstatus: active\nhistory: []\n");
  await repo.write(`${folder}/definition.md`, definition);
  await repo.write(`${folder}/criteria.json`, criteria);
  if (options.shared) await sharedApproval(repo, folder);
  await repo.write(`${folder}/events/01ARZ3NDEKTSV4RRFFQ69G5FA9.json`, JSON.stringify({ id: "01ARZ3NDEKTSV4RRFFQ69G5FA9",
    prev: [], type: "decision.made", work: "CP-0001", time: "2026-12-23T00:00:00Z", by: "owner",
    data: { kind: "approve", name: "approve-definition", request: "local", option: "approve",
      definition_digest: "sha256:" + sha256(Buffer.from(definition)),
      criteria_digest: "sha256:" + sha256(Buffer.from(criteria)) } }) + "\n");
  const work = { cwd: repo.path };
  const { assignment, digest } = (await workAssign("CP-0001", { step: "tests" }, work)).result;
  await repo.write(testFile, source);
  for (const [name, text] of Object.entries(options.changed ?? {})) await repo.write(name, text);
  await repo.write(".tenet/result.json", JSON.stringify({ work: "CP-0001", step: "tests", attempt: assignment.attempt,
    assignment_digest: digest, outputs: [`${testFile}@sha256:${sha256(Buffer.from(source))}`],
    evidence: [options.evidence ?? "AB-1 fails before the change"], proposed_events: [] }));
  await workResult("CP-0001", ".tenet/result.json", work);
  const before = () => [repo.git(["status", "--porcelain"]), repo.git(["worktree", "list"]), repo.git(["branch", "-a"])];
  const leftovers = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("tenet-baseline-"));
  const [state, temporary] = [before(), await leftovers()];
  // Otherwise the nested `node --test` reports to this test run instead of writing its report file.
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  const outcome = await recordPinTests("CP-0001", work).finally(() => {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
  });
  const pin = JSON.parse(await readFile(path.join(repo.path, folder, "pins", `${outcome.result.pin.id}.json`), "utf8")) as
    { baseline: { result: string; failure_id?: string }; cases: string[] };
  assert.deepEqual(before().slice(1), state.slice(1), "no branch or worktree is added");
  assert.deepEqual(await leftovers(), temporary, "the temporary checkout is removed");
  assert.deepEqual(await installed(), dependencies, "the installed dependencies are untouched");
  for (const [name, text] of Object.entries(options.installed ?? {})) {
    assert.equal(await readFile(path.join(repo.path, "node_modules", name), "utf8"), text);
  }
  const messages = outcome.findings.map((finding) => finding.message).join("\n");
  await repo.cleanup();
  await rm(external, { recursive: true, force: true });
  return { baseline: pin.baseline, cases: pin.cases, messages };
}

test("a case that fails on the merge-base code is a failing baseline", async () => {
  const { baseline, cases } = await pinned(failsOnBase);
  assert.equal(baseline.result, "fail");
  assert.equal(baseline.failure_id, "AB-1");
  assert.deepEqual(cases, ["AB-1"]);
});

test("a shared approval also permits the existing local pin baseline path", async () => {
  const { baseline } = await pinned(failsOnBase, { shared: true });
  assert.equal(baseline.result, "fail");
});

test("a case name reported twice counts only if every report of it failed", async () => {
  const twice = header + 'test("[AB-1] returns a greeting", () => {});\n' +
    'test("[AB-1] returns a greeting", () => { throw new Error("second"); });\n';
  assert.equal((await pinned(twice)).baseline.result, "inconclusive");
  // The same name in two checks: one passes it, the other fails it.
  const both = `  other:\n    setup: []\n    run: ${JSON.stringify("TENET_SECOND=1 " + run.replace("test.xml", "other.xml"))}\n` +
    "    report: junit\n    report_path: .tenet/reports/other.xml\n    report_from: file\n";
  const differs = header + 'test("[AB-1] returns a greeting", () => { if (process.env.TENET_SECOND) throw new Error("x"); });\n';
  assert.equal((await pinned(differs, { checks: both })).baseline.result, "inconclusive");
});

for (const evidence of ["passed - never ran baseline", "trust-me"]) {
  test(`the writer's words are not a baseline: ${evidence}`, async () => {
    const { baseline, messages } = await pinned(header + 'test("[AB-1] returns a greeting", () => {});\n', { evidence });
    assert.equal(baseline.result, "inconclusive");
    assert.equal(baseline.failure_id, undefined);
    assert.match(messages, /AB-1.*passed/);
  });
}

test("a skipped, missing or unloadable case is inconclusive", async () => {
  for (const [source, expected] of [
    [header + 'test("[AB-1] returns a greeting", { skip: true }, () => {});\n', /AB-1 was skipped/],
    [header + 'test("returns a greeting", () => { throw new Error("no tag"); });\n', /AB-1 has no tagged test/],
    ['require("../../../greet.js");\n' + header + 'test("[AB-1] returns a greeting", () => {});\n', /inside the test/],
  ] as const) {
    const { baseline, messages } = await pinned(source);
    assert.equal(baseline.result, "inconclusive", source);
    assert.match(messages, expected, source);
  }
});

test("a run that leaves no report is inconclusive", async () => {
  const { baseline, messages } = await pinned(failsOnBase, { command: "node -e \"process.exit(1)\"" });
  assert.equal(baseline.result, "inconclusive");
  assert.match(messages, /report/);
});

test("an earlier change's test with the same tag does not decide this one", async () => {
  const { baseline } = await pinned(failsOnBase, {
    base: { "old.test.js": 'const test = require("node:test");\ntest("[AB-1] an earlier change", () => {});\n' } });
  assert.equal(baseline.result, "fail");
});

const dependency = { "dep/index.js": "module.exports = 1;\n" };
const usesDependency = 'require("dep");\n' + failsOnBase;
const manifest = { "package.json": '{"name":"app","devDependencies":{"dep":"1.0.0"}}\n' };

test("the installed dependencies are used and left as they were, whether the baseline holds or not", async () => {
  const held = await pinned(usesDependency, { base: manifest, installed: dependency });
  assert.equal(held.baseline.result, "fail", held.messages);
  const passed = await pinned('require("dep");\n' + header + 'test("[AB-1] returns a greeting", () => {});\n',
    { base: manifest, installed: dependency });
  assert.equal(passed.baseline.result, "inconclusive");
  const late = await pinned(usesDependency,
    { base: manifest, installed: dependency, command: "node -e \"setTimeout(() => {}, 90000)\"", minutes: 1 });
  assert.match(late.messages, /timed out/);
});

test("a dependency that resolves back into the checkout is named and proves nothing", async () => {
  const { baseline, messages } = await pinned(failsOnBase, {
    base: { ...manifest, "packages/local/index.js": "module.exports = 1;\n" }, linked: { local: "packages/local" } });
  assert.equal(baseline.result, "inconclusive");
  assert.match(messages, /dependency local /);
});

test("dependencies that are not installed, or are not Node's, are inconclusive", async () => {
  for (const [base, expected] of [
    [manifest, /dependencies are not installed/],
    [{ "requirements.txt": "pytest\n" }, /requirements\.txt.*only Node/],
  ] as const) {
    const { baseline, messages } = await pinned(failsOnBase, { base });
    assert.equal(baseline.result, "inconclusive");
    assert.match(messages, expected);
  }
});

test("dependencies the change asks for differently prove nothing about the code without it", async () => {
  const other = '{"name":"app","devDependencies":{"dep":"2.0.0"}}\n';
  const lock = { "package-lock.json": '{"lockfileVersion":3}\n' };
  const version = await pinned(usesDependency,
    { base: manifest, installed: dependency, changed: { "package.json": other } });
  const locked = await pinned(usesDependency, { base: manifest, installed: dependency, changed: lock });
  const script = await pinned(usesDependency, { base: { ...manifest, ...lock }, installed: dependency,
    changed: { "package.json": '{"name":"app","scripts":{"x":"y"},"devDependencies":{"dep":"1.0.0"}}\n' } });
  assert.equal(version.baseline.result, "inconclusive");
  assert.match(version.messages, /package\.json asks for other dependencies/);
  assert.match(locked.messages, /package-lock\.json asks for other dependencies/);
  assert.equal(script.baseline.result, "fail", script.messages);
});

test("subpath imports and bundled dependencies the change asks for differently prove nothing", async () => {
  for (const [field, value] of [["imports", { "#greet": "./greet.js" }], ["bundledDependencies", ["dep"]],
    ["bundleDependencies", ["dep"]]] as const) {
    const changed = JSON.stringify({ name: "app", devDependencies: { dep: "1.0.0" }, [field]: value }) + "\n";
    const { baseline, messages } = await pinned(usesDependency,
      { base: manifest, installed: dependency, changed: { "package.json": changed } });
    assert.equal(baseline.result, "inconclusive", field);
    assert.match(messages, /package\.json asks for other dependencies/, field);
  }
});

/** The temporary folder can be on another drive than the checkout, and a rename cannot cross drives. */
async function move(from: string, to: string) {
  await rename(from, to).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true, maxRetries: 5 });
  });
}

test("an external worktree takes nothing from a main checkout that leads back into it", async () => {
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    for (const linked of ["node_modules", "checkout", "checkout without packages"] as const) {
      const repo = await tmpRepo("pin-backlink");
      const external = await mkdtemp(path.join(tmpdir(), "pin-external-"));
      try {
        const packages = linked !== "checkout without packages";
        if (packages) await repo.write("package.json", manifest["package.json"]);
        await repo.write(".gitignore", ".tenet/\nnode_modules/\n");
        repo.git(["add", "-A"]); repo.git(["commit", "-qm", "base"]);
        const commit = repo.git(["rev-parse", "HEAD"]).trim();
        const worktree = path.join(external, "worktree");
        repo.git(["worktree", "add", "--quiet", "--detach", worktree]);
        await mkdir(path.join(worktree, "tests"));
        await writeFile(path.join(worktree, "tests", "greeting.test.js"),
          header + 'test("[AB-1] returns a greeting", () => { require("../greet.js"); });\n');
        if (packages) await repo.write("node_modules/dep/index.js", "module.exports = 1;\n");
        const [from, to] = linked === "node_modules"
          ? [path.join(repo.path, "node_modules"), path.join(worktree, "vendor", "node_modules")]
          : [repo.path, path.join(worktree, "moved")];
        await mkdir(path.dirname(to), { recursive: true });
        await move(from, to);
        await symlink(to, from, "junction");
        const outcome = await runBaseline({ cwd: worktree, commit, tests: ["tests/greeting.test.js"], cases: ["AB-1"],
          policy: { specs: { id_prefix: "R" }, checks: { test: { run, report: "junit", report_from: "file" } } } as never });
        assert.equal(outcome.failed, false, linked);
        assert.match(JSON.stringify(outcome), /leads back into this worktree/, linked);
      } finally {
        await repo.cleanup();
        await rm(external, { recursive: true, force: true });
      }
    }
  } finally {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
  }
});

test("a linked worktree uses the main checkout's packages, unless they lead back or belong to other code", async () => {
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  const repo = await tmpRepo("pin-worktree");
  try {
    await repo.write("package.json", manifest["package.json"]);
    await repo.write(".gitignore", ".tenet/\nnode_modules/\n");
    await repo.write("packages/local/index.js", "module.exports = 1;\n");
    repo.git(["add", "-A"]); repo.git(["commit", "-qm", "base"]);
    const commit = repo.git(["rev-parse", "HEAD"]).trim();
    const worktree = path.join(repo.path, ".tenet", "runs", "CP-0001", "worktree");
    repo.git(["worktree", "add", "--quiet", "--detach", worktree]);
    await mkdir(path.join(worktree, "tests"));
    await writeFile(path.join(worktree, "tests", "greeting.test.js"), 'require("dep");\n' + header +
      'test("[AB-1] returns a greeting", () => { require("../greet.js"); });\n');
    const baseline = () => runBaseline({ cwd: worktree, commit, tests: ["tests/greeting.test.js"], cases: ["AB-1"],
      policy: { specs: { id_prefix: "R" }, checks: { test: { run, report: "junit", report_from: "file" } } } as never });
    assert.match(JSON.stringify(await baseline()), /dependencies are not installed/);
    await repo.write("node_modules/dep/index.js", "module.exports = 1;\n");
    assert.deepEqual(await baseline(), { failed: true, failure_id: "AB-1" });
    await repo.write("package.json", '{"devDependencies":{"dep":"2.0.0"}}\n');
    assert.match(JSON.stringify(await baseline()), /asks for other dependencies/);
    await repo.write("package.json", manifest["package.json"]);
    for (const target of [path.join(repo.path, "packages", "local"), worktree]) {
      const at = path.join(repo.path, "node_modules", "local");
      await symlink(target, at, "junction");
      assert.match(JSON.stringify(await baseline()), /dependency local /);
      await rm(at, { recursive: true });
    }
  } finally {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
    await repo.cleanup();
  }
});

/** `node_modules/wrapper` is a link to a package outside the checkout, and `inner` adds what that package reaches. */
function wrapped(inner: (external: string, root: string) => Promise<void>) {
  return async (external: string, root: string) => {
    await mkdir(path.join(external, "wrapper"), { recursive: true });
    await writeFile(path.join(external, "wrapper", "index.js"), "module.exports = 1;\n");
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await symlink(path.join(external, "wrapper"), path.join(root, "node_modules", "wrapper"), "junction");
    await inner(external, root);
  };
}
const link = async (target: string, at: string) => {
  await mkdir(path.dirname(at), { recursive: true });
  await symlink(target, at, "junction");
};

test("a link outside the checkout that leads back into it is followed and named", async () => {
  const base = { ...manifest, "packages/local/index.js": "module.exports = 1;\n" };
  for (const [name, named, inner] of [
    ["its own dependency", "local-pkg", (external: string, root: string) =>
      link(path.join(root, "packages/local"), path.join(external, "wrapper/node_modules/local-pkg"))],
    ["a folder inside it", "wrapper", (external: string, root: string) =>
      link(path.join(root, "packages/local"), path.join(external, "wrapper/lib/local-pkg"))],
    ["a dependency beside it", "local-pkg", (external: string, root: string) =>
      link(path.join(root, "packages/local"), path.join(external, "node_modules/local-pkg"))],
    ["a dependency that is gone", "local-pkg", (external: string) =>
      link(path.join(external, "gone"), path.join(external, "wrapper/node_modules/local-pkg"))],
  ] as const) {
    const { baseline, messages } = await pinned(failsOnBase, { base, outside: wrapped(inner) });
    assert.equal(baseline.result, "inconclusive", name);
    assert.match(messages, new RegExp(`dependency ${named} `), name);
  }
});

test("links outside the checkout that stay outside it, loops included, are fine", async () => {
  const { baseline, messages } = await pinned(failsOnBase, { base: manifest,
    outside: wrapped((external) => link(path.join(external, "wrapper"), path.join(external, "wrapper/node_modules/self"))) });
  assert.equal(baseline.result, "fail", messages);
});
