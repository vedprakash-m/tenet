import assert from "node:assert/strict";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runBaseline } from "../../dist/work/baseline.js";
import { loadPolicy } from "../../dist/policy/index.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";
import {
  baselineSource, candidateSource, checkEditable, project, pyproject, python, pythonCheck,
  pythonEnvironment, testSource,
} from "../fixtures/python-baseline/environment.ts";

const pythonTest = "tests/test_answer.py";

async function projectFixture(t: TestContext, options: {
  layout?: "src" | "flat";
  files?: Record<string, string>;
  checks?: Record<string, object>;
  source?: string;
} = {}) {
  const repo = await tmpRepo("python baseline");
  t.after(repo.cleanup);
  const { layout = "src", files = { "pyproject.toml": pyproject }, checks = { python: pythonCheck } } = options;
  const source = (layout === "src" ? "src/" : "") + project + "/__init__.py";
  await repo.write(".gitignore", ".venv/\n.tenet/\n__pycache__/\nnode_modules/\n");
  await repo.write("tenet.yaml", JSON.stringify({ standard: "~0.1", level: "observe", checks }));
  for (const [name, bytes] of Object.entries(files)) await repo.write(name, bytes);
  await repo.write(source, baselineSource);
  repo.git(["add", "-A"]);
  repo.git(["commit", "-qm", "tested base"]);
  const base = repo.git(["rev-parse", "HEAD"]).trim();
  await repo.write(source, candidateSource);
  await repo.write(pythonTest, options.source ?? testSource);
  const guard = path.join(repo.path, ".tenet", "offline");
  const windows = process.platform === "win32";
  const pip = path.join(guard, windows ? "pip.cmd" : "pip");
  await mkdir(guard, { recursive: true });
  await writeFile(pip, windows ? "@echo off\r\nexit /b 97\r\n" : "#!/bin/sh\nexit 97\n", { mode: 0o755 });
  const probe = async (cwd = repo.path, tests = [pythonTest], cases = ["AB-1"]) => {
    const topology = () => repo.git(["worktree", "list", "--porcelain"]);
    const before = topology();
    const context = process.env.NODE_TEST_CONTEXT;
    const originalPath = process.env.PATH;
    process.env.PATH = [guard, originalPath].filter(Boolean).join(path.delimiter);
    delete process.env.NODE_TEST_CONTEXT;
    try {
      return await runBaseline({ cwd, commit: base, policy: await loadPolicy({ cwd }), tests, cases });
    } finally {
      if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      assert.equal(topology(), before, "baseline must not register or remove a worktree in the project");
    }
  };
  return { repo, base, source, probe };
}

function proven(result: Awaited<ReturnType<typeof runBaseline>>, cases = "AB-1") {
  assert.deepEqual(result, { failed: true, failure_id: cases }, JSON.stringify(result));
}

function refused(result: Awaited<ReturnType<typeof runBaseline>>, reason: RegExp) {
  assert.equal(result.failed, false, "an environmental or harness refusal cannot prove a regression");
  if (!result.failed) {
    assert.ok(result.reason.trim(), "give the operator a reason");
    assert.match(result.reason, reason);
  }
}

for (const layout of ["src", "flat"] as const) {
  test(`the project's editable ${layout} install proves the base using the base copy of the project`, async (t) => {
    const { repo, source, probe } = await projectFixture(t, { layout });
    const env = await pythonEnvironment(repo.path, { editable: layout, forwardSlashes: layout === "flat" });
    assert.ok(env.pth);
    const before = await readFile(env.pth, "utf8");
    assert.equal(path.normalize(await checkEditable(env.executable, repo.path)), path.join(repo.path, source));
    const candidate = python(env.executable, ["-m", "pytest", "--junitxml=.tenet/candidate.xml"], repo.path);
    assert.equal(candidate.status, 0, candidate.stderr);
    proven(await probe());
    assert.equal(await readFile(env.pth, "utf8"), before, "the existing editable installation is untouched");
    assert.equal(await readFile(path.join(repo.path, source), "utf8"), candidateSource);
  });
}

test("a linked worktree can use the main checkout's existing .venv without importing its source", async (t) => {
  const { repo, base, source, probe } = await projectFixture(t);
  await pythonEnvironment(repo.path, { editable: "src" });
  const workspace = await tmpRepo("python-destination");
  t.after(workspace.cleanup);
  const linked = path.join(workspace.path, "linked checkout");
  repo.git(["worktree", "add", "--quiet", "--detach", linked, base]);
  try {
    await writeFile(path.join(linked, source), candidateSource);
    await mkdir(path.join(linked, "tests"));
    await writeFile(path.join(linked, pythonTest), testSource);
    proven(await probe(linked));
  } finally {
    repo.git(["worktree", "remove", "--force", linked]);
  }
});

for (const [name, initial, changed] of [
  ["pyproject.toml", pyproject, pyproject.replace("example-number==1", "example-number==2")],
  ["ci/requirements-test.txt", "example-number==1\n", "example-number==2\n"],
  ["tools/requirements-extra.txt", undefined, "another-package==1\n"],
  ["ci/requirements-old.txt", "old-package==1\n", undefined],
] as const) {
  test(`refuses a dependency change in ${name}`, async (t) => {
    const files: Record<string, string> = { "pyproject.toml": pyproject };
    if (initial !== undefined) files[name] = initial;
    const { repo, probe } = await projectFixture(t, { files });
    await pythonEnvironment(repo.path, { editable: "src" });
    if (changed === undefined) await rm(path.join(repo.path, name));
    else await repo.write(name, changed);
    const file = name.replaceAll(".", "\\.").replaceAll("/", "[/\\\\]");
    refused(await probe(), new RegExp("(?=.*" + file + ")(?=.*(?:chang|differ|match|same))", "is"));
  });
}

test("an unchanged requirements file in a subfolder can be used with the existing environment", async (t) => {
  const { repo, probe } = await projectFixture(t, { files: {
    "pyproject.toml": pyproject, "ci/requirements-test.txt": "example-number==1\n",
  } });
  await pythonEnvironment(repo.path, { editable: "src" });
  proven(await probe());
});

test("a missing environment is inconclusive and asks for an environment", async (t) => {
  const { probe } = await projectFixture(t);
  refused(await probe(), /(?:venv|virtual environment|environment).*(?:missing|not found|install|create|existing)|(?:no|missing|create).*(?:venv|environment)/i);
});

test("an existing venv without pytest proves no failure", async (t) => {
  const { repo, probe } = await projectFixture(t);
  await pythonEnvironment(repo.path, { editable: "src", pytest: false });
  refused(await probe(), /pytest/i);
});

test("a missing third-party package is a harness error even when the mapped test starts", async (t) => {
  const { repo, probe } = await projectFixture(t);
  const env = await pythonEnvironment(repo.path, { editable: "src", dependency: false });
  const run = python(env.executable, ["-m", "pytest", "--junitxml=.tenet/missing.xml"], repo.path);
  assert.equal(run.status, 1, run.stderr);
  const xml = await readFile(path.join(repo.path, ".tenet/missing.xml"), "utf8");
  assert.match(xml, /test_tenet_AB_1_answer.*<failure message="ModuleNotFoundError:/s);
  refused(await probe(), /package|dependenc|import|reported failed|did not finish/i);
});

test("a test file that cannot import its fixture during collection proves nothing", async (t) => {
  const { repo, probe } = await projectFixture(t, { source: "from missing_fixture_package import item\n" + testSource });
  await pythonEnvironment(repo.path, { editable: "src" });
  refused(await probe(), /collection|import|tagged test|did not finish|reported failed/i);
});

test("an unrelated .pth path back into the checkout cannot supply project dependencies", async (t) => {
  const { repo, probe } = await projectFixture(t);
  const env = await pythonEnvironment(repo.path, { editable: "src" });
  const origin = path.join(repo.path, "local helpers");
  await mkdir(origin);
  await writeFile(path.join(env.site, "other.pth"), origin + "\n");
  refused(await probe(), /\.pth|back|checkout|cannot show/i);
});

test("an installed package directory linked back into the checkout cannot supply the base", async (t) => {
  const { repo, probe } = await projectFixture(t);
  const env = await pythonEnvironment(repo.path, { editable: "src" });
  const origin = path.join(repo.path, "local helpers");
  await mkdir(origin);
  await symlink(origin, path.join(env.site, "local_helpers"), process.platform === "win32" ? "junction" : "dir");
  refused(await probe(), /local_helpers|link|back|checkout/i);
});

test("cached bytecode from the changed package does not override the checked-out base source", async (t) => {
  const { repo, source, probe } = await projectFixture(t);
  const env = await pythonEnvironment(repo.path, { editable: "src" });
  const compiled = python(env.executable, ["-c",
    "import py_compile, sys; print(py_compile.compile(sys.argv[1], doraise=True, invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH))",
    path.join(repo.path, source)], repo.path);
  assert.equal(compiled.status, 0, compiled.stderr);
  const cache = compiled.stdout.trim();
  const original = await readFile(cache);
  proven(await probe());
  assert.deepEqual(await readFile(cache), original);
});

const nodeCheck = { run: "node --test --test-reporter=junit --test-reporter-destination=.tenet/reports/node.xml tests/node.test.cjs",
  report: "junit", report_from: "file", report_path: ".tenet/reports/node.xml", timeout_minutes: 1 };
const nodeManifest = '{"name":"mixed-sample","dependencies":{"tenet-fixture-dep":"1.0.0"}}';

for (const changed of [false, true]) {
  test(changed ? "mixed project refuses a changed Node dependency despite a usable Python venv"
    : "mixed project proves Python and Node cases when both environments fit the base", async (t) => {
    const { repo, probe } = await projectFixture(t, {
      files: { "pyproject.toml": pyproject, "package.json": nodeManifest, "answer.cjs": "module.exports = 2;\n" },
      checks: { python: pythonCheck, node: nodeCheck },
    });
    await pythonEnvironment(repo.path, { editable: "src" });
    await repo.write("node_modules/tenet-fixture-dep/index.js", "module.exports = (number) => number + 1;\n");
    await repo.write("answer.cjs", "module.exports = 3;\n");
    await repo.write("tests/node.test.cjs", 'const test = require("node:test");\nconst assert = require("node:assert/strict");\n' +
      'test("[AB-2] node answer", () => assert.equal(require("../answer.cjs"), require("tenet-fixture-dep")(2)));\n');
    if (changed) await repo.write("package.json", nodeManifest.replace("1.0.0", "2.0.0"));
    const verdict = await probe(repo.path, [pythonTest, "tests/node.test.cjs"], ["AB-1", "AB-2"]);
    if (changed) refused(verdict, /package\.json|node.*dependenc/i);
    else proven(verdict, "AB-1,AB-2");
  });
}

for (const [system, filename, content, reason] of [
  ["Go", "go.mod", "module example.invalid/sample\n", /go\.mod|\bgo\b/i],
  ["Rust", "Cargo.toml", '[package]\nname="sample"\nversion="0.1.0"\n', /Cargo\.toml|rust/i],
  ["Java", "pom.xml", "<project/>\n", /pom\.xml|java/i],
  ["Conda", "environment.yml", "name: sample\ndependencies: [python]\n", /conda|environment\.yml/i],
  ["Poetry only", "pyproject.toml", '[tool.poetry]\nname="sample"\nversion="0.1.0"\ndescription="sample"\nauthors=[]\n', /poetry/i],
] as const) {
  test(`keeps ${system} outside the baseline contract and names it`, async (t) => {
    const { probe } = await projectFixture(t, { files: { [filename]: content } });
    refused(await probe(), reason);
  });
}
